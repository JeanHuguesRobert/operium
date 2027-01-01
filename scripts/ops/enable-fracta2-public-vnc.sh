#!/usr/bin/env bash
# Restore the historical native IPv4 VNC ingress on the successor node.
# Only TCP 5900 is added; the existing authenticated RFB backend is unchanged.
set -Eeuo pipefail
repo=$(cd -- "$(dirname -- "$0")/../.." && pwd)
units="$repo/templates/hosted-browser"
ipt=/usr/sbin/iptables
persist=/etc/iptables/rules.v4
if [[ ${1:-} != --apply ]]; then
  systemd-analyze verify "$units/vnc-proxy.socket" "$units/vnc-proxy.service"
  echo 'PREFLIGHT_OK: TCP 5900 -> local RFB 5911; no changes made'
  exit 0
fi
[[ $(id -u) == 0 && $(hostname -s) == fracta2 ]]
systemctl is-active --quiet hosted-browser-rfb@hosted-jeanhuguesrobert.service
# Do not install over a different, existing unit or open a second public port.
for unit in vnc-proxy.socket vnc-proxy.service; do
  dst="/etc/systemd/system/$unit"
  [[ ! -e $dst ]] || cmp -s "$units/$unit" "$dst"
done
$ipt -w -C INPUT -j REJECT --reject-with icmp-host-prohibited
# Preserve the legacy per-source rate limit; do not change RFB authentication.
iface=$(ip -4 route show default | awk 'NR==1 {for(i=1;i<=NF;i++) if($i=="dev") print $(i+1)}')
[[ -n $iface && -d /sys/class/net/$iface ]]
rule=(-i "$iface" -p tcp -m state --state NEW --dport 5900 -m hashlimit --hashlimit-upto 12/minute --hashlimit-burst 20 --hashlimit-mode srcip --hashlimit-name vnc5900 -j ACCEPT)
for unit in vnc-proxy.socket vnc-proxy.service; do
  install -m 0644 "$units/$unit" "/etc/systemd/system/$unit"
done
systemctl daemon-reload
systemctl enable --now vnc-proxy.socket
# The actual protocol, not just a listening socket, must respond before exposure.
node "$repo/scripts/ops/hosted-browser-functional-probe.js" --rfb --port 5900
if ! $ipt -w -C INPUT "${rule[@]}" 2>/dev/null; then
  # Insert immediately before the existing final rejection; keep prior controls.
  line=$($ipt -w -S INPUT | awk '$1=="-A"{n++;if($0=="-A INPUT -j REJECT --reject-with icmp-host-prohibited"){print n;exit}}')
  [[ $line =~ ^[0-9]+$ ]]
  $ipt -w -I INPUT "$line" "${rule[@]}"
fi
tmp=$(mktemp -p /etc/iptables rules.v4.vnc-XXXXXXXX)
trap 'rm -f -- "$tmp"' EXIT
/usr/sbin/iptables-save > "$tmp"
grep -Eq -- '^-A INPUT .*--dport 5900 .*--hashlimit-name vnc5900 .* -j ACCEPT$' "$tmp" || grep -Eq -- '^-A INPUT .*--dport 5900 .*--hashlimit-name vnc5900.* -j ACCEPT$' "$tmp"
for port in 22 80 443; do
  grep -Eq -- "^-A INPUT .*--dport ${port} -j ACCEPT$" "$tmp"
done
chmod 0644 "$tmp"
mv -f "$tmp" "$persist"
trap - EXIT
systemctl is-active --quiet vnc-proxy.socket
systemctl is-enabled --quiet vnc-proxy.socket
systemctl is-active --quiet caddy
node "$repo/scripts/ops/hosted-browser-functional-probe.js" --rfb --port 5911
printf 'PASS: IPv4 native ingress 5900 configured; independent Internet client verification remains required.\n'
