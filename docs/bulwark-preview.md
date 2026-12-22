---
title: Bulwark local preview
document_role: operational
document_kind: runbook
visibility: public
lifecycle_state: active
language: en
last_modified_at: '2026-12-22'
license: CC BY-SA 4.0
update_policy: UP-DEFAULT-REVIEWED
---

# Bulwark local preview

Bulwark 1.23.0 runs directly on Node.js and systemd user services. No container
runtime is required. The ARM64 standalone archive was verified against the
release asset digest
`216f419396368002218d6872721d5ec3ad16414b2d16fa1977c1f7016facaa01`.
Stalwart 1.1.0 meets the release's minimum of 1.0.3.

## Layout

| Component | Location |
| --- | --- |
| Standalone runtime | `~/.local/opt/bulwark/1.23.0` |
| Private configuration | `~/.config/bulwark/preview.env` |
| Application state | `~/.local/state/bulwark` |
| Local proxy | `~/.local/lib/bulwark-preview/proxy.mjs` |
| User units | `~/.config/systemd/user/bulwark-preview*.service` |

The proxy listens on loopback port 3037 and forwards the UI to loopback port
3038. It forwards JMAP paths to the local Stalwart listener on port 8080 and
rewrites the JMAP session URLs for the preview origin. The proxy does not
publish a Stalwart administration endpoint. It is a preview adapter. The
production design must use the intended HTTPS origin in Stalwart discovery.

## Provision

Download the official `bulwark-standalone-1.23.0-linux-arm64.tar.gz` release
from `https://github.com/bulwarkmail/webmail/releases/tag/1.23.0`. Verify its
SHA-256 before extracting `bulwark-standalone/` into the runtime location
above. Use a matching architecture and a supported Node.js version.

Copy the proxy and units from this repository.

```bash
install -Dm 0644 scripts/ops/bulwark-preview-proxy.mjs \
  "$HOME/.local/lib/bulwark-preview/proxy.mjs"
install -Dm 0644 templates/bulwark/bulwark-preview.service \
  "$HOME/.config/systemd/user/bulwark-preview.service"
install -Dm 0644 templates/bulwark/bulwark-preview-proxy.service \
  "$HOME/.config/systemd/user/bulwark-preview-proxy.service"
```

Create `preview.env` with mode 0600. Set `NODE_ENV=production`,
`HOSTNAME=127.0.0.1`, `PORT=3038`, `APP_NAME=Messagerie`,
`JMAP_SERVER_URL=http://127.0.0.1:3037`, `NO_THIRD_PARTY_TRAFFIC=true`,
`BULWARK_TELEMETRY=off` and `NEXT_TELEMETRY_DISABLED=1`.
Generate a random `SESSION_SECRET` locally. Set `ADMIN_CONFIG_DIR`,
`ADMIN_STATE_DIR`, `TELEMETRY_DATA_DIR`, `SETTINGS_DATA_DIR`,
`PLUGIN_SECRETS_DIR`, `VERSION_CHECK_DATA_DIR` and `LICENSE_DATA_DIR`
to separate directories under the private application state path. Never
commit the environment file.

```bash
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
systemctl --user daemon-reload
systemctl --user enable --now bulwark-preview.service bulwark-preview-proxy.service
systemctl --user show bulwark-preview.service -p ActiveState -p MemoryCurrent -p MemoryPeak
curl -fsS -o /dev/null http://127.0.0.1:3037/
```

The units start with the user manager. Without lingering, they do not
guarantee startup before login or survival after the last user session.
A system service is the appropriate next step for a permanent deployment.

## Access and verification

Forward port 3037 over SSH and open `http://127.0.0.1:3037/` locally.
Check `/jmap/session` through the proxy and verify that the four advertised
JMAP URLs use the preview origin. This anonymous check does not verify login
or access to a mailbox.

The 2026-12-17 ARM64 check returned HTTP 200 for the UI, five static assets
and JMAP discovery. Twenty UI requests with four concurrent workers all
succeeded. Bulwark used approximately 151–160 MiB after the requests, the
proxy about 26 MiB, and the standalone files occupied 233 MiB. No mail was
sent. On 22 December the two local UI HTTP probes timed out; the previous successful
observation is historical, not a current service-health claim.
Production HTTPS, identity-provider login and authenticated mailbox
access remain to be verified.

Stop the preview with
`systemctl --user disable --now bulwark-preview-proxy.service bulwark-preview.service`.
This retains configuration and application state.
