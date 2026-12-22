---
title: Corpus replication topology
author: Jean Hugues Noël Robert
date: '2026-07-17'
last_modified_at: '2026-12-22'
document_role: source
document_kind: operational-design
visibility: public
lifecycle_state: active
update_policy: UP-INFRASTRUCTURE-HEALTH
provenance:
  origin_type: repository
  origin_repository: JeanHuguesRobert/operium
  origin_date: '2026-07-17'
  derived_from: []
  origin_ref: unknown
review:
  status: reviewed
  reviewed_by:
    - Jean Hugues Robert
classification_source: cogentia.js
classification_version: '1'
classification_rule: explicit-metadata
classification_confidence: high
license: CC BY-SA 4.0
affiliation: Institut Mariani / C.O.R.S.I.C.A., 1 cours Paoli, F-20250 Corte, Corsica
language: en
status: working-paper
---


# Corpus replication topology

**Current operational role (Principal clarification, 2026-12-10): Fracta2 is the provisional principal node of Fractanet.** The original Fracta was destroyed, not merely disconnected. The workstation remains a write and reconstruction environment; its historical designation as primary does not override the current operational role. This role assignment does not change repository ownership, mandates, or replication authority. Across Fractanet, the multi-repository workspace is replicated across cloud, edge, and mobile nodes.

## Node topology and workspace locations

| Node | Type | Path / Layout | Role & Services |
|---|---|---|---|
| **`i7-thinkpad-jhr`** | Workstation (Win 11) | `C:\tweesic\` | Primary write authority, local dev, full repo checkouts |
| **`fracta2`** | Cloud VPS (OCI ARM A1 Flex, 2 OCPU, 12 GB RAM) | `/srv/cogentia/repos/` | Provisional principal operational node; sole cloud replica, Guide, MCP, KasmVNC hosted browser, ONA node |
| **`poco-jhr`** | Mobile (Termux Android) | `~/srv/cogentia/repos/` | Personal digital twin execution node (Agent John), historical bootstrap via `fractanet-sync-repos-from-fracta.sh`; daily Git replication via ONA |
| **`rpi3-view`** | Edge (RPi 3 Model B) | `/srv/cogentia/repos/` | Edge observation & portal node (18 GB free storage), ONA node, synced via `~/sync-repos.sh` |

The original `fracta` node was destroyed, as reported by the Principal on 2026-11-27 ([Operium #77](https://github.com/JeanHuguesRobert/operium/issues/77)). Existing historical references and logical service names are not physical nodes.

## Workspace root guidance (`AGENTS.md`)

To avoid configuration drift, unversioned local mandate capture, and ensure identical
operational orientation across all coding agents regardless of the host node:

1. **Root Pointer:** Every node hosts an ultra-minimal `AGENTS.md` at its workspace root (`C:\tweesic\AGENTS.md` or `/srv/cogentia/repos/AGENTS.md`).
2. **Canonical Redirection:** This pointer does not store local doctrine; it immediately redirects agents to the Git-versioned workspace guidance:
   - Local: `cogentia/instructions/AGENTS.workspace.md`
   - Canonical GitHub URL: `https://github.com/JeanHuguesRobert/cogentia/blob/main/instructions/AGENTS.workspace.md`
   - Corpus Shared Mandate: `cogentia/instructions/AGENTS.shared.md`

## Replicated products

- Git repositories (23 sovereign repositories composing the Cogentia corpus);
- Markdown/document index and FTS cache;
- Embedding rows and semantic acceleration caches;
- Corpus graph SQLite cache;
- GitHub issue index;
- Guide↔graph coherence snapshots and verification manifests.

## Replication invariants

Every transfer carries a manifest containing source commits, content hashes,
snapshot ID, graph/index hashes, generation time, and schema versions. A target
accepts a batch only after hash verification and atomic replacement. Repeating a
batch is a no-op; interrupted batches resume from the manifest.

Replication is directional by default (`local -> fracta2 -> workers/edge`). Fracta2 never becomes
the canonical source and never writes back into the Corpus without an explicit
mandate and a separate promotion workflow.

