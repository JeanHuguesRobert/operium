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
# Do not start a second supervisor or override an intentionally disabled service.
i=0
while [ "$i" -lt 20 ]; do
  ready=1
  supervisor_present || ready=0
  for name in sshd agent-gateway operium-node-agent; do
    state="$(sv status "$SVDIR/$name" 2>&1)" || ready=0
    case "$state" in run:*) ;; *) ready=0 ;; esac
  done
  if [ "$ready" -eq 1 ]; then break; fi
  i=$((i+1))
  sleep 1
done
for name in sshd agent-gateway operium-node-agent; do
  event "service=$name $(sv status "$SVDIR/$name" 2>&1)"
done
# Independent listener evidence, not an authenticated Gateway health claim.
for port in 8793 8794; do
  status="$(curl -sS --max-time 3 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/health" 2>/dev/null)" || status=000
  event "listener=$port http_status=$status"
  case "$port:$status" in 8793:200|8793:401|8794:200) ;; *) ready=0 ;; esac
done
event "complete ready=$ready"
[ "$ready" -eq 1 ]
