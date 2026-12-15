#!/usr/bin/env bash
# Deterministic fixtures; no real service or network calls.
set -euo pipefail
source "$(dirname "$0")/../templates/hosted-browser/check-hosted-browser-health.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
logger() { printf '%s\n' "$*" >>"$tmp/log"; }
systemctl() {
  if [[ "$1" == is-active ]]; then
    [[ "$(next_value "$tmp/states")" == active ]]
    return
  fi
  printf '%s\n' "$*" >>"$tmp/actions"
}
sleep() { :; }
next_value() {
  local file="$1" line
  IFS= read -r line < "$file"
  sed -i '1d' "$file"
  printf '%s\n' "$line"
}
probe_listener() { next_value "$tmp/probes"; }
pressure_state() { next_value "$tmp/pressure"; }
scenario() {
  local name="$1" codes="$2" pressures="$3" expected="$4" states="${5:-active\nactive}"
  printf '%b\n' "$codes" >"$tmp/probes"
  printf '%b\n' "$pressures" >"$tmp/pressure"
  printf '%b\n' "$states" >"$tmp/states"
  : >"$tmp/actions"; : >"$tmp/log"
  check_health hosted-fixture hosted-browser@hosted-fixture.service 8450
  if [[ "$expected" == restart ]]; then
    [[ "$(cat "$tmp/actions")" == 'try-restart hosted-browser@hosted-fixture.service' ]]
    grep -q 'evidence=two_failed_probes_normal_pressure' "$tmp/log"
  else
    [[ ! -s "$tmp/actions" ]]
    if [[ "$expected" != healthy ]]; then grep -q "result=$expected" "$tmp/log"; fi
  fi
  printf 'PASS %s\n' "$name"
}
scenario healthy 401 '' healthy
scenario saturated 000 stalled deferred_pressure
scenario unavailable 000 unknown deferred_pressure
scenario transient '000\n401' normal transient_recovered
scenario onset '000\n000' 'normal\nstalled' deferred_pressure
scenario unknown_after_recheck '000\n000' 'normal\nunknown' deferred_pressure
scenario confirmed_local_failure '000\n000' 'normal\nnormal' restart

scenario owner_stopped '' '' deferred_inactive inactive
scenario owner_stopped_during_probe 000 normal deferred_inactive 'active\ninactive'
# The main entry must not even call the renderer helper for an inactive unit.
printf 'inactive\n' >"$tmp/states"
: >"$tmp/actions"; : >"$tmp/log"
main hosted-fixture
[[ ! -s "$tmp/actions" ]]
grep -q 'result=deferred_inactive' "$tmp/log"
printf 'PASS inactive_main_entry\n'
