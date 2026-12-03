---
title: Operium CLI
description: operium up — Fractanet observer for humans and agents; operium.up.v1 JSON schema.
layout: default
date: 2026-07-04T00:00:00.000Z
last_modified_at: 2026-07-04T00:00:00.000Z
license: Apache-2.0
canonical_url: https://github.com/JeanHuguesRobert/operium/blob/main/docs/operium-cli.md
document_role: operational
document_kind: method
visibility: public
lifecycle_state: active
classification_source: cogentia.js
classification_version: '1'
classification_rule: explicit-metadata
classification_confidence: medium
affiliation: Institut Mariani / C.O.R.S.I.C.A., 1 cours Paoli, F-20250 Corte, Corsica
language: en
update_policy: UP-DEFAULT-REVIEWED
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


# Operium CLI

The **Operium CLI** is the portable observer for the rising Fractanet infrastructure. It answers: *what is up, what is drifted, what should happen next*.

Companion surfaces:

| Surface | Role |
|---------|------|
| `operium up` | Observer on any trusted workstation |
| `operium environment inspect` | Read-only project dependency profile and locked preparation plan |
| `operium status` / `st` / `sitrep` | Situational report: read-only view of anchor, git, mesh, and FBF gate |
| `operium next?` / `plan` | Deliberation: prioritized list of next logical steps |
| `operium next` / `continue` | Execution: executes top recommended next step |
| `operium checkpoint` / `cp` | In-flight consolidation: seal anchor, leak scan, probe mesh & FBF gate |
| `operium pause` | Safe session suspension: pre-flight leak check, updates anchor, notifies mesh |
| `operium resume` | Re-entry reconnaissance: session anchor, operational delta, FBF gate |
| `operium backlog list` / `operium backlog gate` | Fix Bugs First register (`backlog/items.yaml`) |
| `operium calendar list` / `schedule` / `tick` / `ics` | FractaCalendar projection; `schedule` takes a `cop/node.wake.v1` packet ([protocol](calendar-cop-wake-protocol.md)) |
| `operium observe nodes` | Read-only SSH observations and divergence report from a declarative private manifest |
| `operium handoff wip` / `operium resume wip` | GitHub-backed WIP handoff between trusted nodes |
| `GET /ops/status` | Runtime aggregator on fracta (same schema subset) |
| `/ops/dashboard` | Human web UI |

---

## Command: `operium observe nodes`

```bash
operium observe nodes (--manifest PATH | --registry PATH) [--node RESOURCE_ID] [--timeout MS]
```

The command emits JSON Lines: one `operium.fractanet.observation.v1` record per
declared node, followed by an `operium.fractanet.divergence-report.v1` summary.
It requires an explicit manifest or registry path so that Operium's private registry remains
the configuration authority; the public repository supplies the contract, not a
second fleet catalogue.

The collector builds its remote script from a fixed, read-only command family:
`hostname`, `systemctl is-active`, `git rev-parse`, and `git status --porcelain`.
It never accepts arbitrary remote commands, and it records no secrets. Any
unreachable node, service mismatch, revision mismatch, or unexpected dirty
worktree is emitted as `continuation_required`; this command performs no
reconciliation action.

`--registry` projects only stable node identity, SSH target/port, and services
explicitly declared in the private catalogue. It does not infer service names,
copy secret references, or turn a corpus path into a repository invariant.
The identity model is deliberately three-part: `node_id` is the canonical
resource identity, `ssh_target` is a transport handle, and `os_hostname` is a
read-only operating-system observation. A registry compares the latter only
when it explicitly declares `observation.expected_os_hostname`; platform
defaults such as Termux `localhost` are not node-identity collisions.
An unreachable node declared `intermittent` is reported as contextual
uncertainty, not as a service-failure divergence. Probes are bounded at three
concurrent SSH sessions by default (`--concurrency` may set 1 through 16).
With `--continuations-dir PATH`, each divergence becomes an idempotent private
`cogentia.continuation.v2` record. This persistence is opt-in; creation is not
resolution and never authorizes a reconciliation action.

Minimal manifest shape:

```yaml
schema: operium.fractanet.observation-manifest.v1
nodes:
  - node_id: resource://example-node
    ssh_target: example-node
    services:
      - name: example.service
        expected_state: active
    repositories:
      - id: example
        path: /srv/cogentia/repos/example
        revision: 0123456789abcdef
        allow_dirty: false
```

---

## Install

```bash
cd operium
npm ci
npm link   # optional: global operium command
```

Or run directly:

```bash
node operium/bin/operium.js up --json
```

---

## Command: `operium environment inspect`

```bash
operium environment inspect --repo PATH --profile production|development|test [--human] [--allow-project-scripts]
```

See [Project environment profiles](project-environment-profiles.md). Exit 0 means
that the declared direct dependency checks passed; 1 means missing/mismatched
packages or a missing test script; 2 means invalid or unsupported input. No
installation or test is executed by this command.

