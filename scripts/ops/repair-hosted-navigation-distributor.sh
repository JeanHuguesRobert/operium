#!/usr/bin/env bash
# Owner migration of the enrolled JHN hosted extension distributor.
# Dry-run by default; no browser/profile/endpoint changes by this installer.
set -Eeuo pipefail
[[ $(hostname -s) == fracta2 ]]
[[ $# -eq 0 || ( $# -eq 1 && $1 == --apply ) ]]
unit=navigation-extension-convergence-jhn.service
timer=navigation-extension-convergence-jhn.timer
repo=/srv/cogentia/repos/cogentia
home=/home/hosted-jeanhuguesrobert/src/cogentia
base=/opt/operium/navigation-extension-updater
old=$base/7c296375cb5d681c75b223d0ae1cec8a4dad7439
rev=d8c0cdfd9aad5c058d4956eda3f8a4c40a8af8e9
new=$base/$rev
file=scripts/ops/install-navigation-extension.mjs
baseline=0e4e209a78b94d032f55223ebcec7e9dcebbd5fb
oldhash=b53d1de14a1e1fa616957bd951f00697851d93b82242e1f0aebf26616340a8eb
newhash=9399236f158737059aea53f01e2a214b6219cc8ea368e441fe5009b30126d976
drop=/etc/systemd/system/$unit.d/20-complete-distributor.conf
fail(){ echo "REFUSED: $*" >&2; exit 2; }
source_bytes(){ if (( EUID == 0 )); then runuser -u ubuntu -- git -C "$repo" show "$rev:$1"; else git -C "$repo" show "$rev:$1"; fi; }
expected_drop(){ local release=${1:-$new}; printf '[Service]\nExecStart=\nExecStart=/usr/bin/node %s/%s %s %s/browser-extension %s\n' "$release" "$file" "$home" "$home" "$baseline"; }
[[ $(systemctl show "$unit" -p User --value) == hosted-jeanhuguesrobert ]] || fail user
[[ $(systemctl show "$unit" -p Group --value) == hosted-jeanhuguesrobert ]] || fail group
[[ $(systemctl show "$unit" -p NoNewPrivileges --value) == yes ]] || fail hardening
[[ $(systemctl show "$unit" -p FragmentPath --value) == /etc/systemd/system/$unit ]] || fail fragment
[[ $(systemctl show "$unit" -p DropInPaths --value) == '' || $(systemctl show "$unit" -p DropInPaths --value) == "$drop" ]] || fail unexpected-dropin
[[ $(systemctl show "$unit" -p ExecStart --value) == *"/usr/bin/node $old/$file $home $home/browser-extension $baseline"* || $(systemctl show "$unit" -p ExecStart --value) == *"/usr/bin/node $new/$file $home $home/browser-extension $baseline"* ]] || fail unexpected-execstart
systemctl is-enabled --quiet "$timer" || fail timer-disabled
for p in "$base" "$old" "$old/$file"; do [[ ! -L $p && $(stat -c %u "$p") == 0 ]] || fail "untrusted $p"; done
[[ $(sha256sum "$old/$file" | cut -d' ' -f1) == "$oldhash" ]] || fail old-digest
[[ $(source_bytes "$file" | sha256sum | cut -d' ' -f1) == "$newhash" ]] || fail new-digest
for f in scripts/ops/reconcile-navigation-extension.mjs scripts/lib/navigation-assistant/gateway-session.js scripts/ops/reload-hosted-navigation-extension.js; do
  source_bytes "$f" | cmp - "$old/$f" || fail "dependency drift $f"
done
if [[ -e $drop || -L $drop ]]; then [[ ! -L $drop && $(stat -c %u "$drop") == 0 ]] && { expected_drop "$old" | cmp -s - "$drop" || expected_drop | cmp -s - "$drop"; } || fail dropin-conflict; fi
if [[ -e $new || -L $new ]]; then
 [[ -d $new && ! -L $new && $(stat -c %u "$new") == 0 ]] || fail release-directory
 [[ $(sha256sum "$new/$file" | cut -d' ' -f1) == "$newhash" ]] || fail release-conflict
 for f in package.json scripts/ops/reconcile-navigation-extension.mjs scripts/lib/navigation-assistant/gateway-session.js scripts/ops/reload-hosted-navigation-extension.js; do cmp "$old/$f" "$new/$f" || fail "release dependency drift $f"; done
fi
if [[ ${1:-} != --apply ]]; then
 echo "PLAN: install pinned $rev in $new; retarget only $unit; run under its existing owner; verify complete-package receipt and crash-recoverable lock; retain enabled timer and browser session."
 exit 0
fi
(( EUID == 0 )) || fail 'owner root required'
if [[ ! -d $new ]]; then
 stage=$(mktemp -d "$base/.repair.XXXXXXXX")
 trap 'rm -rf -- "$stage"' EXIT
 cp -a "$old/." "$stage/"
 source_bytes "$file" > "$stage/$file"
 chmod 0644 "$stage/$file"
 [[ $(sha256sum "$stage/$file" | cut -d' ' -f1) == "$newhash" ]] || fail staged-digest
 /usr/bin/node --check "$stage/$file"
 chmod 0755 "$stage"
 mv -T -- "$stage" "$new"
 trap - EXIT
fi
systemctl stop "$timer"
trap 'systemctl start "$timer"' EXIT
# Do not terminate an in-flight owner-local install.
for ((i=0;i<120;i++)); do
 state=$(systemctl show "$unit" -p ActiveState --value)
 [[ $state == inactive || $state == failed ]] && break
 sleep 1
done
[[ $state == inactive || $state == failed ]] || fail owner-job-still-active
install -d -m 0755 "$(dirname "$drop")"
if ! expected_drop | cmp -s - "$drop"; then
 # The old timer is stopped and no legacy writer remains active. Leave its
 # PID sentinel to the new distributor's own prior-boot reconciliation.
 if [[ -e $drop ]] && ! expected_drop "$old" | cmp -s - "$drop"; then fail concurrent-dropin-change; fi
 tmp=$(mktemp "$(dirname "$drop")/.distributor.XXXXXXXX")
 expected_drop > "$tmp"; chmod 0644 "$tmp"; mv -T -- "$tmp" "$drop"
fi
systemctl daemon-reload
[[ $(systemctl show "$unit" -p ExecStart --value) == *"/usr/bin/node $new/$file $home $home/browser-extension $baseline"* ]] || fail effective-execstart
start=$(date -u '+%Y-%m-%d %H:%M:%S UTC')
systemctl start "$unit"
journalctl -u "$unit" --since "$start" --no-pager -o cat | python3 -c '
import sys,json
rows=[]
for line in sys.stdin:
 try: v=json.loads(line)
 except ValueError: continue
 if v.get("event")=="operium.convergence.observed.v1": rows.append(v)
assert rows,"no convergence receipt"
v=rows[-1]; d=v["detail"]
assert v["ok"] and d.get("verified_runtime_files",0)>=15 and d["installed_revision"]==d["desired_revision"],d
print(json.dumps(d,ensure_ascii=False))'
systemctl start "$timer"
trap - EXIT
systemctl is-active --quiet "$timer"
echo 'PASS: full extension package verified by owner-local distributor; no browser restart.'
