---
title: Operium
author: unknown
date: '2026-07-12'
document_role: source
document_kind: documentation
visibility: public
lifecycle_state: working
update_policy: UP-DEFAULT-REVIEWED
provenance:
  origin_type: repository
  origin_repository: JeanHuguesRobert/operium
  origin_ref: c24026c
  origin_date: '2026-07-12'
  derived_from: []
review:
  status: unreviewed
  reviewed_by: []
classification_source: cogentia.js
classification_version: '1'
classification_rule: explicit-metadata
classification_confidence: strong
license: CC BY-SA 4.0
affiliation: Institut Mariani / C.O.R.S.I.C.A., 1 cours Paoli, F-20250 Corte, Corsica
language: en
status: working-paper
---


# Operium

**Operium** is a versioned operational environment registry.

It documents:

1. the current operational state;
2. intended evolutions;
3. operational health;
4. risks, dependencies and incidents;
5. architectural and operational decisions.

Operium is designed for individuals, small organizations, open-source projects and autonomous operational environments.

## Core idea

An undocumented operational environment is progressively captured by habit, urgency and oblivion.

Operium makes operational reality visible, versioned, discussable and auditable.

## Structure

```text
schema/       Generic YAML schemas
templates/    Reusable templates
examples/     Example operational registries
docs/         Method, doctrine and security notes
decisions/    Architecture Decision Records
```

## Start here

- [`research/index.md`](research/index.md) is the curated public map of doctrine, architecture, operations and current working notes.
- [`research/corpus-status.md`](research/corpus-status.md) is the generated structural status of the Operium corpus.
- [`doctrine.md`](doctrine.md) defines the core principles.
- [`docs/public-private-split.md`](docs/public-private-split.md) explains how to separate public views from private operational data.
- [`docs/operational-health.md`](docs/operational-health.md) defines the first health model.
- [`docs/cogentia-semantic-stack.md`](docs/cogentia-semantic-stack.md) defines the local and Fracta profile for Cogentia semantic retrieval.
- [`docs/fracta-trust-perimeter.md`](docs/fracta-trust-perimeter.md) defines fracta SSH access, the trust boundary, `guide.env` secrets (never GitHub), and Inox retrieval routing.
- [`research/fractanet-resumption-2026-07.md`](research/fractanet-resumption-2026-07.md) is the cross-repo pause/resume handoff for Fractanet, Packet Attractor, and Phase 4 retrieval.
- [`docs/fractanet-mesh.md`](docs/fractanet-mesh.md) records the live Tailscale + SSH mesh, Phase 1 blackboard, and inox-serve wiring (July 2026).
- [FractaNet DNS operations](docs/dns-provider-portability.md#fractanet-dns-operations) connects mesh naming, public DNS authority, public service routing, and live verification.
- [Corpus File Browser deployment](docs/corpus-file-browser-deployment.md) — public HTTP, FractaNode profile, admission refresh, maintenance and monitoring.
- [`docs/operium-cli.md`](docs/operium-cli.md) — `operium up` CLI and `operium.up.v1` JSON schema.
- [`docs/fracta-calendar.md`](docs/fracta-calendar.md) — FractaCalendar projection of temporal obligations (issue #29).
- [`docs/operium-wip.md`](docs/operium-wip.md) — GitHub-backed WIP handoff/resume for PC, Termux and `fracta`.
- [`docs/fix-bugs-first.md`](docs/fix-bugs-first.md) — Fix Bugs First; Bug/Feature register (`backlog/`, `operium backlog`).
- [`docs/operium-node-agent.md`](docs/operium-node-agent.md) describes the Operium Node Agent and its bounded execution model.
- [`docs/operium-node-agent-install.md`](docs/operium-node-agent-install.md) covers fleet installation and operation.
- [`docs/operium-console.md`](docs/operium-console.md) introduces the operator console.
- [`docs/fractanet-control-center.md`](docs/fractanet-control-center.md) describes the FractaNet control-center surface.
- [`docs/hosted-browser-kasmvnc-cdp.md`](docs/hosted-browser-kasmvnc-cdp.md) defines the Hosted Browser POC architecture (KasmVNC 1.5.0 + Chrome CDP dual-surface).
- [`docs/fracta2-node-bootstrap.md`](docs/fracta2-node-bootstrap.md) is the bootstrap runbook for `fracta2` and the Hosted Browser stack.
- [`docs/cogentia-agent-indexing-roadmap.md`](docs/cogentia-agent-indexing-roadmap.md) defines the agile roadmap for stable indexes, branch overlays and agent-facing retrieval.
- [`docs/operia.md`](docs/operia.md) defines the future AI-assisted layer.
- [`decisions/ADR-0001-operium-scope.md`](decisions/ADR-0001-operium-scope.md) records the initial scope decision.

## Run the CLI locally

After a fresh checkout, install the locked root dependencies once before
running the CLI directly with Node:

```bash
npm ci
node bin/operium.js backlog gate --subsystem ona
```

The dependency directory is intentionally ignored by Git. If a direct Node
command reports `ERR_MODULE_NOT_FOUND` for a package such as `yaml`, rerun
`npm ci` from the repository root; do not install the dependency globally.

## Operia

**Operia** is the future AI-assisted layer of Operium.

Operium is the registry.  
Operia helps read, maintain, diagnose and evolve the registry.

Operia is not a separate project yet.



## Operium Node Agent Daemon (ONA) & Autonomous Control Plane

- **Operium Node Agent (`operium-node-agent.service`)**: Active on `resource://fracta2`, the sole remaining OCI node. Original `resource://fracta` was destroyed (Principal report, 2026-11-27; see [#77](https://github.com/JeanHuguesRobert/operium/issues/77)). **Fracta2 is the provisional principal operational node of Fractanet** (Principal clarification, 2026-12-10). Do not treat the destroyed Fracta as a temporarily unavailable node or confuse historical service names with physical hosts.
- **SOMA Endpoints**: Managed node descriptors (`/.well-known/soma`, `/soma/object`, `/soma/vocabulary`, `/soma/actions`).
- **Autonomous Execution**: Background job scheduling (`heartbeat:operium-node`), Blackboard peer discovery, and remote site worker dispatch.

## Status

Active working implementation. The registry and CLI are operational; node-agent, console and
FractaNet control-plane work remains under active development. Consult the
[research index](research/index.md) for the curated reading path and
[corpus status](research/corpus-status.md) for generated coverage information.

## License

Apache-2.0
