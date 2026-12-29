#!/usr/bin/env bash
# Initial owner activation of the two exact civic vhosts (Operium #93).
# No DNS changes, no grant or scheduler creation, no replacement of Corsica2038.
set -euo pipefail
[[ $# == 2 && $EUID == 0 ]] || { echo 'Usage (owner): sudo bash owner-activate-civic-preview.sh CANDIDATE MANIFEST_SHA256' >&2; exit 2; }
source_dir=$1; manifest_sha=$2
[[ $manifest_sha =~ ^[0-9a-f]{64}$ ]] || exit 2
stage=$(mktemp -d /tmp/civic-owner-93.XXXXXX)
trap 'rm -rf -- "$stage"' EXIT
for name in manifest.sha256 en-preparation.html Caddyfile.civic-https.fragment Caddyfile.civic-http.fragment pertitellu-fracta-preview.service; do
  [[ -f $source_dir/$name && ! -L $source_dir/$name ]] || exit 2
  cp -- "$source_dir/$name" "$stage/$name"
done
cd "$stage"
printf '%s  manifest.sha256\n' "$manifest_sha" | sha256sum -c -
[[ $(wc -l < manifest.sha256) == 4 ]] || exit 2
sha256sum -c manifest.sha256
html_sha=$(sha256sum en-preparation.html | cut -d' ' -f1)
repo=/srv/cogentia/repos/inseme
unit=pertitellu-fracta-preview.service
unit_path=/etc/systemd/system/$unit
http=/etc/caddy/Caddyfile.d/pertitellu.caddy
https=/etc/caddy/fracta2-edge-https/pertitellu-tls.caddy
root=/srv/www/pertitellu
release=$root/releases/pertitellu-doc-$html_sha
same_or_baseline() {
  cmp -s "$1" "$2" || [[ $(sha256sum "$1" | cut -d' ' -f1) == "$3" ]]
}
check_edge() {
  same_or_baseline "$http" Caddyfile.civic-http.fragment bf9d4c7a33b3873589c3821af053c24dbe3339f132d036d1d2f7cdc0f1cb251e &&
  same_or_baseline "$https" Caddyfile.civic-https.fragment f3cec2cc2ea26b32e5b632d8d87ce0eb920ffa0add0af7b6d41828be1aceeee2 &&
  same_or_baseline "$root/current/en-preparation.html" en-preparation.html b7f4aca69a8ecf1a4d189bc4ee5a9c7c68df054956dbb92176b170dc05ea1f80
}
check_edge || { echo 'Live civic edge changed; reconcile #93 before activation' >&2; exit 3; }
[[ ! -e $unit_path ]] || cmp -s "$unit_path" "$unit"
runuser -u ubuntu -- git -C "$repo" merge-base --is-ancestor e12e927f152748b33b69b504fc1fd87283e93241 HEAD
runuser -u ubuntu -- git -C "$repo" merge-base --is-ancestor ad9fda03005e248a23bbb08f9768a792533be5e1 HEAD
[[ $(runuser -u ubuntu -- git -C "$repo" branch --show-current) == main ]]
[[ -z $(runuser -u ubuntu -- git -C "$repo" status --porcelain -- apps/platform/fracta packages/ui/src/components/renderMarkdownStatic.js packages/cop-host/src/lib/instanceResolver.js apps/platform/instances/pertitellu-corte.json) ]]
# Validate the actual complete edge config with only these two fragment replacements.
cp -a /etc/caddy/fracta2-edge-https "$stage/edge"
cp -a /etc/caddy/Caddyfile.d "$stage/http"
install -m 0644 Caddyfile.civic-https.fragment "$stage/edge/pertitellu-tls.caddy"
install -m 0644 Caddyfile.civic-http.fragment "$stage/http/pertitellu.caddy"
sed -e "s|/etc/caddy/fracta2-edge-https/|$stage/edge/|g" -e "s|/etc/caddy/Caddyfile.d/|$stage/http/|g" /etc/caddy/Caddyfile > "$stage/Caddyfile"
caddy validate --config "$stage/Caddyfile" --adapter caddyfile
systemd-analyze verify "$stage/$unit"
# Start the unprivileged canonical Node service and prove host bindings before ingress.
install -m 0644 "$unit" "$unit_path"
systemctl daemon-reload
systemctl enable "$unit"
systemctl restart "$unit"
for attempt in {1..20}; do
  curl -fsS --max-time 4 -H 'Host: pertitellu.baronsmariani.org' http://127.0.0.1:8893/health > /dev/null && break
  sleep 1
done
check_bindings() {
  local base=$1 host=$2 uuid=$3
  local -a args=()
  [[ $base != http://127.0.0.1:8893 ]] || args=(-H "Host: $host")
  curl -fsS --max-time 12 "${args[@]}" "$base/api/instance" | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["instanceId"]==sys.argv[1]; print(d["subdomain"], d["instanceId"])' "$uuid"
  curl -fsS --max-time 12 "${args[@]}" "$base/health" | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["identity_ready"] is True and d["backend_ready"] is False; print("health: identity ready, write backend not ready")'
}
check_bindings http://127.0.0.1:8893 pertitellu.baronsmariani.org 00000000-0000-0000-0000-000000000010
check_bindings http://127.0.0.1:8893 lepp.baronsmariani.org 56cc64dd-56a9-452d-8bac-d0fdd8b179e7
curl -fsS --max-time 12 -H 'Host: pertitellu.baronsmariani.org' http://127.0.0.1:8893/wiki | grep 'Wiki de Corte' >/dev/null
[[ $(curl -sS --max-time 12 -H 'Host: lepp.baronsmariani.org' -o /dev/null -w '%{http_code}' http://127.0.0.1:8893/wiki) == 404 ]]
check_edge || { echo 'Live civic edge changed during activation; reconcile #93' >&2; exit 3; }
if [[ -e $release ]]; then cmp -s "$release/en-preparation.html" en-preparation.html; else install -d -m 0755 "$release"; install -m 0644 en-preparation.html "$release/en-preparation.html"; fi
install -m 0644 Caddyfile.civic-https.fragment "$https"
install -m 0644 Caddyfile.civic-http.fragment "$http"
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
systemctl reload caddy
# Only now expose the updated documentary landing with its functioning Wiki link.
next_link=$root/.current-civic-$$
ln -s "$release" "$next_link"
mv -Tf "$next_link" "$root/current"
systemctl is-active "$unit" caddy
corte=https://pertitellu.baronsmariani.org
national=https://lepp.baronsmariani.org
check_bindings "$corte" pertitellu.baronsmariani.org 00000000-0000-0000-0000-000000000010
curl -fsS --max-time 12 "$corte/" | grep 'href="/wiki"' >/dev/null
curl -fsS --max-time 12 "$corte/wiki" | grep 'Wiki de Corte' >/dev/null
curl -fsS --max-time 12 "$corte/wiki?q=audit" | grep 'methodologie-audit' >/dev/null
curl -fsS --max-time 12 "$corte/wiki/methodologie-audit" | grep 'Source Git' >/dev/null
[[ $(curl -sS --max-time 12 -o /dev/null -w '%{http_code}' "$corte/wiki/inconnue") == 404 ]]
[[ $(curl -sS --max-time 12 -o /dev/null -w '%{http_code}' "$corte/assets/test.js") == 404 ]]
# ACME may be completing; no TLS-verification exception is allowed.
for attempt in {1..12}; do
  if curl -fsS --max-time 8 "$national/" > "$stage/national.html"; then break; fi
  sleep 3
done
grep -q 'Instance nationale' "$stage/national.html"
check_bindings "$national" lepp.baronsmariani.org 56cc64dd-56a9-452d-8bac-d0fdd8b179e7
[[ $(curl -sS --max-time 12 -o /dev/null -w '%{http_code}' "$national/wiki") == 404 ]]
for host in 2038.baronsmariani.org jhn.baronsmariani.org fracta.fractavolta.com; do
  curl -fsS --max-time 12 -o /dev/null -w "$host %{http_code} TLS=%{ssl_verify_result}\n" "https://$host/"
done
printf 'CIVIC_PREVIEW_VERIFIED html_sha=%s source=%s\n' "$html_sha" "$(runuser -u ubuntu -- git -C "$repo" rev-parse HEAD)"