---

## Command: `operium up`

```bash
operium up [--json|--human] [--probe|--no-probe] [--registry PATH] [--aggregator URL] [--section NAME] [--timeout MS] [--quiet]
```

### Examples

```bash
# Agent default — full operium.up.v1 JSON on stdout
operium up --json

# Human summary
operium up --human

# Catalogue only (no network probes)
operium up --no-probe --json

# Single layer
operium up --json --section blackboard

# Override aggregator
operium up --aggregator https://cogentia.fractavolta.com --json
```

### Exit codes

| Code | Meaning |
|------|---------|
| `0` | Critical path OK, health score > 2 |
| `1` | Degraded but usable |
| `2` | Broken critical path |
| `3` | Incomplete (probes skipped or unknown section) |

On Windows + Node 24, the CLI **must not** call `process.exit()` after live
probes (`fetch`, Tailscale `execFile`). That short-circuit races libuv and
aborts with `UV_HANDLE_CLOSING` in `src/win/async.c` ([nodejs/node#56645](https://github.com/nodejs/node/issues/56645)).
Commands set `process.exitCode` via `lib/cli-exit.js` (`finishCli`) and let
handles drain. Same workaround as `operium node diagnose`.

### Environment

| Variable | Default |
|----------|---------|
| `OPERIUM_REGISTRY` | `~/.cogentia/registry/resources.yaml` (canonical copy: `registre-mariani/operium/registry/resources.yaml` in private git) |
| `OPERIUM_AGGREGATOR_URL` | `https://cogentia.fractavolta.com` |

---

## Re-entry Reconnaissance: `operium resume`

```bash
operium resume            # Human summary on TTY, JSON on pipe
operium resume --human    # Force human format
operium resume --json     # Force JSON (operium.resume_recon.v1)
```

Provides a unified, automated re-entry context for returning operators and coding agents:

1. **Session Anchor:** Reads the last declared intention in `JeanHuguesRobert/RESUME-SESSION.md` (`packet_id`, `topic_id`, active issue handle).
2. **Operational Delta:** Probes live Fractanet mesh (`fracta`, `fracta2`, `poco-jhr`, `rpi3-view`), Guide aggregator, and runtime services.
3. **Fix Bugs First Gate:** Evaluates whether open critical/high bugs in the active subsystem block feature progress (`evaluateGate`).
4. **Git Workspace Divergence:** Inspects branch status and dirty worktrees across primary repositories (`operium`, `cogentia`, `JeanHuguesRobert`).
5. **Actionable Direction:** Outputs the immediate next step or highlights blocking issues.

---

## Safe Session Suspension: `operium pause`

```bash
operium pause                  # Suspend session, update anchor, notify remotes
operium pause --dry-run        # Preview suspension without modifying files
operium pause --human          # Force human format
operium pause --json           # Machine-readable JSON (operium.pause_state.v1)
```

Provides a symmetrical counterpart to `operium resume`:

1. **Pre-flight Safety Check:** Scans workspaces and aborts immediately if secret-like files (`.env`, private keys) are found.
2. **Catalogues Workspaces:** Inspects dirty worktrees and commit SHAs across primary repositories (`operium`, `cogentia`, `JeanHuguesRobert`).
3. **Sovereign Anchor Update:** Generates a new continuation packet (`cop.continuation_packet/v1`) and updates `JeanHuguesRobert/RESUME-SESSION.md` on `main`.
4. **Mesh Alignment:** Dispatches background `git fetch` to reachable Fractanet nodes (`fracta`, `rpi3-view`) to prevent branch drift.
5. **Confirmation:** Emits a clean suspension confirmation with the exact `resume` command.

---

## In-Flight Consolidation: `operium checkpoint` (alias `cp`)

```bash
operium checkpoint             # Immediate pause + resume consolidation
operium cp                     # Shorthand alias
operium checkpoint --dry-run   # Preview consolidation without writing anchor
operium checkpoint --human     # Force human format
operium checkpoint --json      # Machine-readable JSON (operium.checkpoint_state.v1)
```

Provides in-flight consolidation without interrupting active work:

1. **Pre-flight Safety Scan:** Ensures no naked credentials (`.env`, private keys) exist.
2. **Seals Sovereign Anchor:** Writes and pushes a `cop-pkt-...-checkpoint` continuation packet in `JeanHuguesRobert/RESUME-SESSION.md`.
3. **Dispatches Mesh Notification:** Triggers background `git fetch` to reachable remote nodes (`fracta`, `rpi3-view`).
4. **Probes Real-time Health & Gate:** Checks Tailscale mesh health and evaluates the *FixBugsFirst* gate on the active subsystem.
5. **Fresh Cognitive Horizon:** Emits a concise confirmation that state is safe and ready to proceed.

---

## Situational Report: `operium status` (aliases `st`, `sitrep`)

```bash
operium status                 # Machine-readable JSON (or human if TTY)
operium status --human         # Force human format
operium st                     # Short alias
operium sitrep                 # Operational situation report alias
```

Pure read-only inspection answering *"Where are we right now?"*:
1. **Intention:** Reads session anchor from `JeanHuguesRobert/RESUME-SESSION.md` (active issue, packet ID, status).
2. **Material:** Inspects Git workspaces (`operium`, `cogentia`, `JeanHuguesRobert`) for dirty files, branches, and commits ahead/behind.
3. **Environment:** Checks Tailscale peers and live health score of the Fractanet cluster.
4. **Compass:** Checks the *FixBugsFirst* gate on the active subsystem.

---

## Deliberation: `operium next?` (alias `plan`)

```bash
operium "next?"                # Output prioritized list of next logical actions
operium "next?" --human        # Force human format
operium plan                   # Alias without special characters
```

Derives a ranked, justified list of logical next steps:
1. **P0 (FixBugsFirst):** If blocking bugs exist in the active subsystem, resolution is strictly recommended before features.
2. **P1 (Replication / Test):** Sync unpushed commits or run verification tests on modified components.
3. **P2 (Consolidation / Features):** Consolidate progress with `checkpoint` or continue active issue checklist items.

---

## Action Execution: `operium next` (alias `continue`)

```bash
operium next                   # Execute top-priority recommended action
operium continue               # Natural language alias
operium next --dry-run         # Preview what would be executed
```

Automatically executes the #1 recommended step determined by `next?` (running test suites, executing checkpoints, pushing commits, or surfacing agent prompts).

---

## Schema: `operium.up.v1`

Top-level fields:

| Field | Role |
|-------|------|
| `schema` | Always `operium.up.v1` |
| `role` | `observer` (CLI) or `runtime-aggregator` (fracta `/ops/status`) |
| `summary` | `health_score` (0–5), `status`, `critical_path_ok`, `headline` |
| `layers.catalogue` | Private registry nodes + planned nodes |
| `layers.mesh` | Tailscale peers (local probe) |
| `layers.services` | Remote fracta services + local inox-serve |
| `layers.blackboard` | Packet attractor snapshot |
| `layers.retrieval` | Effective retrieval backend, inox URL, `phase2_wired` |
| `layers.public_face` | Aggregator reachability |
| `drift[]` | Catalogue vs live, intended vs current |
| `open_decisions[]` | Documented unresolved choices |
| `next_actions[]` | Actionable follow-ups |

**No secret values** appear in output — only refs and file-exists checks.

---

## Command: `operium calendar`

FractaCalendar is a **projection** of temporal obligations. It does not authorize
or execute work. See [`fracta-calendar.md`](fracta-calendar.md) and the COP
wake protocol [`calendar-cop-wake-protocol.md`](calendar-cop-wake-protocol.md).

```bash
operium calendar list [--json|--human] [--service NAME] [--project NAME]
operium calendar schedule --file examples/cop-node-wake.dns-observation.json
operium calendar watch dns --domain <name> --expected-ns <a,b> [--first-delay MS] [--interval MS]
operium calendar tick [--json]
operium calendar ics
operium node calendar [--json|--human]   # GET /node/calendar on a running ONA
```

`schedule` accepts a `cop/node.wake.v1` Event that carries a Cognitive Packet
(by copy or `packet_ref`). `watch dns` is sugar for one observation payload.
Continuation judgment is `cop/node.resolve.v1` on `POST /node/cop`, not a
calendar CLI verb. None of these apply registrar or Cloudflare writes.

By default these commands talk to the local ONA over HTTP (`ONA_URL`, same as
`operium node`). `--local` uses the node SQLite in-process. Both call
`lib/calendar-capabilities.js`.

---

## Data flow

```text
OPERIUM_REGISTRY → resources.yaml (private catalogue; versioned in registre-mariani)
        +
tailscale status --json (local)
        +
GET {aggregator}/ops/status
        +
local inox-serve /health (if capable host)
        =
operium up --json
```

`/ops/status` on fracta emits the same `layers.*` shape for services, blackboard, retrieval, and public_face. The CLI adds catalogue, mesh, drift, and next_actions.

---

## Tests

```bash
cd operium
npm run test:up
npm run test:wip
```

---

## WIP handoff/resume

For resumable interrupted work, see [Operium WIP handoff](operium-wip.md).

```bash
operium wip status --topic fractanet-android-node
operium handoff wip --topic fractanet-android-node
operium resume wip --topic fractanet-android-node
```

These commands use WIP commits on `wip/<topic>` branches instead of `git stash`, because WIP branches
can be fetched from another trusted node.

---

## Changelog

| Date | Change |
|------|--------|
| 2026-07-05 | Added `operium handoff wip`, `operium resume wip`, and `operium wip status` |
| 2026-07-04 | Phase 1: `operium up`, operium.up.v1, fracta `/ops/status` alignment |
