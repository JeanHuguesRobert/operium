---
title: "Hosted Browser POC Architecture (KasmVNC + Chromium + CDP)"
description: "Architecture, isolation model, multi-user separation, and dual human/machine operation for Hosted Browsers on FractaNodes."
layout: default
nav_order: 15
date: 2026-08-26T00:00:00.000Z
last_modified_at: 2026-11-05T00:00:00.000Z
language: en
license: CC BY-SA 4.0
canonical_url: https://github.com/JeanHuguesRobert/operium/blob/main/docs/hosted-browser-kasmvnc-cdp.md
document_role: operational
document_kind: architecture-note
visibility: public
lifecycle_state: active
author: "Jean Hugues Noël Robert, baron Mariani"
affiliation: "Institut Mariani / C.O.R.S.I.C.A."
status: working-paper
provenance:
  origin_type: repository
  origin_repository: JeanHuguesRobert/operium
  origin_ref: unknown
  origin_date: unknown
  derived_from: []
review:
  status: unreviewed
  reviewed_by: []
update_policy: UP-DEFAULT-REVIEWED
classification_source: "cogentia.js"
classification_version: "1"
classification_rule: "explicit-metadata"
classification_confidence: "high"
---

# Hosted Browser POC Architecture

## 1. Vision & Core Invariant

The Hosted Browser decouples personal browsing and agent automation from physical client hardware:

> **The personal environment belongs to the person, not to the physical terminal.**

A Hosted Browser session provides two symmetric access surfaces to the same underlying browser state:
1. **Human Interaction Surface**: Ultra low-latency web UI via **KasmVNC** (open-source GPL-2.0).
2. **Machine Automation Surface**: Scoped, local-only **Chrome DevTools Protocol (CDP)** for autonomous agents.

```mermaid
graph TD
    subgraph "Client Tier"
        Human["Human User (Old PC / Laptop / Tablet)"]
        Agent["Autonomous Agent (John / Codex / Antigravity)"]
    end

    subgraph "FractaNode Tier (fracta2 / Ubuntu Linux)"
        VNC["KasmVNC Server (Websocket 127.0.0.1:8444)"]
        CDP["Native CDP Port (127.0.0.1:9223)"]
        Chromium["Chromium Browser Instance"]
        Profile["Persistent Profile (/home/user/.hosted-browser)"]
        Caddy["Caddy Reverse Proxy (HTTPS + Tailscale auth)"]
    end

    Human -->|"HTTPS / WebSocket (KasmVNC UI)"| Caddy
    Agent -->|"Fractanet Wire / Tailscale"| CDP
    Caddy --> VNC
    VNC --> Chromium
    CDP --> Chromium
    Chromium <--> Profile
```

---

### Workspace configurator recovery (15 November 2026)

scripts/ops/configure-hosted-browser-workspace.sh is recovered from the deployed Fracta2 helper, with the canonical advisory policy applied and an FBF correction: unlike the historical writer, the reconciled script preserves unrelated environment-file keys without evaluating or printing them. Its dry-run accepts kiosk settings, rejects unverified desktop waiver labels, and does not restart services or rewrite files. Test: node scripts/test-configure-hosted-browser-workspace.js. Actual writes still require host administrator rights, and the new source has not been installed over the live helper. The policy gate remains advisory unless independently verified authority is bound to the effect.

### Openbox desktop health menu provenance (15 November 2026)

The desktop menu already installed on Fracta2 refers to an external health-pipe helper. The corresponding historical script and the FractaNode menu are recovered as canonical templates. A read-only smoke test generates the health menu using an isolated home and parses its XML; it does not open a desktop, reload Caddy or restart any browser. Run node scripts/test-hosted-browser-health-menu.js. The health output is a local workspace diagnostic, not a publicly published operational report.

### Hosted Browser canonical source versus deployed executable (15 November 2026)

