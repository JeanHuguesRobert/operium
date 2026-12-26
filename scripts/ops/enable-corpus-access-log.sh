#!/usr/bin/env bash
# Bounded change to the already enrolled Corpus vhost; no new service.
set -euo pipefail
[[ $(hostname -s) == fracta2 ]] || exit 2
root=/srv/cogentia/repos/operium
src="$root/templates/fracta2-public-edge/corpus.caddy"
dest=/etc/caddy/fracta2-edge-https/corpus.caddy
folder=/var/log/caddy/corpus-private
before=2863191c1fc769656f338ccc4477a9e5c5202ac3998fe26eac2a94d7912a9329
apply=0
case "${1:-}" in '') ;; --apply) apply=1;; *) exit 2;; esac
[[ $# -le 1 ]]
if ! cmp -s "$src" "$dest"; then [[ $(sha256sum "$dest" | cut -d' ' -f1) == "$before" ]] || { echo 'BLOCKED: unexpected existing Corpus edge fragment'; exit 2; }; fi
[[ ! -L "$folder" ]]
if [[ -e "$folder" ]]; then [[ $(stat -c '%a:%U:%G' "$folder") == 700:caddy:caddy ]]; fi
caddy adapt --config "$src" --adapter caddyfile >/dev/null
systemctl is-active --quiet caddy
printf 'PLAN: existing Corpus vhost, filtered access log, private directory, rolling 10 MiB / 3 archives / 72h\n'
if (( ! apply )); then echo 'DRY-RUN: nothing changed'; exit 0; fi
(( EUID == 0 )) || { echo 'BLOCKED: --apply requires owner-authorized root operation'; exit 2; }
install -d -m 0700 -o caddy -g caddy "$folder"
if ! cmp -s "$src" "$dest"; then
 tmp=$(mktemp /etc/caddy/fracta2-edge-https/.corpus.XXXXXX); old=$(mktemp /etc/caddy/fracta2-edge-https/.corpus-before.XXXXXX)
 trap 'rm -f "$tmp" "$old"' EXIT
 cp -p "$dest" "$old"; install -m 0644 "$src" "$tmp"; mv -f "$tmp" "$dest"
 if ! caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile || ! systemctl reload caddy; then
  mv -f "$old" "$dest"; systemctl reload caddy || true; echo 'FAIL: previous edge fragment restored; inspect Caddy'; exit 1
 fi
fi
curl -fsS --max-time 10 -A Corpus-RealityTest-Bot 'https://corpus.fractavolta.com/robots.txt?probe=corpus-access-log-check' >/dev/null
for i in $(seq 1 10); do
 if [[ -f "$folder/access.jsonl" ]] && tail -n 100 "$folder/access.jsonl" | /usr/local/bin/node -e 'let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>{const ok=s.trim().split("\n").some(line=>{try{const r=JSON.parse(line),q=r.request;return q?.uri==="/robots.txt"&&q.host==="corpus.fractavolta.com"&&r.status===200&&typeof r.duration==="number"&&typeof r.size==="number"&&["remote_ip","remote_port","client_ip","headers","tls"].every(k=>!Object.hasOwn(q,k))&&!Object.hasOwn(r,"resp_headers");}catch{return false;}});process.exitCode=ok?0:1;});'; then echo 'PASS: filtered access log and public HTTP verified'; exit 0; fi
 sleep 1
done
echo 'FAIL: live log evidence unavailable; inspect Caddy before repeating'; exit 1
