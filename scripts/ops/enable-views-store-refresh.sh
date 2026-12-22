#!/usr/bin/env bash
# Owner installation of the regular unprivileged public views publisher.
set -Eeuo pipefail
root=/srv/cogentia/repos/operium
cogentia=/srv/cogentia/repos/cogentia
[[ $(hostname -s) == fracta2 ]]
[[ $# -eq 0 || ( $# -eq 1 && $1 == --apply ) ]]
[[ $(systemctl show views-store.service -p User --value) == ubuntu ]]
systemctl is-active --quiet views-store.service
[[ -d /srv/views && ! -L /srv/views ]]
for f in /srv/views/*; do
  [[ ! -e "$f" ]] && continue
  [[ -f "$f" && ! -L "$f" ]] || { echo "Unexpected public destination file" >&2; exit 2; }
  case "$(basename "$f")" in corpus-state.md|corpus-state.json|current-issues-list.md|continuations-list.md|fix-bugs-first-dashboard.md|fix-bugs-first-dashboard.json|fix-bugs-first-dashboard.html) ;; *) echo 'Unqualified existing file: reconcile first' >&2; exit 2;; esac
done
for f in views-store-refresh.service views-store-refresh.timer; do
  [[ -s "$root/profiles/systemd/$f" ]]
  if [[ -e /etc/systemd/system/$f ]] && ! cmp -s "$root/profiles/systemd/$f" "/etc/systemd/system/$f"; then echo "Existing $f differs; reconcile first" >&2; exit 2; fi
done
systemd-analyze verify "$root/profiles/systemd/views-store-refresh.service" "$root/profiles/systemd/views-store-refresh.timer"
if [[ ${1:-} != --apply ]]; then
  /usr/local/bin/node "$cogentia/scripts/check-local-views-publication.js"
  echo 'PLAN: give Ubuntu ownership only of the dedicated public Views Store directory; install hourly unprivileged refresh; run initial publication and verify HTTPS.'
  exit 0
fi
(( EUID == 0 )) || { echo 'Owner-authorized root operation required' >&2; exit 2; }
runuser -u ubuntu -- /usr/local/bin/node "$cogentia/scripts/check-local-views-publication.js"
chown ubuntu:ubuntu /srv/views
chmod 0755 /srv/views
for f in views-store-refresh.service views-store-refresh.timer; do install -m 0644 "$root/profiles/systemd/$f" "/etc/systemd/system/$f"; done
systemctl daemon-reload
systemctl start views-store-refresh.service
base=https://cogentia.fractavolta.com
for f in corpus-state.md corpus-state.json current-issues-list.md continuations-list.md; do
  curl -fsS --max-time 10 "$base/views/$f?raw" | cmp - "/srv/views/$f"
done
grep -Fxq 'content_type: aggregate' /srv/views/continuations-list.md
curl -fsS --max-time 10 "$base/api/views" >/dev/null
systemctl enable --now views-store-refresh.timer
systemctl is-active --quiet views-store-refresh.timer
systemctl list-timers --all views-store-refresh.timer --no-pager
echo 'PASS: four public views refreshed; continuation aggregate live; hourly refresh enabled'