Direct SHA-256 comparison found that the Fracta2 installed launcher and supervisor match the two scripts from the historical PR #50 branch, not the previously committed canonical launcher. The deployed launcher contains the option SecurityTypes None in its vncserver command while independently passing a PasswordFile. This leaves the VNC-protocol authentication semantics unproven by the Caddy HTTP checks; the prior assertion of independent KasmVNC credential enforcement must not be treated as an established security fact. The two VNC and CDP ports examined remain bound to 127.0.0.1, and the public Caddy gateway still has its own challenge, but localhost-only does not alone prevent one local Unix user from attempting to access another session.

The reconciled launcher in main preserves the historical kiosk/desktop Openbox and supervisor model but removes SecurityTypes None, keeps PasswordFile, validates workspace key/display, and shell-quotes all inherited variables written into the generated runner. Synthetic tests exercise the shell quoting with a hostile URL and ensure no generated command runs. No privileged replacement of the deployed launcher nor session restart has happened as part of the source reconciliation. The installed executable therefore requires a separately verified copy and authentication probe before claiming the defect corrected in production. Do not replace the live executable with an untested copy or restart active workspaces blindly.

### Recovered bounded browser supervisor from #49/#50 (15 November 2026)

The historical kiosk restart supervisor is now preserved in the canonical source at templates/hosted-browser/supervise-hosted-browser.sh. It supervises only the Chromium/Brave child, records exit codes, bounds the crash streak and applies a cooldown/backoff; its synthetic test uses an isolated fake browser and temporary profile, with no KasmVNC/Caddy/systemd invocation. Run node scripts/test-hosted-browser-supervisor.js to verify repeated failure terminates predictably and restart-off propagates the exit code. Read-only inspection on Fracta2 established that the historical supervisor from PR #50 is already installed and used by the deployed launcher, with byte-identical source SHA-256 values. The earlier statement that the supervisor had never been installed is superseded. The canonical repository is now being reconciled with that deployed reality, while retaining the newer source-level authentication protections.

### Historical #25/#48 inventory recovered without credentials (15 November 2026)

The older draft branch includes a list-hosted-browser-workspaces shell tool. Its useful observational contract has been reimplemented in the canonical main as scripts/ops/list-hosted-browser-workspaces.js. It reads only regular workspace .env configuration files, without executing their contents, and emits only the workspace key, display, and declared session/assurance values. It omits URLs, credentials, arbitrary env keys and file paths. The optional --env-dir permits fixture testing; default is /etc/operium/hosted-browser. It does not inspect or certify systemd status, network authentication or Principal rights; an unknown field is explicitly unknown. If a private environment file cannot be read as the current user, the output is explicitly incomplete and reports an unreadable count without disclosing its name. Do not escalate privileges just to make this inventory green. Test: node scripts/test-list-hosted-browser-workspaces.js.

### Historical #49 workspace policy recovered (15 November 2026)

The read-only hosted-workspace-policy.sh check command validates the legacy policy vocabulary and refuses host-administration requests. Unlike the #50 prototype, the checker does not accept caller-provided principal-lab, future-idp or mesh labels as proof of authority; desktop requests are denied until network authentication and Principal waiver are independently verified at a real enforcement boundary. A kiosk advisory is not proof of login or permission.

This checker is not wired into the systemd launcher or provisioner yet. It can detect invalid plans but cannot enforce access by itself. The old laboratory sesame, Caddy templates and sessions have not been restored into production. Regression: node scripts/test-hosted-workspace-policy.js.

## 2. Multi-User Isolation & Security Constraints

* **Strict Unix Account Separation**: Each user operates under a dedicated Unix UID (e.g. `hosted-jhr`, `hosted-pilot`).
* **Profile Privacy**: `chmod 700 /home/${USER}/.hosted-browser`. Cookies, session tokens, and localStorage never leak across users.
* **CDP Scoping**: CDP is bound exclusively to `127.0.0.1` or the Fractanet Tailscale mesh. It is **never** exposed to the public Internet.
* **Exclusion of Kasm Workspaces**: The deployment intentionally uses only standalone **KasmVNC (GPL-2.0)** without proprietary Kasm Workspaces or heavy Docker/OCI layers.

---

### 2026-11-05 — Multi-user provisioning reality check (Fracta2)

