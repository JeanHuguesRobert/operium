#!/data/data/com.termux/files/usr/bin/bash
# One-time migration of the existing Termux boot launchers to native runit.
# No secret values read into output; retain the existing ONA SOMA supervisor.
set -euo pipefail
umask 077
mode="${1:---check}"
[[ "$mode" == --check || "$mode" == --apply ]] || exit 2
[[ "${PREFIX:-}" == /data/data/com.termux/files/usr && "$(getprop ro.build.version.release)" != "" ]]
export SVDIR="$PREFIX/var/service" LOGDIR="$PREFIX/var/log"
boot="$HOME/.termux/boot"
root="$HOME/srv/cogentia"
for cmd in sv sv-enable service-daemon node curl sshd; do command -v "$cmd" >/dev/null; done
test -d "$SVDIR/sshd"
test -f "$SVDIR/sshd/down"
test ! -e "$SVDIR/agent-gateway"
test ! -e "$SVDIR/operium-node-agent"
test ! -e "$boot/00-operium-services"
for f in agent-gateway agent-gateway-heartbeat operium-node-agent sshd start-sshd.sh; do test -f "$boot/$f"; done
for f in ona.env ona-heartbeat.env agent-gateway.env; do test -r "$root/secrets/$f"; done
test -r "$root/repos/registre-mariani/operium/registry/resources.yaml"
test -r "$root/repos/operium/scripts/ops/run-ona-supervised.js"
test -r "$root/repos/cogentia/scripts/agent-gateway.js"
sshd -t
test "$(ps -A -o comm | grep -Ec '(^|/)runsvdir$')" = 1
master="$(ps -A -o pid,ppid,comm | awk '$2==1 && $3=="sshd" {print $1}')"
[[ "$master" =~ ^[0-9]+$ ]]
test -z "$(ps -A -o comm | grep -E '(^|/)node$' || true)"
for port in 8793 8794; do
  if curl -sS --max-time 2 -o /dev/null "http://127.0.0.1:$port/health" 2>/dev/null; then
    echo "Unexpected existing listener: $port" >&2; exit 1
  fi
done
# Verify the existing ONA foreground entry, not the obsolete boot copy.
grep -q '^exec node scripts/ops/run-ona-supervised.js ' "$boot/operium-node-agent"
echo "Preflight OK: existing SSH master=$master; no Node services; runit ready."
[[ "$mode" == --apply ]] || exit 0
backup="$HOME/.termux/boot-backups/operium-runit-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$backup"
stage="$(mktemp -d "$PREFIX/tmp/operium-runit.XXXXXX")"
ssh_pending=0
cleanup() {
  local rc=$?
  if (( ssh_pending )); then
    # Roll back only this migration's listener handoff, not other services.
    touch "$SVDIR/sshd/down"
    sv -w 5 down "$SVDIR/sshd" >/dev/null 2>&1 || true
    if ! kill -0 "$master" 2>/dev/null; then
      sshd -p 8022 || true
    fi
    echo "SSH handoff failed; standalone recovery attempted." >&2
  fi
  rm -rf -- "$stage"
  exit "$rc"
}
trap cleanup EXIT
# Prepare disabled services before adding them to the watched directory.
for name in agent-gateway operium-node-agent; do
  mkdir -p "$stage/$name/log"
  touch "$stage/$name/down"
  cp "$SVDIR/sshd/log/run" "$stage/$name/log/run"
  chmod 700 "$stage/$name/log/run"
done
cat > "$stage/agent-gateway/run" <<'GATEWAY'
#!/data/data/com.termux/files/usr/bin/bash
set -e
ENV_FILE="$HOME/srv/cogentia/secrets/agent-gateway.env"
. "$ENV_FILE"
cd "$HOME/srv/cogentia/repos/cogentia"
exec node scripts/agent-gateway.js --port "${AGENT_GATEWAY_PORT:-8793}" 2>&1
GATEWAY
# Reuse the qualified ONA environment and existing cooperative restart semantics.
sed 's@^exec node scripts/ops/run-ona-supervised.js .*@exec node scripts/ops/run-ona-supervised.js 2>\&1@' \
  "$boot/operium-node-agent" > "$stage/operium-node-agent/run"
# Initial bootstrap; subsequently install termux-boot-services.sh for journaled startup.
cat > "$stage/00-operium-services" <<'BOOT'
#!/data/data/com.termux/files/usr/bin/sh
export SVDIR="$PREFIX/var/service" LOGDIR="$PREFIX/var/log"
termux-wake-lock 2>/dev/null || true
if ! ps -A -o comm | grep -Eq '(^|/)runsvdir$'; then
  exec service-daemon start
fi
BOOT
for f in "$stage/agent-gateway/run" "$stage/operium-node-agent/run" "$stage/00-operium-services"; do
  bash -n "$f"; chmod 700 "$f"
done
for name in agent-gateway operium-node-agent; do
  mv "$stage/$name" "$SVDIR/$name"
done
# Wait for runsvdir to discover the new disabled services.
for name in agent-gateway operium-node-agent; do
  for i in $(seq 1 10); do
    test -p "$SVDIR/$name/supervise/control" && break
    sleep 1
  done
  test -p "$SVDIR/$name/supervise/control"
  sv-enable "$name"
done
# Health checks: gateway 401 only verifies its listener; ONA verifies identity.
for i in $(seq 1 20); do
  gw="$(curl -sS --max-time 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:8793/health?quick=1 2>/dev/null || true)"
  if [[ "$gw" == 200 || "$gw" == 401 ]] && curl -fsS --max-time 2 http://127.0.0.1:8794/health 2>/dev/null | node -e 'let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>{try{const p=JSON.parse(s);process.exitCode=p.ok===true&&p.service==="operium-node-agent"?0:1}catch{process.exitCode=1}})'; then
    echo "ONA and Gateway listeners ready."; break
  fi
  test "$i" != 20
  sleep 1
done
# SSH last. Signal the exact old master, never its connection children.
test "$(ps -A -o pid,ppid,comm | awk '$2==1 && $3=="sshd" {print $1}')" = "$master"
ssh_pending=1
kill -TERM "$master"
for i in $(seq 1 10); do
  if ! kill -0 "$master" 2>/dev/null; then break; fi
  sleep 1
done
! kill -0 "$master" 2>/dev/null
sv-enable sshd
# Verify a real SSH protocol banner, not merely a runit process.
for i in $(seq 1 10); do
  if node -e 'const s=require("net").connect(8022,"127.0.0.1");s.setTimeout(1500);s.on("data",b=>{process.exit(b.toString().startsWith("SSH-")?0:1)});s.on("error",()=>process.exit(1));s.on("timeout",()=>process.exit(1));s.on("end",()=>process.exit(1));'; then break; fi
  test "$i" != 10
  sleep 1
done
sv status "$SVDIR/sshd" | grep '^run:'
ssh_pending=0
# Keep every legacy launcher, including the executable historical backup,
# outside the boot scan. ONA already owns the Gateway heartbeat schedule.
for name in agent-gateway agent-gateway-heartbeat operium-node-agent operium-node-agent.pre-soma-actions sshd start-sshd.sh; do
  if test -f "$boot/$name"; then mv "$boot/$name" "$backup/$name"; fi
done
mv "$stage/00-operium-services" "$boot/00-operium-services"
sv status "$SVDIR/sshd" "$SVDIR/agent-gateway" "$SVDIR/operium-node-agent"
printf 'Legacy launchers retained at %s\n' "$backup"
