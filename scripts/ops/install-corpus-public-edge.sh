#!/usr/bin/env bash
# Install only the new Corpus host on the existing Fracta2 HTTPS edge.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
src="$root/templates/fracta2-public-edge/corpus.caddy"
dest=/etc/caddy/fracta2-edge-https/corpus.caddy
config=/etc/caddy/Caddyfile
apply=0
if [[ "$#" -eq 1 && "$1" == --apply ]]; then apply=1
elif [[ "$#" -ne 0 ]]; then echo "Usage: $0 [--apply]" >&2; exit 2
fi
[[ "$(hostname -s)" == fracta2 ]] || { echo 'BLOCKED: this edge profile is for fracta2' >&2; exit 2; }
[[ -f "$src" && -d "$(dirname "$dest")" ]] || exit 2
grep -Fxq 'import /etc/caddy/fracta2-edge-https/*.caddy' "$config" || { echo 'BLOCKED: expected Caddy import missing' >&2; exit 2; }
curl -fsS --max-time 5 http://127.0.0.1:8799/health | /usr/local/bin/node -e 'let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>{const x=JSON.parse(s);if(!x.ok||x.service!=="corpus-file-browser")process.exit(1)})'
if [[ -e "$dest" ]] && ! cmp -s "$src" "$dest"; then
  echo 'BLOCKED: different existing Corpus route; reconcile first' >&2; exit 2
fi
caddy adapt --config "$src" --adapter caddyfile >/dev/null
echo 'PLAN: corpus.fractavolta.com HTTP redirect and HTTPS -> 127.0.0.1:8799'
if (( ! apply )); then echo 'DRY-RUN: nothing changed'; exit 0; fi
(( EUID == 0 )) || { echo 'BLOCKED: --apply requires owner-authorized root operation' >&2; exit 2; }
# Caddy 2.6.2 creates the log file with mode 0644. The parent is the
# protection boundary, including first installation and rotated archives.
logdir=/var/log/caddy/corpus-private
[[ ! -L "$logdir" ]]
if [[ -e "$logdir" ]]; then [[ $(stat -c '%a:%U:%G' "$logdir") == 700:caddy:caddy ]]; fi
install -d -m 0700 -o caddy -g caddy "$logdir"
created=0
if [[ ! -e "$dest" ]]; then install -m 0644 "$src" "$dest"; created=1; fi
rollback() {
  if (( created )); then rm -f "$dest"; systemctl reload caddy || true; fi
}
if ! caddy validate --config "$config" --adapter caddyfile; then
  rollback; echo 'FAIL: full configuration validation' >&2; exit 1
fi
if ! systemctl reload caddy; then rollback; echo 'FAIL: reload' >&2; exit 1; fi
code="$(curl -sS --max-time 5 --resolve corpus.fractavolta.com:80:127.0.0.1 -o /dev/null -w '%{http_code}' http://corpus.fractavolta.com/)"
if [[ "$code" != 308 ]]; then rollback; echo "FAIL: HTTP redirect returned $code" >&2; exit 1; fi
echo 'PASS: Corpus edge installed, HTTP redirect verified; verify public DNS, certificate and HTTPS separately'
