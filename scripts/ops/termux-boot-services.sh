#!/data/data/com.termux/files/usr/bin/sh
# Native Termux:Boot entry point. Record observable stages without env values.
set -u
umask 077
export PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"
export PATH="$PREFIX/bin:/system/bin"
export SVDIR="$PREFIX/var/service" LOGDIR="$PREFIX/var/log"
: "${HOME:=/data/data/com.termux/files/home}"
export HOME
case "${1:-}" in
  '') invocation=boot-entry ;;
  --manual-check) invocation=manual-check ;;
  *) exit 2 ;;
esac
logdir="$HOME/.termux/boot-logs"
mkdir -p "$logdir" || exit 1
# Unique, durable journal for each invocation; previous attempts remain visible.
log="$(mktemp "$logdir/boot-$(date -u +%Y%m%dT%H%M%SZ).XXXXXX")" || exit 1
exec >>"$log" 2>&1
stamp() { date -u +%Y-%m-%dT%H:%M:%SZ; }
event() { printf '%s %s\n' "$(stamp)" "$*"; }
supervisor_present() { ps -A -o comm | grep -Eq '(^|/)runsvdir$'; }
event "start invocation=$invocation pid=$$ android_boot_completed=$(getprop sys.boot_completed)"
event "uptime=$(uptime)"
if termux-wake-lock >/dev/null 2>&1; then
  event 'wake_lock=requested'
else
  event 'wake_lock=failed'
fi
if supervisor_present; then
  event 'supervisor=already_present'
else
  hook="$PREFIX/etc/profile.d/start-services.sh"
  if [ ! -r "$hook" ]; then
    event 'supervisor=hook_missing'; exit 1
  fi
  event 'supervisor=start_via_native_hook'
  . "$hook"
fi
# The current Android Tailscale client exposes an explicit CONNECT_VPN
# action. Request connection once on Boot; never toggle or disconnect.
# A successful activity dispatch is not proof of VPN connectivity.
if [ "$invocation" = boot-entry ]; then
  event 'tailscale_connect=requesting'
  if timeout 10 "$PREFIX/bin/am" start -a com.tailscale.ipn.CONNECT_VPN -p com.tailscale.ipn; then
    event 'tailscale_connect=request_accepted connectivity=unverified'
  else
    rc=$?
    event "tailscale_connect=request_failed exit=$rc"
  fi
else
  event 'tailscale_connect=skipped_manual_check'
fi
# A runit process is not proof of readiness. Keep observing both service
# state and listeners during the same bounded startup window.
deadline=$(($(date +%s)+60))
previous=''
while :; do
  ready=1
  supervisor_present || ready=0
  service_states=''
  for name in sshd agent-gateway operium-node-agent; do
    state="$(sv status "$SVDIR/$name" 2>&1)" || ready=0
    case "$state" in run:*) ;; *) ready=0 ;; esac
    service_states="$service_states $name:$state"
  done
  gateway="$(curl -sS --max-time 2 -o /dev/null -w '%{http_code}' 'http://127.0.0.1:8793/health?quick=1' 2>/dev/null)" || gateway=000
  ona="$(curl -sS --max-time 2 -o /dev/null -w '%{http_code}' 'http://127.0.0.1:8794/health' 2>/dev/null)" || ona=000
  case "$gateway" in 200|401) ;; *) ready=0 ;; esac
  [ "$ona" = 200 ] || ready=0
  observation="gateway=$gateway ona=$ona ready=$ready"
  if [ "$observation" != "$previous" ]; then
    event "observation $observation"
    previous="$observation"
  fi
  [ "$ready" -eq 1 ] && break
  [ "$(date +%s)" -ge "$deadline" ] && break
  sleep 1
done
for name in sshd agent-gateway operium-node-agent; do
  event "service=$name $(sv status "$SVDIR/$name" 2>&1)"
done
# HTTP 401 on Gateway proves its listener, not authenticated health.
event "listener=8793 http_status=$gateway"
event "listener=8794 http_status=$ona"
event "complete ready=$ready"
[ "$ready" -eq 1 ]