When replicating across working checkouts (such as `fracta2`), synchronization tools MUST
respect the Measured Risk invariant and avoid destructive flags (`--delete`) on active repos
with local uncommitted WIP (`--ignore-existing` preserves local work).

## Incremental Cognitive Backup — daily Git replication

Git fetch is a distinct, incremental replication protocol; it does not require the snapshot manifest described above. The existing Cogentia `git-sync-clean-repos.js` runner fetches the advertised branches and tags of existing authorized repositories independently of worktree status. `--fetch-only --apply --receipt PATH` avoids checkout or merge. Deleted tracking references are retained, and an observed upstream non-fast-forward preserves the previous tracking tips by object identity before updating them. This is not a complete historical archive or a GitHub service backup.

The private node catalogue declares `cognitive_backup` with `enabled`, `scheduler`, `repo_root`, `receipt_path`, and `interval_ms` (default 86,400,000). For `scheduler: ona`, the local matching node enrolls `backup:cognitive-git` in its existing ONA scheduler. The adapter executes the canonical workspace runner asynchronously and verifies a fresh receipt, reporting aggregate counts without exporting private repository names. Critical filesystem pressure prevents a new pass. The owner's native scheduled task remains the execution adapter when the ONA service identity is not the Git owner (`scheduler: owner-task`); do not duplicate credentials or run two independent daily backup tasks for the same scope merely to enforce scheduler symmetry.

Fracta2 and the mobile Termux node use the ONA job. The Windows workstation retains its existing owner-account daily task with missed-run catch-up. The local receipt distinguishes fetched repositories from worktree convergence, failure, and absent origin. The next recovery test is to restore a complete selected working environment without GitHub; retained refs, LFS objects, Issues, and external metadata have distinct coverage and retention obligations. See [Operium #21](https://github.com/JeanHuguesRobert/operium/issues/21).

### Non-Git source artifacts

The GitHub issue observation adapter (`scripts/ops/github-issue-backup.py`) retains provider representations and content-addressed manifests, not a second packet identity or event ledger. Its physical reads and writes use [COP ArtifactStore](https://github.com/JeanHuguesRobert/inseme/blob/main/packages/cop-core/src/cop-event-artifacts.js) through the local batch CLI. Existing flat gzip JSON objects and uncompressed JSON manifests are mounted in place: SHA-256 refers to the exact logical bytes before compression. No migration or duplicate storage is required. The canonical workspace Inseme checkout supplies the CLI; an independently selected local binding may be specified via `COP_ARTIFACT_STORE_CLI`. The Python adapter remains responsible for GitHub pagination, observation completeness and manifest semantics. The COP store owns atomic publication and digest verification. `--verify` needs no GitHub connection. See Operium #21 for actual replication and recovery evidence. The `cognitive_backup.artifacts` policy explicitly designates one ONA capture producer and its authorized SSH peer placements. Capture and forwarding are independent jobs (`backup:cognitive-artifacts-capture`, daily; `backup:cognitive-artifacts-forward`, hourly by default). `artifact-replica.mjs` compares verified inventories, transmits only missing content in bounded batches through existing authenticated SSH/SCP, validates the transfer and imports through COP before acknowledging. The next attempt discovers missing content from the receiver's actual verified inventory, without a second queue or cursor; a lost acknowledgement or disconnected peer does not remove source data or block other peers. A partial failed transfer may leave its private staging file for the next retry. No pruning, no replacement of historical objects, no new daemon. Both source and peers require the compatible local COP and Operium workspace code. Capture authority can be reassigned explicitly; recovery and reading do not depend on the producer. The producer's catalogue entry is not authority for arbitrary new destinations. Existing Git fetch remains independent.

## Health and visibility

Operium verifies freshness, schema compatibility, completeness, and public/private
boundaries. A stale or partial replica remains available only with an explicit
status; it must not present itself as current. Private embeddings, credentials,
and administrative graph data are excluded from the public facade.

## Recovery

All caches can be deleted and rebuilt from Git, registry configuration, source
frontmatter, continuation records, and authorized embedding providers. Node
replication is an availability and autonomy optimization, not a backup authority.
