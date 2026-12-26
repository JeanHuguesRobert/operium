#!/usr/bin/env bash
# One-time owner-operated transfer of the existing Corpus listener, not a new
# service, broker, parallel instance, or ordinary per-release deployment path.
set -euo pipefail
root=/srv/cogentia/repos
app="$root/cogentia"
src="$root/operium/profiles/systemd/mcp-cogentia.service.d/99-corpus-embedded.conf"
dest=/etc/systemd/system/mcp-cogentia.service.d/99-corpus-embedded.conf
apply=0
case "${1:-}" in '') ;; --apply) apply=1;; *) echo 'Usage: activate-embedded-corpus.sh [--apply]' >&2; exit 2;; esac
[[ $# -le 1 && $(hostname -s) == fracta2 ]] || exit 2
as_owner(){ if (( EUID == 0 )); then runuser -u ubuntu -- "$@"; else "$@"; fi; }
head=$(as_owner git -C "$app" rev-parse HEAD)
[[ $(as_owner git -C "$app" branch --show-current) == main && -z $(as_owner git -C "$app" status --porcelain) ]] || { echo 'BLOCKED: canonical app checkout not clean'; exit 2; }
[[ $(as_owner git -C "$app" ls-remote --exit-code origin refs/heads/main | cut -f1) == "$head" ]] || { echo 'BLOCKED: canonical app source diverged'; exit 2; }
as_owner git -C "$app" merge-base --is-ancestor 39a25cf76834ec35d20698605eec16bd3d6cfeca "$head"
[[ $(systemctl show mcp-cogentia.service -p WorkingDirectory --value) == "$app" ]]
[[ $(systemctl show mcp-cogentia.service -p User --value) == ubuntu ]]
[[ ! -e /etc/cogentia/corpus-file-browser.env ]] || { echo 'BLOCKED: reconcile custom Corpus configuration'; exit 2; }
if ! cmp -s /etc/caddy/fracta2-edge-https/corpus.caddy "$root/operium/templates/fracta2-public-edge/corpus.caddy"; then
 [[ $(sha256sum /etc/caddy/fracta2-edge-https/corpus.caddy | cut -d' ' -f1) == 2863191c1fc769656f338ccc4477a9e5c5202ac3998fe26eac2a94d7912a9329 ]]
fi
[[ ! -e "$dest" ]] || cmp -s "$src" "$dest"
systemctl is-active --quiet corpus-public-origins-refresh.timer
as_owner /usr/local/bin/node --input-type=module -e 'import {readFileSync} from "node:fs"; const a=JSON.parse(readFileSync("/var/lib/cogentia/state/public-corpus/origins.json"));if(a.schema!=="cogentia.public-origins/v1"||!(Date.now()-Date.parse(a.verified_at)>=0&&Date.now()-Date.parse(a.verified_at)<86400000))process.exit(1)'
old_mcp=$(systemctl show mcp-cogentia.service -p MainPID --value)
printf 'PLAN: direct transfer of loopback 8799 to MCP; source=%s; old MCP PID=%s; preserve Caddy and counters\n' "$head" "$old_mcp"
if (( ! apply )); then echo 'DRY-RUN: nothing changed'; exit 0; fi
(( EUID == 0 )) || { echo 'BLOCKED: --apply requires owner-authorized root operation' >&2; exit 2; }
# Use the existing service and current canonical code. Keep one counter writer.
# No automatic rollback or restart loop; failures remain visible for forward repair.
install -m 0644 "$src" "$dest"
systemctl daemon-reload
systemctl disable --now corpus-file-browser.service
systemctl restart mcp-cogentia.service
for attempt in $(seq 1 20); do
  if curl -fsS --max-time 5 http://127.0.0.1:8791/health >/dev/null && curl -fsS --max-time 5 http://127.0.0.1:8799/health | /usr/local/bin/node -e 'let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>{try{const h=JSON.parse(s);if(h.ok!==true||h.service!=="corpus-file-browser"||h.source_at_startup?.cogentia?.revision!==process.argv[1])process.exitCode=1;}catch{process.exitCode=1;}})' "$head"; then break; fi
  if [[ $attempt == 20 ]]; then echo 'FAIL: production health or startup source not verified; inspect current service before retrying' >&2; exit 1; fi
  sleep 2
done
new_mcp=$(systemctl show mcp-cogentia.service -p MainPID --value)
[[ "$new_mcp" != "$old_mcp" && "$new_mcp" != 0 ]]
! systemctl is-active --quiet corpus-file-browser.service
[[ $(systemctl is-enabled corpus-file-browser.service 2>/dev/null || true) == disabled ]]
curl -fsS --max-time 10 https://corpus.fractavolta.com/health
printf '\nPASS: direct production activation; MCP PID=%s; Corpus standalone disabled; source=%s\n' "$new_mcp" "$head"
