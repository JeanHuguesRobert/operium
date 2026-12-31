#!/usr/bin/env bash
# One-time civic SPA edge transition. All subsequent common frontend releases
# use the unprivileged current pointer. No service restart or DNS change.
set -euo pipefail
[[ $# == 2 && $EUID == 0 && $2 =~ ^[0-9a-f]{64}$ ]] || { echo 'Usage: owner-activate-civic-platform.sh CANDIDATE_CADDY SHA256' >&2; exit 2; }
source=$1; digest=$2
stage=$(mktemp -d /root/civic-platform-edge.XXXXXX)
trap 'rm -rf -- "$stage"' EXIT
live=/etc/caddy/fracta2-edge-https/pertitellu-tls.caddy
baseline=76cc2848a8ed13d77f4040b31e827a24559bcc371f6434174fe529382a311fc8
root=/srv/cogentia/releases/civic-frontend/current
[[ -f $source && ! -L $source ]] || exit 2
cp -- "$source" "$stage/candidate.caddy"
printf '%s  %s\n' "$digest" "$stage/candidate.caddy" | sha256sum -c -
old=$(sha256sum "$live" | cut -d' ' -f1)
[[ $old == "$baseline" || $old == "$digest" ]] || { echo 'Live edge changed; reconcile #93' >&2; exit 3; }
[[ -L $root && -r $root/index.html ]] || exit 4
index_sha=$(sha256sum "$root/index.html" | cut -d' ' -f1)
asset=$(python3 - "$root/index.html" <<'PY'
import re,sys,pathlib
m=re.search(rb'src="(/assets/index-[A-Za-z0-9_-]+\.js)"',pathlib.Path(sys.argv[1]).read_bytes()); assert m; print(m.group(1).decode())
PY
)
asset_sha=$(sha256sum "$root$asset" | cut -d' ' -f1)
# Validate the actual complete Caddy import graph before replacing the one file.
cp -a /etc/caddy/fracta2-edge-https "$stage/edge"
install -m 0644 "$stage/candidate.caddy" "$stage/edge/pertitellu-tls.caddy"
sed "s|/etc/caddy/fracta2-edge-https/|$stage/edge/|g" /etc/caddy/Caddyfile > "$stage/Caddyfile"
caddy validate --config "$stage/Caddyfile" --adapter caddyfile
[[ $(sha256sum "$live" | cut -d' ' -f1) == "$old" ]] || { echo 'Live edge changed during validation' >&2; exit 3; }
# Forward-only: preserve the observed error, never reinstall a previous edge.
if [[ $old != "$digest" ]]; then
  install -m 0644 "$stage/candidate.caddy" "$live"
fi
# Reload even when the file is already installed: a prior reload may have failed.
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile || { echo "CIVIC_PLATFORM_EDGE_FAILED edge=$digest validation" >&2; exit 5; }
systemctl reload caddy || { echo "CIVIC_PLATFORM_EDGE_FAILED edge=$digest reload" >&2; exit 5; }
verify(){
  local base=$1 uid=$2 actual
  actual=$(curl -fsS --max-time 12 "$base/profile" | sha256sum | cut -d' ' -f1) || return 1
  [[ $actual == "$index_sha" ]] || return 1
  actual=$(curl -fsS --max-time 12 "$base$asset" | sha256sum | cut -d' ' -f1) || return 1
  [[ $actual == "$asset_sha" ]] || return 1
  curl -fsS --max-time 12 "$base/api/instance" | python3 -c 'import json,sys; assert json.load(sys.stdin)["instanceId"]==sys.argv[1]' "$uid" || return 1
}
if ! verify https://pertitellu.baronsmariani.org 00000000-0000-0000-0000-000000000010 || ! verify https://lepp.baronsmariani.org 56cc64dd-56a9-452d-8bac-d0fdd8b179e7; then echo "CIVIC_PLATFORM_EDGE_FAILED edge=$digest public_identity_or_bundle" >&2; exit 6; fi
if ! curl -fsS --max-time 12 https://pertitellu.baronsmariani.org/archives | grep 'PDF' >/dev/null; then echo "CIVIC_PLATFORM_EDGE_FAILED edge=$digest archive_or_wiki" >&2; exit 7; fi
if ! curl -fsS --max-time 12 https://pertitellu.baronsmariani.org/wiki | grep 'Wiki de Corte' >/dev/null; then echo "CIVIC_PLATFORM_EDGE_FAILED edge=$digest archive_or_wiki" >&2; exit 7; fi
[[ $(curl -sS --max-time 12 -o /dev/null -w '%{http_code}' https://lepp.baronsmariani.org/archives) == 404 ]] || { echo "CIVIC_PLATFORM_EDGE_FAILED edge=$digest archive_scope" >&2; exit 7; }
printf 'CIVIC_PLATFORM_EDGE_VERIFIED edge=%s index=%s asset=%s\n' "$digest" "$index_sha" "$asset_sha"
