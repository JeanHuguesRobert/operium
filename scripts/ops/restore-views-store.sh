#!/usr/bin/env bash
# Restore the public Views Store after Fracta2 cutover; owner applies system changes.
set -Eeuo pipefail
root=/srv/cogentia/repos/operium
cogentia=/srv/cogentia/repos/cogentia
stage=/var/lib/cogentia/state/views-store-staging
src="$root/templates/fracta2-public-edge/cogentia.caddy"
dest=/etc/caddy/fracta2-edge-https/cogentia.caddy
unit="$root/profiles/systemd/views-store.service"
unit_dest=/etc/systemd/system/views-store.service
files=(corpus-state.md corpus-state.json current-issues-list.md)
[[ $(hostname -s) == fracta2 ]]
[[ $# -eq 0 || ( $# -eq 1 && $1 == --apply ) ]]
[[ -f "$src" && -f "$dest" && -f "$unit" ]]
# Accept only the reviewed previous route or the exact proposed configuration.
if ! cmp -s "$src" "$dest"; then
  diff -u "$dest" "$src" | sed -n '1,80p' || true
  python3 - "$src" "$dest" <<'PY'
import sys
from pathlib import Path
s=Path(sys.argv[1]).read_text()
old=s.replace('''    @views {
        host cogentia.fractavolta.com
        path /api/views /api/health /api/docs /api/docs.html /docs /views /views/* /favicon.svg /favicon.ico
    }
    handle @views {
        reverse_proxy 127.0.0.1:3423
    }
''','',1)
assert old == Path(sys.argv[2]).read_text(), 'Live Caddy configuration diverged; reconcile first'
PY
fi
for f in "${files[@]}"; do [[ -s "$stage/$f" && ! -L "$stage/$f" ]]; done
for f in corpus-state.md current-issues-list.md; do grep -Fxq 'visibility: public' "$stage/$f"; done
# Do not install receipts or unreviewed continuation exports into the public store.
/usr/local/bin/node - "$stage" <<'JS'
const fs=require('node:fs');const p=process.argv[2];
for(const f of ['export-receipt.json','issues-export-receipt.json']) {
 const r=JSON.parse(fs.readFileSync(`${p}/${f}`)); if(r.ok!==true)throw new Error(`Failed export: ${f}`);
}
JS
caddy adapt --config "$src" --adapter caddyfile >/dev/null
if [[ ${1:-} == --apply ]]; then
  (( EUID == 0 )) || { echo 'Owner-authorized root operation required' >&2; exit 2; }
  # Run all application probes as the service user, never as root.
  runuser -u ubuntu -- bash "$root/scripts/ops/restore-views-store.sh"
else
/usr/local/bin/node "$cogentia/deploy/views-server/check-views-server.js"
# Unprivileged end-to-end probe with exactly the admitted files, not staging receipts.
probe_dir=$(mktemp -d)
probe_pid=''
cleanup() { if [[ -n "$probe_pid" ]]; then kill "$probe_pid" 2>/dev/null || true; wait "$probe_pid" 2>/dev/null || true; fi; rm -rf "$probe_dir"; }
trap cleanup EXIT
for f in "${files[@]}"; do cp "$stage/$f" "$probe_dir/$f"; done
port=$(/usr/local/bin/node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
PORT="$port" VIEWS_BIND_HOST=127.0.0.1 VIEWS_DIR="$probe_dir" /usr/local/bin/node "$cogentia/deploy/views-server/views-server.js" >"$probe_dir/server.log" 2>&1 &
probe_pid=$!
for i in {1..30}; do curl -fsS "http://127.0.0.1:$port/api/health" >/dev/null 2>&1 && break; sleep .1; done
curl -fsS "http://127.0.0.1:$port/api/views" | /usr/local/bin/node -e 'let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>{const r=JSON.parse(s);if(r.total!==3)process.exit(1);console.log(`PASS: ${r.total} public views`)})'
for f in "${files[@]}"; do curl -fsS "http://127.0.0.1:$port/views/$f?raw" | cmp - "$stage/$f"; done
cleanup; trap - EXIT
printf 'PASS: local service and public projection fixtures; no privileged changes yet\n'
exit 0
fi
# Do not overwrite another Views Store installation or existing data silently.
if [[ -e "$unit_dest" ]] && ! cmp -s "$unit" "$unit_dest"; then echo "Existing service differs; reconcile first" >&2; exit 2; fi
if [[ -d /srv/views ]]; then
  for f in /srv/views/*; do [[ ! -e "$f" ]] && continue; case "$(basename "$f")" in corpus-state.md|corpus-state.json|current-issues-list.md) ;; *) echo 'Unreviewed existing public files; reconcile first' >&2; exit 2;; esac; done
fi
install -d -m 0755 /srv/views
for f in "${files[@]}"; do install -m 0644 "$stage/$f" "/srv/views/$f"; done
install -m 0644 "$unit" "$unit_dest"
systemctl daemon-reload
systemctl enable --now views-store.service
for i in {1..30}; do curl -fsS http://127.0.0.1:3423/api/health >/dev/null 2>&1 && break; sleep .2; done
curl -fsS http://127.0.0.1:3423/api/views >/dev/null
# Preserve the existing Guide and COP routes; rollback the edge if validation or probe fails.
previous=$(mktemp)
cp "$dest" "$previous"
rollback_edge() { install -m 0644 "$previous" "$dest"; systemctl reload caddy || true; rm -f "$previous"; }
trap rollback_edge ERR
install -m 0644 "$src" "$dest"
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
systemctl reload caddy
base=https://cogentia.fractavolta.com
curl -fsS --max-time 10 "$base/api/views" | /usr/local/bin/node -e 'let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>{if(JSON.parse(s).total!==3)process.exit(1)})'
for f in "${files[@]}"; do curl -fsS --max-time 10 "$base/views/$f?raw" | cmp - "$stage/$f"; done
curl -fsS --max-time 10 "$base/views" >/dev/null
curl -fsS --max-time 10 "$base/guide/" >/dev/null
trap - ERR
rm -f "$previous"
echo 'PASS: Views Store HTTPS and Guide verified; public projections installed'
