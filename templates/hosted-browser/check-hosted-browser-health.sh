#!/usr/bin/env bash
# Local listener watchdog. Distinguish shared resource contention from a
# confirmed local listener failure. No credentials or page contents collected.
set -euo pipefail

# Keep these provisional admission bounds aligned with SOMA homeostasis.
# PSI full measures wall time during which all non-idle tasks are stalled.
pressure_state() {
  local file state aggregate=normal
  local files=(/proc/pressure/memory /proc/pressure/io)
  local slice='/sys/fs/cgroup/system.slice/system-hosted\x2dbrowser.slice'
  if [[ -d "$slice" ]]; then
    files+=("$slice/memory.pressure" "$slice/io.pressure")
  fi
  for file in "${files[@]}"; do
    state="$(awk '
      $1=="full" {
        n++; a=$2; b=$3
        if(a !~ /^avg10=[0-9]+([.][0-9]+)?$/ || b !~ /^avg60=[0-9]+([.][0-9]+)?$/) {bad=1; next}
        sub(/^avg10=/,"",a); sub(/^avg60=/,"",b)
        if(a+0>100 || b+0>100) bad=1
        if(a+0>=20 || b+0>=10) severe=1
      }
      END {if(n!=1 || bad) print "unknown"; else if(severe) print "stalled"; else print "normal"}
    ' "$file" 2>/dev/null)" || state=unknown
    if [[ "$state" == stalled ]]; then
      printf '%s\n' stalled
      return
    fi
    if [[ "$state" != normal ]]; then aggregate=unknown; fi
  done
  printf '%s\n' "$aggregate"
}

# KasmVNC counts unauthenticated HTTP requests as authentication failures.
# The loopback source is shared by the public router: a 401 watchdog probe
# can therefore blacklist legitimate clients. Qualify TLS without HTTP.
probe_listener() {
  local unit="$1" port="$2"
  if systemctl is-active --quiet "$unit" && \
    timeout 8s openssl s_client -brief -connect "127.0.0.1:$port" </dev/null >/dev/null 2>&1; then
    printf '%s\n' tls_ready
  else
    printf '%s\n' tls_unavailable
  fi
}

check_health() {
  local user_id="$1" unit="$2" port="$3" listener pressure
  if ! systemctl is-active --quiet "$unit"; then
    logger -t hosted-browser-health -- "user=$user_id result=deferred_inactive"
    return 0
  fi
  listener="$(probe_listener "$unit" "$port")"
  if [[ "$listener" == tls_ready ]]; then return 0; fi

  pressure="$(pressure_state)"
  if [[ "$pressure" != normal ]]; then
    logger -t hosted-browser-health -- "user=$user_id result=deferred_pressure pressure=$pressure listener=$listener"
    return 0
  fi

  # A single transient listener failure is not proof of an unhealthy unit.
  sleep 3
  if ! systemctl is-active --quiet "$unit"; then
    logger -t hosted-browser-health -- "user=$user_id result=deferred_inactive"
    return 0
  fi
  listener="$(probe_listener "$unit" "$port")"
  if [[ "$listener" == tls_ready ]]; then
    logger -t hosted-browser-health -- "user=$user_id result=transient_recovered listener=$listener"
    return 0
  fi
  pressure="$(pressure_state)"
  if [[ "$pressure" != normal ]]; then
    logger -t hosted-browser-health -- "user=$user_id result=deferred_pressure pressure=$pressure listener=$listener"
    return 0
  fi

  # Retain the existing instance-local recovery on confirmed failure in a
  # viable node. The next watchdog tick observes the resulting listener.
  logger -t hosted-browser-health -- "user=$user_id result=restart unit=$unit port=$port listener=$listener evidence=two_failed_probes_normal_pressure"
  # try-restart, unlike restart, does not start an inactive service.
  # An explicit owner stop must not be interpreted as listener failure.
  systemctl try-restart "$unit"
}

main() {
  local user_id="${1:?usage: check-hosted-browser-health.sh <user-id>}"
  if [[ ! "$user_id" =~ ^[a-z_][a-z0-9_-]*$ ]]; then return 64; fi
  local env_file="/etc/operium/hosted-browser/${user_id}.env"
  local unit="hosted-browser@${user_id}.service"
  if [[ -r "$env_file" ]]; then
    set -a
    # shellcheck disable=SC1090
    . "$env_file"
    set +a
  fi
  local display="${HOSTED_BROWSER_DISPLAY:-1}"
  if [[ ! "$display" =~ ^[1-9][0-9]{0,3}$ ]]; then
    logger -t hosted-browser-health -- "user=$user_id result=invalid_display"
    return 64
  fi
  if ! systemctl is-active --quiet "$unit"; then
    logger -t hosted-browser-health -- "user=$user_id result=deferred_inactive"
    return 0
  fi
  # Same existing cadence; the separate, root-owned helper is optional.
  if [[ -f /opt/operium/bin/renderer-homeostasis.py ]]; then
    /usr/bin/timeout 12s /usr/bin/python3 -I -B /opt/operium/bin/renderer-homeostasis.py "$user_id" "$((9222 + display))" || \
      logger -t hosted-browser-health -- "user=$user_id result=renderer_observation_interrupted"
  fi
  check_health "$user_id" "$unit" "$((8443 + display))"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
