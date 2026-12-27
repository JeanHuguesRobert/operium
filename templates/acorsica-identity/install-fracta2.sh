#!/usr/bin/env bash
# First installation / exact-state resumption on the authorized Fracta2 owner route.
# Default: read-only preflight with ephemeral credentials. --apply requires actual
# delegated super authority or the independently authenticated node owner.
set -euo pipefail
umask 077
apply=0
case "${1:---check}" in --check) ;; --apply) apply=1 ;; *) echo 'Usage: install-fracta2.sh [--check|--apply]' >&2; exit 2;; esac
test "$#" -le 1
test "$(hostname -s)" = fracta2
here=$(cd "$(dirname "$0")" && pwd)
app=/srv/cogentia/repos/acorsica.org
vault_env=/srv/cogentia/repos/inseme/.env
unit=acorsica-identity.service
etc=/etc/acorsica-identity
test -r "$vault_env"
for repo in "$app" "$(git -C "$here" rev-parse --show-toplevel)"; do
  test "$(git -C "$repo" branch --show-current)" = main
  test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"
  test "$(git -C "$repo" rev-parse HEAD)" = "$(git -C "$repo" rev-parse origin/main)"
done
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
curl -fsS --max-time 15 https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt -o "$d/postgres-ca.pem"
test "$(openssl x509 -in "$d/postgres-ca.pem" -noout -fingerprint -sha256 | cut -d= -f2)" = '80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA'
IDENTITY_PROVISION_DIR="$d" node --env-file="$vault_env" --input-type=module <<'JS'
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
try {
  const dir=process.env.IDENTITY_PROVISION_DIR;
  const u=process.env.SUPABASE_URL||process.env.VITE_SUPABASE_URL,k=process.env.SUPABASE_SERVICE_ROLE_KEY;
  if(new URL(u).hostname!=='ndiysuhzmztatpxbkezn.supabase.co'||!k)throw Error();
  const map={identity_auth_database_url:'auth-database-url',identity_registry_database_url:'registry-database-url',identity_instance_secret:'identity-secret'};
  const keys=Object.keys(map);
  const r=await fetch(u+'/rest/v1/instance_config?select=key,value,is_secret,is_public&instance_id=eq.00000000-0000-0000-0000-000000000001&key=in.('+keys.join(',')+')',{headers:{apikey:k,Authorization:'Bearer '+k},signal:AbortSignal.timeout(12000)});
  if(!r.ok)throw Error();
  const rows=await r.json();
  if(rows.length!==keys.length||keys.some(key=>!rows.some(x=>x.key===key&&x.is_secret===true&&x.is_public===false&&typeof x.value==='string'&&x.value.length)))throw Error();
  if(rows.find(x=>x.key==='identity_instance_secret').value.length<32)throw Error();
  for(const key of keys)writeFileSync(join(dir,map[key]),rows.find(x=>x.key===key).value,{mode:0o600,flag:'wx'});
  console.log('Three classified JHN Vault references verified; no values disclosed');
} catch {console.error('Scoped Vault materialization failed');process.exitCode=1}
JS
systemd-analyze verify "$here/$unit"
fragment=$(systemctl show "$unit" -p FragmentPath --value)
test -z "$fragment" || test "$fragment" = "/etc/systemd/system/$unit"
if ! systemctl is-active --quiet "$unit"; then
  if ss -ltn | grep -q ':8769 '; then echo 'Port 8769 occupied by an unqualified listener' >&2; exit 1; fi
fi
echo 'Identity installation preflight PASS'
if test "$apply" = 0; then exit 0; fi
# Refuse to replace an existing divergent secret or configuration. The exact
# owner-run operation only creates missing files and resumes identical state.
sudo -n true
sudo -n test ! -L "$etc"
if sudo -n test -e "$etc"; then
  test "$(sudo -n stat -c '%u:%g:%a:%F' "$etc")" = '0:0:700:directory'
else
  sudo -n install -d -o root -g root -m 0700 "$etc"
fi
exact_install() {
  local src="$1" dst="$2" mode="$3"
  sudo -n test ! -L "$dst"
  if sudo -n test -e "$dst"; then
    sudo -n cmp -s "$src" "$dst" || { echo "Existing configuration differs: $dst" >&2; return 1; }
    test "$(sudo -n stat -c '%u:%g:%a:%F' "$dst")" = "0:0:${mode#0}:regular file"
  else
    sudo -n install -o root -g root -m "$mode" "$src" "$dst"
  fi
}
for f in auth-database-url registry-database-url identity-secret postgres-ca.pem; do
  exact_install "$d/$f" "$etc/$f" 0600
done
exact_install "$here/identity.env.example" "$etc/identity.env" 0600
exact_install "$here/$unit" "/etc/systemd/system/$unit" 0644
sudo -n systemctl daemon-reload
sudo -n systemctl start "$unit"
for i in $(seq 1 60); do
  if curl -sf --max-time 2 -H 'Host: id.acorsica.org' http://127.0.0.1:8769/health >"$d/health.json"; then break; fi
  sleep 0.5
done
curl -sf --max-time 5 -H 'Host: id.acorsica.org' http://127.0.0.1:8769/.well-known/oauth-authorization-server/api/auth >"$d/oauth.json"
node --input-type=module - "$d" <<'JS'
import {readFileSync} from 'node:fs';import {join} from 'node:path';import assert from 'node:assert/strict';
const get=n=>JSON.parse(readFileSync(join(process.argv[2],n+'.json'),'utf8'));
assert.equal(get('health').status,'ok');const o=get('oauth');assert.equal(o.issuer,'https://id.acorsica.org/api/auth');assert.equal(o.client_id_metadata_document_supported,true);
console.log('Permanent loopback health and OAuth/CIMD discovery PASS');
JS
sudo -n systemctl enable "$unit"
systemctl show "$unit" -p LoadState -p ActiveState -p MainPID -p WorkingDirectory -p FragmentPath -p UnitFileState
echo 'IDENTITY_INSTALL_OK (no DNS or Caddy change)'
