#!/usr/bin/env bash
# First system service installation only; public ingress and DNS are separate.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
units=(corpus-file-browser.service corpus-public-origins-refresh.service corpus-public-origins-refresh.timer)
apply=0
if [[ "$#" -eq 1 && "$1" == --apply ]]; then apply=1
elif [[ "$#" -ne 0 ]]; then echo "Usage: $0 [--apply]" >&2; exit 2
fi
[[ "$root" == /srv/cogentia/repos/operium ]] || { echo 'BLOCKED: unexpected deployment checkout; adapt node profile explicitly' >&2; exit 2; }
for unit in "${units[@]}"; do
  src="$root/profiles/systemd/$unit"
  dest="/etc/systemd/system/$unit"
  [[ -f "$src" ]] || exit 2
  if [[ -e "$dest" ]] && ! cmp -s "$src" "$dest"; then
    echo "BLOCKED: different existing unit $unit; reconcile first" >&2; exit 2
  fi
done
[[ -f /srv/cogentia/repos/cogentia/scripts/corpus-file-browser.js ]] || { echo 'BLOCKED: Cogentia implementation missing' >&2; exit 2; }
systemd-analyze verify "${units[@]/#/$root/profiles/systemd/}"
echo "PLAN: install three units on $(hostname); loopback HTTP only; hourly atomic evidence refresh"
if (( ! apply )); then echo 'DRY-RUN: nothing changed'; exit 0; fi
(( EUID == 0 )) || { echo 'BLOCKED: --apply requires owner-authorized root operation' >&2; exit 2; }
for unit in "${units[@]}"; do install -m 0644 "$root/profiles/systemd/$unit" "/etc/systemd/system/$unit"; done
systemctl daemon-reload
systemctl enable --now corpus-public-origins-refresh.timer
systemctl enable --now corpus-file-browser.service
for attempt in $(seq 1 10); do
  if curl --fail --silent --show-error --max-time 5 http://127.0.0.1:8799/health; then echo; exit 0; fi
  sleep 2
done
echo 'FAIL: service installed but loopback health not verified; inspect journalctl -u corpus-file-browser -u corpus-public-origins-refresh' >&2
exit 1
