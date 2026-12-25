---
title: FractaNode 2 (fracta2) Provisioning & Hosted Browser Bootstrap Runbook
description: Step-by-step runbook for provisioning fracta2, joining Fractanet, and deploying the Hosted Browser stack.
layout: default
nav_order: 16
date: 2026-08-26T00:00:00.000Z
last_modified_at: 2026-09-10T00:00:00.000Z
language: en
license: CC BY-SA 4.0
canonical_url: https://github.com/JeanHuguesRobert/operium/blob/main/docs/fracta2-node-bootstrap.md
document_role: operational
document_kind: runbook
visibility: public
lifecycle_state: active
author: Jean Hugues Noël Robert, baron Mariani
update_policy: UP-DEFAULT-REVIEWED
classification_source: cogentia.js
classification_version: '1'
classification_rule: explicit-metadata
classification_confidence: high
affiliation: Institut Mariani / C.O.R.S.I.C.A., 1 cours Paoli, F-20250 Corte, Corsica
language: en
status: working-paper
review:
  status: unreviewed
  reviewed_by: []
provenance:
  origin_type: unknown
  origin_repository: unknown
  origin_ref: unknown
  origin_date: unknown
  derived_from: []
---


# FractaNode 2 (fracta2) Bootstrap Runbook

## 1. Node Provisioning & OS Baseline

* **Current observed host (2026-09-10)**: Ubuntu 24.04.4 LTS, ARM64 (`aarch64`), two available CPUs, 11,927 MiB RAM and 4,095 MiB swap. See the [live baseline](hosted-browser-kasmvnc-cdp.md).
* **Recipe scope**: The original installation recipe below targeted x86_64. It has not been validated for the current ARM64 host; verify package architecture and the deployed browser execution mechanism before reprovisioning.
* **Packages**:
  ```bash
  sudo apt update && sudo apt install -y \
    curl git chromium-browser caddy libx11-6 x11-xserver-utils xauth
  ```

## 1a. Oracle Cloud recovery gate (before services or upgrades)

For an Oracle OCI VPS, run the read-only local check:

```bash
bash scripts/ops/check-oci-recovery-readiness.sh
```

Then test a **real** OCI Cloud Shell serial-console session independently of
SSH, and OCI Run Command if the platform supports it. Agent status alone is
not proof of recovery. See the generic [Oracle VPS recovery readiness
runbook](oracle-vps-recovery-readiness.md) and the current Fracta2 observations.
Keep the bootstrap MCP until independent provider recovery is proven.

Before provisioning is accepted, use the **OCI-authenticated** control workstation/Cloud Shell to run `scripts/ops/ensure-oci-console-connection.sh --instance-id "$OCI_INSTANCE_ID" --ssh-public-key-file "$HOME/.ssh/id_ed25519.pub"` (then `--apply` only if a connection is missing). The guest-side check and the real interactive OCI recovery login are separate acceptance tests. Deploy and exercise the independent outbound Bootstrap MCP even when SSH and the public IPv4 work. See [Oracle VPS recovery readiness](oracle-vps-recovery-readiness.md) and [Bootstrap MCP architecture](https://github.com/JeanHuguesRobert/cogentia/blob/main/docs/bootstrap-mcp-recovery-channel.md).


## 2. Install KasmVNC

Historical x86_64 recipe only: the `amd64` artifact below is not an ARM64
installation instruction. KasmVNC `1.5.0-1` is installed on the current host,
but its installation path was not audited in the 2026-09-10 check.

```bash
KASMVNC_VER="1.5.0"
wget "https://github.com/kasmtech/KasmVNC/releases/download/v${KASMVNC_VER}/kasmvncserver_noble_${KASMVNC_VER}_amd64.deb"
sudo apt install -y ./kasmvncserver_noble_${KASMVNC_VER}_amd64.deb
rm kasmvncserver_noble_${KASMVNC_VER}_amd64.deb
```

## 3. Join Fractanet Mesh

```bash
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up --hostname=fracta2 --accept-routes
```

## 4. Install Hosted Browser Template & Scripts

```bash
sudo mkdir -p /opt/operium/bin
sudo cp templates/hosted-browser/start-hosted-browser.sh /opt/operium/bin/
sudo chmod +x /opt/operium/bin/start-hosted-browser.sh
sudo cp templates/hosted-browser/hosted-browser@.service /etc/systemd/system/
sudo systemctl daemon-reload
```

### 4a. Restore the persistent Fracta2 browser resource budget

The 2026-12-24 reboot exposed a missing durable slice policy: all three
memory limits reverted to infinity, disabling the standing tab-regulation
job. Restore the previously observed budget, not a new experiment:
MemoryHigh 8 GiB, MemoryMax 8.5 GiB, MemorySwapMax 1 GiB (see
[Operium #25, 12 December](https://github.com/JeanHuguesRobert/operium/issues/25#issuecomment-7659001434)).
Install `templates/hosted-browser/fracta2-memory-budget.conf` under
`/etc/systemd/system/system-hosted\x2dbrowser.slice.d/50-operium-memory-budget.conf`.
First observe current memory and swap consumption and reconcile any existing
configuration; these are Fracta2 values, not universal Fractanet defaults.
Reload systemd and verify actual cgroup memory.high, memory.max and
memory.swap.max. If the running slice has not adopted them, apply the same
values using systemctl set-property --runtime, without restarting browsers.
The versioned persistent drop-in remains the source of the next boot.
Run the existing standing regulator and verify its next timer receipt.
Do not confuse an installed file with a recovered cgroup policy.

## 5. Instantiate a Personal Hosted Browser

```bash
# Create dedicated user account
sudo useradd -m -s /bin/bash hosted-jhr
sudo usermod -aG kasmvnc-cert hosted-jhr

# Enable and start user session on display :1
sudo systemctl enable --now hosted-browser@hosted-jhr.service

# Verify status
sudo systemctl status hosted-browser@hosted-jhr.service
```

## 6. Configure a Dedicated La Nasa Workspace

The template accepts a per-workspace, non-secret environment file. This keeps
the Unix workspace identity separate from its display number and initial page.

```bash
sudo install -d -o root -g root -m 0755 /etc/operium/hosted-browser
sudo cp templates/hosted-browser/hosted-browser.env.example \
  /etc/operium/hosted-browser/hosted-nasa.env
sudoedit /etc/operium/hosted-browser/hosted-nasa.env
```

Allocate a unique `HOSTED_BROWSER_DISPLAY` (for example `2`). Set
`HOSTED_BROWSER_START_URL` to the observer perspective required:

- `http://127.0.0.1:8794/` when the La Nasa observer is `fracta2` itself;
- `http://rpi3-view:8794/` when the observer is `rpi3-view`.

A literal `127.0.0.1` is local to the Hosted Browser host. Do not use it to
refer to another node; use that node's allow-listed mesh origin or a separately
configured authenticated tunnel/proxy.

## 7. Development tooling

The 2026-09-10 development baseline adds native build tools, Python venv/pip,
Deno, pnpm, coding CLIs and the core repository clones. See
[Fracta2 development environment](fracta2-development.md) for deployed versions,
verification, provisioning, sign-in status and deferred maintenance.