Read-only observation confirms only one configured hosted-browser instance,
with its dedicated Unix account, and a running `hosted-browser@` service.
The public HTTPS endpoint `browser.fractavolta.com` replies with HTTP 401
(authentication challenge); this is **reachability**, not a successful user
session or authorization/security audit.

The canonical provisioner is
[`scripts/ops/provision-hosted-browser-user.sh`](../scripts/ops/provision-hosted-browser-user.sh).
It derives the Unix account name from the canonical Gmail **local part**
(remove dots and prefix `hosted-`), so a descriptive person's name is not
necessarily the account key. It also requires a unique X display and **two
private pre-created password files** (KasmVNC and RFB), and root privileges.
Do not treat `--dry-run` as an operational preflight: it skips root,
password-file and group prerequisites. In the 2026-11-05 read-only probe,
`getent group kasmvnc-cert` returned no entry; the canonical script currently
requires that group. Reconcile that prerequisite before deployment rather
than silently weakening isolation.

A separately installed `cogentia-super.service` and its root-owned socket
were observed active on Fracta2, but **the deployed MCP super path has not
been proven end-to-end**. The service and socket alone do not authorize a
privileged command; the COP grant must bind target, script and
`execution_mode: super`, and the privileged broker must verify it. The
connected `cogentia_host_process_prepare` tool observed on 2026-11-05
exposes no `execution_mode` input, so its default `normal` EXPOSE cannot
be promoted to a root operation without a newly prepared and approved
`super` payload. See the [Cogentia MCP status](https://github.com/JeanHuguesRobert/cogentia/blob/main/docs/cogentia-mcp.md).

**Pilot acceptance remains pending:** a distinct private profile,
independent credentials, separate VNC/CDP ports, protected network routing,
client compatibility, and verified absence of session cross-talk. No
credentials or identifying information about pilot participants belongs in
this public document.

### 2026-11-05 — Two isolated browsers on one public hostname (live)

The earlier read-only inventory and pending pilot acceptance above were
**superseded later on 2026-11-05**. Two isolated Unix users and KasmVNC
instances now run concurrently on Fracta2: displays `:1` and `:2`, local-only
KasmVNC TLS ports `8444` and `8445`, local-only browser CDP ports `9223`
and `9224`. Each has its own home, Chromium/Brave profile and KasmVNC
password database; no profile sharing was configured. The second workspace
uses kiosk mode, independently of the first desktop workspace.

**One canonical entry point:** `https://browser.fractavolta.com/` serves
both users. Caddy's Basic authentication establishes the username and then
routes all HTTP and WebSocket traffic to the corresponding KasmVNC upstream.
The upstream KasmVNC was previously assumed to independently validate that account's credentials;
username switching does **not** share sessions. An earlier experimental
`/frederic/` path route was removed. The existing `/.well-known/soma` and
`/soma/*` reverse-proxy paths are preserved separately.

**Observed:** each account returned HTTP `200` through the *same public URL*
with its own credentials; incorrect or unknown credentials returned `401`;
both systemd session units and the Caddy proxy remained active. A direct
KasmVNC WebSocket upgrade with the expected `Origin` returned `101`.
A complete, authenticated public WebSocket handshake and interactive client
session require an additional client-side Reality Test, not inferred from
HTTP success alone.

**Operational caveat:** the current Caddy Basic-auth password hashes and the
individual KasmVNC password files must be changed **together** for each user;
independent password rotation would otherwise produce two different login
checks. Never commit passwords, private KasmVNC password databases, or
private TLS credentials. The existing lab assurance policy for public
workspaces has not been upgraded by this routing change. Production access
controls should eventually move to a stronger identity provider while
preserving per-user routing and Unix isolation. Related: #25 and #49.

## 3. Checkpoints & Verification Criteria

| Checkpoint | Target Property | Verification Method |
|---|---|---|
| **Checkpoint A** | Resilient FractaNode baseline | Host online on Tailscale mesh, zero swap pressure, monitored by Operium. |
| **Checkpoint B** | Persistent Single-User Session | Human logs into services (Gmail/ChatGPT), restarts systemd service, verifies session persistence. |
| **Checkpoint C** | Multi-User Independence | 2 separate users running simultaneously on distinct displays/ports with zero cross-talk. |
| **Checkpoint D** | Dual Human/Machine Control | Human interacts via KasmVNC while local script navigates and reads DOM via CDP. |

---

## 4. Resource Baseline & Performance Targets
 
* **Idle footprint per user**: ~180 MB RAM (Chromium base + KasmVNC daemon).
* **Active browsing footprint**: ~450 MB – 850 MB RAM per active tab cluster.
* **Network consumption**: ~15–40 KB/s during text typing/reading; ~120 KB/s on full redraws.

### Historical Baseline (`fracta2` — 2026-08-26; superseded)

This table preserves the earlier observation; it is not the current host inventory.

| Parameter | Observed Live Value | Notes |
|---|---|---|
| **Host / OS** | `fracta2` · Ubuntu 24.04 LTS (x86_64) | OCI Marseille `VM.Standard.E2.1.Micro` |
| **KasmVNC** | v1.5.0-1 | Port :8444 / HTTP :80 via Caddy |
| **Chromium Engine** | Google Chrome 152.0.7977.64 | CDP :9223 active |
| **Window Manager** | Openbox lightweight WM | Minimal memory footprint |
| **Framerate & Codec** | 24 FPS · JPEG `quality: 6` | `nearest` video encoder, low CPU overhead |
| **Memory Allocation** | 1 GB RAM + 4 GB NVMe Swap | 432 MB free RAM nominal |
| **CPU Utilization** | **~91% CPU Idle (0% Steal)** | Stable under continuous session |
| **Control Plane** | ONA (:8794) + SOMA discovery | Advertises to fracta Blackboard every 3 min |


### Observed Live Baseline (`fracta2` — 2026-09-10)

Read-only checks ran over SSH through `fracta`: `/etc/os-release`, `uname -m`,
`nproc`, `free -m`, `dpkg-query`, `systemctl`, `ss -ltn`, and an HTTP GET of
`http://127.0.0.1:9223/json/version`. No services or browser state were changed.

| Parameter | Observed value | Evidence / limit |
|---|---|---|
| Host / OS | `fracta2`, Ubuntu 24.04.4 LTS, ARM64 (`aarch64`) | OS release and kernel architecture; current OCI shape not checked |
| Compute | 2 available CPUs; 11,927 MiB RAM; 4,095 MiB swap | `nproc` and `free -m`; swap unused at observation |
| KasmVNC | Package `1.5.0-1`; loopback listener :8444 | Hosted-browser, browser supervisor, and companion RFB services active |
| Browser automation | CDP responds on loopback :9223; reports `Chrome/152.0.7977.83` | Browser metadata only; navigation, clicks, screenshots and login persistence not exercised |
| Navigation gateway | `navigation-assistant-gateway.service` active | Listeners on loopback and mesh :8776; workflow not tested |
| Server services | Operium Node Agent, Caddy, cron and Tailscale active | ONA :8794 and HTTP :80 listening; heartbeat delivery and reboot recovery not checked |
| Development tools | Node, Python 3 and Git found on PATH | Installed commands, not a full build validation |

The CDP user-agent reports Linux x86_64 while the host kernel reports ARM64.
The browser's execution mechanism was not inspected; do not infer host
architecture from the user-agent. Remote graphical interaction still requires
end-to-end validation; see [session status](remote-web-session-status.md).

Correction trace (2026-09-10): the earlier 1 GB x86 micro-instance description
was stale. The current baseline is ARM64 with two available CPUs and roughly
12 GB RAM. Keep measurements dated and verify the live host before choosing
architecture-specific packages or capacity limits.


## Human-only voluntary dormancy (2026-12-09)

Source implementation, not yet deployed. The installed launcher predates the
2026-11-15 canonical reconciliation (0c960f7): retain the canonical input
validation, shell quoting and authenticated VNC defaults rather than importing
the older installed launcher. Validate the effective display before deriving
ports. The existing supervisor can keep
KasmVNC/Openbox alive while gracefully closing Brave through the existing CDP
helper. A workspace opts in explicitly with:

```ini
HOSTED_BROWSER_IDLE_MODE=human-only
HOSTED_BROWSER_IDLE_SECONDS=1800
```

The policy is disabled by default, and cannot be enabled by this path if an
automation extension is configured. Only dedicate it to sessions without
unattended work. Established TCP connections to the local KasmVNC, RFB or CDP
ports conservatively count as activity; a failed probe resets the idle timer.
The policy does not infer actual keyboard inactivity or inspect pages. It
requires successful graceful close and normal child exit before waiting for
wake; no TERM/KILL fallback is used. Two consecutive active samples (5 s
interval) trigger wake, with saved-session restoration. Uncertain wake
observations favor availability. Brief health probes may postpone sleep or,
if sustained, wake the browser. The existing VNC health check stays unchanged.

The synthetic supervisor regression verifies connection protection, probe
failure protection, clean sleep, no immediate respawn, and connection-driven
restart with the session-restore flag.

Reality evidence, 2026-12-09: the Principal ran
`python3 scripts/ops/hosted-browser-rejuvenation-reality-test.py`
from his ordinary SSH session on Fracta2. Brave 156.1.98.60 opened two fixture
tabs, closed normally via CDP, restored both tabs with
`--restore-last-session`, and closed normally again. The test used a
disposable headless profile, not a live workspace. The MCP Unix context had
previously failed to initialize the Chromium sandbox; no sandbox disabling
was used. The full hosted VNC wake path remains to be tested.

The existing workspace configuration CLI accepts
`--idle-mode human-only --idle-seconds 1800` and
`--idle-mode disabled`. Stage one human-only workspace at a time with a
clean initial shutdown, verify tab restoration and measure cgroup memory
before and after. No deployment, configuration change or live session stop
is claimed here.

Full desktop dormancy is a separate later increment: the router would need
to wake the VNC service before forwarding an authorized connection, and the
health timer would need to distinguish intentional dormancy from failure.

### Transient connection failures and coordinated package maintenance (2026-12-11)

See [#25](https://github.com/JeanHuguesRobert/operium/issues/25).
A healthy listener is not proof of interactive graphical availability.
A connection can survive in TCP ESTABLISHED state while its receiver no longer
drains data. The hosted router bounds each blocked relay I/O operation to
30 seconds; ordinary idle polling no longer closes a silent connection after
120 seconds. Buffered decrypted TLS data is considered before waiting for
socket readability. Relay termination logs only reason, duration and aggregate
byte counts; it does not log identity, addresses, credentials or payload.
This is a forward repair of the relay, not a guarantee of internet availability.
Test with `python3 -B scripts/test-hosted-router-relay.py` and the existing
registry and TLS integration fixtures. The live router needs a targeted owner
restart to load the new code; this disconnects existing web clients but does
not restart their workspace desktops or Brave processes. Coordinate that
brief interruption and verify public login and graphical interaction afterward.

The installed KasmVNC client defaults to reconnect disabled, 5000 ms delay,
and an idle disconnect setting of 20 minutes. Automatic Reconnect is exposed
in its settings. On a constrained connection prefer a smaller remote screen
and lower image/video quality before changing shared server defaults.

APT unattended upgrades on 2026-12-11 restarted the workspace units twice
following libxi6 and libcups2t64 updates. The narrow candidate
`templates/hosted-browser/needrestart-defer.conf` excludes only workspace
and native RFB projection units from immediate restart selection, without
suppressing detection or disabling upgrades. It is not installed merely by
publishing this source. Before owner activation, bind deferred restart
obligations to the existing ONA/FractaCalendar maintenance path, with an
explicit owner, report after the package batch, review within 24 hours and
a bounded resolution/escalation deadline. A root-authorized read-only
`needrestart -b -r l` scan reports pending processes/services; preserve that
evidence and recheck after maintenance. Do not rely on an indefinite
exception. Use existing graceful browser-close and recovery contracts,
check actual interactive and automation activity, then restart only the
necessary units in a coordinated window. Unknown activity or expired
deferral requires owner review, not an automatic disruptive restart.
The present increment prepares the selection policy; automated maintenance
admission and owner installation remain separate work.

### Per-workspace lifecycle policy (2026-12-11)

The existing supervisor is shared by all workspaces. Treat dormancy as an
explicit lifecycle policy of a workspace, not a property of a person's
identity or email address. A dedicated human-only workspace can opt in to
`human-only` with a 30-minute disconnected interval; mixed human/agent
workspaces and unknown workloads remain always-on. Absence of an automation
extension is necessary, not sufficient, for human-only classification:
unattended work must also be excluded by the workspace owner. Active VNC,
RFB and CDP connections defer sleep; loss of observation must not initiate it.
For future agent-aware dormancy, integrate pending/active work and wake
obligations through the existing COP/ONA lifecycle rather than infer
availability from network connections alone.

For an already provisioned workspace, the existing configuration command
accepts `--idle-only --idle-mode human-only --idle-seconds 1800`. It changes
only the two lifecycle assignments, preserving other configuration and
ownership/mode. It requires an existing readable regular file, rejects
ambiguous lifecycle/extension assignments, and does not change or grant
access. The existing access-policy gate remains mandatory for access changes.
Use the same command with `--idle-only --idle-mode disabled` to opt out.
The optional explicit `--restart` reloads the one workspace; coordinate
work in progress first. A dry-run does not modify the file. The owner must
verify normal close, dormancy, memory reclamation and a real reconnect before
claiming acceptance. Configuration is not itself a successful wake test.

The per-instance desired-state projection can subsequently carry this policy
in the existing private personal-twin service binding. No database migration
or automatic policy activation for existing instances is implied by this
increment.


### Durable dormancy and package maintenance (2026-12-15)

The package batch log confirms an automatic restart of all three browser
units after the libpango update, completed at 07:27:37 UTC. The simultaneous
unit start at 07:27:33 UTC did not represent human demand. The narrow
needrestart override was still absent on the node. Fred and Maguy later
returned to dormancy after pressure recovered.

Human-only supervision now records normal voluntary sleep in a private
profile-local .operium-dormant marker. A new supervisor restores dormancy
before launching a browser, with the same connection wake policy. The
marker is cleared before a wake launch, and is ignored outside the qualified
human-only policy. No changes to automation workspaces or current live
profiles are made by this source update. A persisted marker cannot be
retroactively inferred for a previously sleeping legacy supervisor.

For the needrestart override, keep package updates and stale-process
detection enabled. Principal installs the narrow existing override, runs
a root list-only scan immediately, reviews pending workspace restarts
within 24 hours, and resolves or escalates them explicitly; no automatic
mass restart. The current issue #25 tracks the initial owner review until
the standing ONA/FractaCalendar maintenance obligation is implemented.


### Demand-driven cold start (2026-12-24)

Fracta2 reboot revealed that dedicated human workspaces could launch Brave
without demand when there was no persisted voluntary-dormancy marker. For
an enabled human-only supervisor with no existing browser, wait for the
same connection wake condition even without a marker. A normal-exit marker
is still written only after verified voluntary closure; cold startup does
not fabricate one. Existing saved sessions retain restoration, new profiles
retain their start URL, and mixed/automation workspaces are unchanged.
The regression covers disconnected cold start, first connection, normal
closure, persisted dormancy across supervisor restart and session wake.
Deployment and real reconnect evidence remain separate from source tests.


### FBF — distinct web and native credentials (2027-01-02, #64)

KasmVNC's vendor vncserver wrapper manages its own legacy RFB
compatibility file `.vnc/passwd`; its web client supplies the matching
internal value automatically. The actual Xvnc command has a vendor
`-rfbauth` argument pointing to that file. Changing it for x11vnc caused
an authenticated HTTP/101 WebSocket session to fail at VncAuth(2).
Keep the web Basic-auth checks and their shared user-facing credential;
do not add a prompt for the internal compatibility exchange. Native
x11vnc uses only `.vnc/native-rfb.passwd`, required only when provisioning
native RFB. Reconcile the working deployed projection's port (5910+display),
loopback default and X capture options in source. No fallback to the
vendor compatibility file, and no new credential store. Restore the
vendor-managed file only after moving the existing private native
credential and verifying the native projection now uses its new path.
