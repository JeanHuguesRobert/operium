---
title: "Pinned runtime preflight and durable restart receipts"
author: unknown
status: working-paper — active operational documentation
canonical_url: https://github.com/JeanHuguesRobert/operium/blob/main/docs/release-runtime-and-restart-receipts.md
provenance:
  origin_type: repository
  origin_repository: JeanHuguesRobert/operium
  origin_ref: 1e4bda1b8f4cec4a50db9e621825a257fa404650
  origin_date: "2026-11-23"
  derived_from: []
review:
  status: unreviewed
  reviewed_by: []
document_role: operational
document_kind: documentation
visibility: public
lifecycle_state: active
language: en
date: "2026-11-23"
last_modified_at: "2026-12-31"
license: CC BY-SA 4.0
affiliation: Institut Mariani / C.O.R.S.I.C.A., 1 cours Paoli, F-20250 Corte, Corsica
update_policy: UP-DEFAULT-REVIEWED
---

# Pinned runtime preflight and durable restart receipts

Owning cognitive packet: [Operium #81](https://github.com/JeanHuguesRobert/operium/issues/81). Root causes were observed when deploying Cogentia CPKT-2026-011 on Fracta2.

## Synthesis — 31 December 2026: from garbage collection to Living Code

This is the end-of-year consolidation of the December Fracta2 lifecycle
work. The dated sections below preserve the successive implementations;
they are not all current operating recipes. The governing packets are
[storage stewardship #82](https://github.com/JeanHuguesRobert/operium/issues/82)
and [Super Agile convergence #87](https://github.com/JeanHuguesRobert/operium/issues/87).

**Purpose.** Reduce the Principal's avoidable interventions and the cost of
retaining reproducible technical incarnations. Preserve unique work, data,
evidence and live dependencies; use Git history rather than keeping old
release copies for ritual rollback. Bring an intended source change to an
observed operational result, repair forward, and keep the evidence needed
to understand interrupted acts.

### What was obtained

- **Convergence:** the existing ONA scheduler compares desired source with
  the actual consumer, qualifies relevant installed dependencies, uses the
  existing authorized restart route when needed, and observes the result.
  A commit, a healthy endpoint and convergence are distinct observations.
  Durable wake events and polling allow subsequent observations to satisfy
  outstanding work without a new scheduler or one deployment per commit.
- **Lifecycle:** published source equivalence, incoming references, actual
  runtime roots and unique evidence determine eligibility, not age alone.
  The npm resource shared independently of a release and later qualified
  pnpm payloads reduce redundant dependency storage. Hard links mean that
  apparent tree sizes are not estimates of actual reclaimed space.
- **Interruptible maintenance:** a bounded qualification precedes the
  protected plan acknowledgement. A qualified release is atomically
  detached before recursive destruction, with durable intent and result.
  A subsequent authorized request can reconcile a surviving collection
  lock from the protected receipt and exact observed state, then resume a
  detached inode through normal collection. It does not replay an old
  deletion plan or restart a healthy service merely to clear the lock.
- **Prevention:** Living Code now runs MCP, Consent and ONA from their
  canonical checkouts. This replaces routine source-release creation for
  these consumers, while retaining targeted restart qualification and
  observable startup source/dependency/configuration. Static assets and
  other materialized consumers still need their own lifecycle; their
  copies are not automatically obsolete merely because source is current.

### Concrete examples and evidence

1. On 12 December a collection ended with an uncertain outcome after
   about 127.5 seconds, consistent with the 125-second protected deadline
   (the old receipt did not record the exact termination cause). It left
   deployment exclusion active. The owner reconciled the exact incident
   at 20:44 UTC; the original receipt was preserved. The bounded scan,
   explicit effect boundary and later atomic retirement address this
   failure, rather than blindly removing the lock. See the [incident and
   subsequent owner recovery](https://github.com/JeanHuguesRobert/operium/issues/82#issuecomment-7659500052)
   and [verified resumption](https://github.com/JeanHuguesRobert/operium/issues/82#issuecomment-7659613079).
2. On 16 December, the old ONA release 3b7f99a was actually removed through
   the new atomic path, freeing 4,952,064 bytes in its measured batch.
   The journal records plan, remove_intent, retired, removed and verified;
   the protected result was deletion_verified. A separate disposable
   fixture killed a worker with SIGKILL during destruction and resumed
   the detached inode. See [production evidence and fixture
   distinction](https://github.com/JeanHuguesRobert/operium/issues/82#issuecomment-7788018313).
3. On 20 December, the owner installed the recovery module while preserving
   the existing dispatcher (including the Living Book route) and all three
   service policies. Real MCP and ONA phase-v2 scans succeeded, each
   reporting the exact protocol and previous PID, zero removals and a
   completed scan. No production crash was injected and no Living Book
   publication was triggered as a test. See [activation evidence](https://github.com/JeanHuguesRobert/operium/issues/82#issuecomment-7881079732).
4. As a normal use case, changing a module of Cogentia on main no longer
   requires copying the entire application into a new release on Fracta2.
   ONA observes the relevant source and installed resources, qualifies
   them, and invokes a targeted restart if needed. A new test-only
   manifest entry need not force a dependency installation when the
   existing runtime is positively qualified. A failed preflight or
   blocked synchronization remains an explicit repair obligation, not
   a claim that the commit is already running.
5. For a future interrupted removal, the difference between an intact
   original directory, a detached inode and an absent directory is
   observable. Reconciliation can release the protected exclusion once
   the existing authority and actual state are established; unfinished
   destruction is qualified on the next request. This is the intended
   automatic recovery behavior, tested with fixtures and an independent
   read-only observation of a real removed directory; the full recovery
   after a production broker crash has not been deliberately exercised.

### Observed position, 31 December 2026, approximately 21:08 UTC

Summing terminal verified collection journals, not directory apparent
sizes or estimated savings:

| Target | Verified batch journals | Releases removed | Sum of measured free-byte deltas | SHA-named directories remaining |
| --- | ---: | ---: | ---: | ---: |
| MCP | 144 | 310 | 11,739,262,976 | 22 |
| ONA | 16 | 38 | 192,548,864 | 1 |
| Total | 160 | 348 | 11,931,811,840 | 23 |

No pending detached directory or nonterminal journal was found in the
inspected collection namespaces. The sum is approximately 11.11 GiB
recovered by these batches over time, not the current free space or a
controlled attribution of every concurrent filesystem allocation. Disk
free space was 5.8 GiB (87% occupied), compared with 4.8 GiB (90%) at
the 20 December checkpoint. Other workloads continue to consume storage.
Do not infer that the 23 residual directories are all removable.

Effective systemd roots were the canonical Cogentia checkout for MCP
and Consent and the canonical Operium checkout for ONA. All four
loopback health probes were positive, and ONA reported
configuration_at_startup.jobs_enabled=true. The installed protected
service-deploy module matched the current canonical source digest
80cf7476abdde0851e7dcc3e0c2abab30a7bd023a2a8b1420b6c709264657acd.
This is a material architectural improvement over the 20 December
pinned-release state, not proof that every latest commit is loaded.
The latest inspected MCP convergence completion at 21:07 UTC reported
source_sync_blocked on Cogentia; preceding observations reported failed
release preflight. Concurrent source changes and the actual failure
must be reconciled in #87; their cause was not investigated in this
documentation pass. Last historical collection observations are dated
22 December, not live scans for 31 December.

### Remaining work and reusable principle

The observed defect of irreversible global exclusion after a bounded
collection interruption has a deployed recovery route, with the
qualification frontier stated above. The narrow crash window before the
first durable receipt, legacy ambiguous locks and general deployment or
restart interruption remain separate reconciliation cases; do not
assume those are solved by retirement. Continue #82 for the residual
historical dependencies, unique WIP and storage pressure, and #87/#93
for convergence and lifecycle of remaining frontend materializations.
Prefer removing causes of unnecessary copies over elaborating a collector
for copies that no longer need to exist.

The transferable pattern is **intent → qualified action → observed effect
→ durable receipt → reconciliation**. It supports the Principal's Super
Agile and Autonomy of Capacity goals: routine work proceeds within the
existing mandate, while uncertainty becomes explicit repair work rather
than an unexplained demand for human intervention. Retain the useful
proof and unique information, not every reproducible incarnation.

Editorial credit: this dated consolidation was drafted by ChatGPT under
Jean Hugues Noël Robert's direction, from the jointly conducted work,
repository history and actual Fracta2 observations. The underlying
operational receipts and tests remain the evidence, not this synthesis.

## 1. Test the actual dependency boundary

A source-only archive can pass JavaScript syntax checks while lacking dependencies resolved by its imported modules. Before any service restart, exercise the **safe, import-only module** from its *real pinned directory*, and check that the installed lockfile matches the declared runtime versions.

    node scripts/ops/release-preflight.js \
      --lock /srv/cogentia/releases/mcp-cogentia/<SHA>/inseme/.runtime-deps/package-lock.json \
      --dependency '@supabase/supabase-js@2.117.1' \
      --dependency 'dotenv@18.0.3' \
      --import /srv/cogentia/releases/mcp-cogentia/<SHA>/cogentia/scripts/ops/jhn-consent-local-server.js

Exit code 0 and RELEASE_DEPENDENCIES_VERIFIED mean the named import works in the release. This does not replace a separate isolated HTTP smoke for an executable service, and does not itself deploy a service. **Do not import a module that starts a production listener as an import-only check**; launch that module with a test port instead.

## 2. Never make a service restart depend on returning through that same service

The RPC origin may disappear after it successfully initiates its own replacement. Preserve a named job outside the service being restarted. An authorized operator can schedule the worker as an independent transient systemd unit (adapt the explicit target and ticket):

    sudo systemd-run --unit=operium-restart-<TICKET> --on-active=2s --collect \
      /usr/local/bin/node /srv/cogentia/repos/operium/scripts/ops/managed-service-restart.js \
      --apply --ticket <TICKET> \
      --service mcp-cogentia.service \
      --expected-cwd /srv/cogentia/releases/mcp-cogentia/<SHA>/cogentia \
      --health http://127.0.0.1:8791/health \
      --receipt-dir /var/lib/operium/restart-receipts

This is an example for an independently authorized restart, not a request to restart the service now. The worker requires an exact service unit, an exact expected working directory and a loopback health endpoint. A unique ticket is created with exclusive wx semantics **before any restart**. It stores prepared → executing → verified or attention_required, pre/post PID, revision directory and a health observation. Replaying the same ticket fails without triggering a second restart. After a lost RPC, read the durable receipt by ticket; **do not retry just because the RPC was interrupted**. If the receipt still reads executing, investigate actual systemd state and reconcile with a separately witnessed outcome. A receipt is evidence, not an automatic COP budget settlement.

### Stability boundary

An independently supervised worker survives the originating MCP connection, but still has the normal systemd execution requirements. It does not itself create root or COP authority. Apply only after the release import preflight and with an existing authorized effect route. Exercise the worker with a fake adapter (node --test scripts/test-ops-release-restart.js) before a live rollout. No live production service was restarted by this corrective packet.

## 3. Audit old COP reservations without inventing their outcomes

Run read-only:

    node scripts/ops/cop-pending-audit.js --age-hours 24

The auditor loads the existing Inseme COP event store, uses the original reservation/settlement/release events and reports outstanding reservations. Age triggers **investigation**, not automatic release. It refuses --apply. Relate each idempotency key to its command/result witness before settlement; use existing Cogentia reconciliation when it has a matching claim. In the 23 November 2026 live check, **10 pending reservations of one step each** (16–17 November) were reported. None were changed. They require separate provenance review.

## Verification

Run node --test scripts/test-ops-release-restart.js, then the preflight with the intended pinned release. Check the unit PID/working directory and its loopback health endpoint independently. The historical incident was fixed in the CPKT-2026-011 release; these generic tools are prepared for future reuse and do not modify existing unit files by themselves.

## Super Agile mainline convergence — MCP pilot (2026-12-04)

Apply the [canonical Super Agile policy](https://github.com/JeanHuguesRobert/cogentia/blob/main/instructions/AGENTS.policy-engineering.md#super-agile--forward-only-development-live-reality-tests).
The existing ONA scheduler can run `convergence:mcp-cogentia` at its normal
job cadence when Fracta2's local catalogue declares
`mainline_convergence: {enabled: true, services: [mcp-cogentia.service]}`.
The worker compares the actual systemd runtime with the remote mainline, prepares
an exact Git archive, resolves Inox/master, reuses unchanged locked dependencies
or installs the changed lock, checks imports, and invokes the existing owner-
delegated broker. It does not create authority, modify a development checkout,
or roll back. The job result is recorded by the existing ONA event log; the broker
retains its ticket-bound effect receipt. A failed operation is not success.
The MCP release now uses the application-owned, versioned
`mcp-release-dependencies.json` in Cogentia to bind exact Inox, Inseme and
Operium commits, plus the digest of its narrow Inseme npm runtime lock.
This retains the installed broker's application-SHA identity: a dependency
change is expressed as a new Cogentia lock commit, not an in-place change
of a live release. A missing lock or mismatched existing release is a
visible error. Unchanged exact sibling trees may be reused; changed trees
are archived from published branch ancestry. Inseme workspace links are
rebuilt inside the new tree, rather than borrowing old source packages.
The pinned runtime npm lock is reused only when identical, otherwise
installed from the versioned lock. The application's own release check
qualifies imports and focused tests before a release is admitted.
The worker can prepare a local application commit without deploying it,
then invoke the existing broker only after the commit is published and
still main. A manifest records the exact combination. Dependency-only
updates require updating the application lock; this does not automatically
advance an explicitly pinned dependency when its upstream main changes.
No root broker changes or new permissions are involved.

## Living Code MCP convergence — 22 December 2026 (source checkpoint)

[Living Code](https://github.com/JeanHuguesRobert/cogentia/blob/main/research/living_code.md)
replaces the choice of a release revision with convergence to the canonical
branch. The existing job uses the canonical mode only when the owner has
configured the fixed MCP working directory. It then uses the existing
Cogentia clean-checkout synchronization helper, observes all four source
repositories and the startup source observation exposed by MCP health,
runs the existing application preflight when a restart is needed, and
invokes the existing service.restart client without a revision argument.
It neither prepares nor collects releases in that mode. The SHA is a
source observation; the startup snapshot is not a complete loaded-code
or dependency attestation.

The pilot distinguishes repository dirtiness from execution-input
dirtiness. The first narrow reviewed scope excludes only the standalone
Inseme owner webhook enrollment entrypoint and its dedicated test, neither
imported by the three service entrypoints. Unknown paths and unmerged
records remain relevant. Startup health reports both observations; it
does not disclose WIP paths or claim a dirty repository is clean.
The current published tip is still required; an actual fast-forward
continues to require an entirely clean checkout under the existing
replication helper. This is a conservative first qualification, not an
exhaustive dependency graph or a license to run unpublished owner scripts.
Changes to the entrypoint/dispatch relationships require requalification.
The pilot refuses dirty execution inputs or unknown sources, unqualified
changes to dependency/build inputs and concurrent mainline advances. Such cases
are reconciliation obligations, not reasons to reset the checkout or
deploy an older revision. The source-only readiness probe is
`node scripts/ops/mainline-convergence.js --check-living-code`; it
does not synchronize, restart, prepare a release or install anything.
Source-only changes inside COP Core src/bin/test now use its existing
canonical TypeScript build after Git synchronization and before restart:
the installed compiler must match the published lock, every generated
file must be accounted for by the compiler's emission list, the compiled
entrypoint must import, the artifact persistence test must pass, and
the source must remain at the observed published tip. Unknown output
files are reported, not deleted. The existing job receipt records
preparation; no separate release or preparation registry is required.
Manifest, lock and compiler-configuration changes are still deferred.
General dependency installation, selective documentary updates and
recovery after missing startup observation are not yet qualified. The
existing independently authorized owner restart remains available for
recovery after source and dependency qualification.

A development-only Inox npm update may also converge when both published
manifest and lock differ only in the development graph (including the
legacy v2 dependency tree). The installed graph must already match the
new lock; npm inventory including dev dependencies and the existing
experimental runtime tests must pass. This is positive preparation,
not an exemption or an automatic dependency installation. Changes to
runtime dependencies or other manifest fields remain subject to their
own preparation contract.

A separate Olé Olé static-build entrypoint addition is not dependency
preparation for MCP, Consent or ONA. The 28 December Fracta2 cutover added
a named build script and parameterized its existing build helper without
changing the manifest dependency graph or shared lock. Compare the full
manifest after removing only newly added named build entries; retain all
existing script, lifecycle and other fields. For these service consumers,
the qualified app manifest and its existing standalone build helper do
not require shared dependency preparation. Other manifests, locks and
COP build inputs retain their normal classification. The normal service
preflight and restart observation are unchanged. This does not qualify or
deploy Olé Olé itself.

The legacy job remains available until the owner migration. Do not
switch MCP before the controller and the actual ONA worker are updated
and the canonical inputs are ready. The root-owned broker is unchanged
by this worker. Inox currently uses its historical master branch; no
automatic branch rename. No additional scheduler or release registry.

## Store, Process & Forward convergence — 22 December 2026

The MCP pilot reuses the enrolled ONA job and the existing durable
`ona.job.wake.v1` event stream as its buffer. A signed-ingress GitHub push
observation on Cogentia main can wake that job when the existing scoped
relay is enabled. It cannot authorize execution or select the revision
to deploy. The worker observes current main, so several pending hints
can be satisfied by one convergence, not one deployment per commit.
Periodic polling remains the fallback.

The due job survives a process exit before completion. Scheduler completion,
the existing operational receipt and the pilot's wake settlement event
are written in one SQLite transaction. A successful current/verified
observation with matching desired and active revisions records
`ona.job.wake.settled.v1` through the wake sequence captured before work.
A later wake remains due; contention, failure and unknown outcomes do not
settle it. The next ordinary invocation reobserves current reality through
the existing reconciliation worker, not a replay of a historical command.
The pilot writes a start breadcrumb to the existing bounded event journal;
an invocation with no completion cannot inherit its previous green view.

NASA projects the maintenance buffer from the wake and settlement stream:
`wake_buffer.pending` and `oldest_pending_at`, without exposing individual
observation references. A pending wake supersedes a previously verified
or current state with `pending_wake`; `last_state` retains the last
observation, while `converged` remains unknown until reconciliation.
The fleet projection preserves this distinction. No duplicate lifecycle
state is stored.

No new service, queue table, scheduler, privileged effect or mandate is
introduced. This is a node-local wake/evidence contract, not a new
canonical COP claim or an exactly-once effect guarantee. The production
broker remains the authority for actual restart receipts. The process-death
test uses a disposable SQLite database, real SIGKILL and a simulated
service effect, not a live MCP restart. It proves that pending work
survives the process and that an already observed effect need not repeat.
Production ONA and relay convergence, a real MCP functional acceptance
and resource measurements remain separate qualification gates.

Tests: `node --test scripts/test-ona-job-wake.js scripts/test-ona-github-wake.js scripts/test-mainline-convergence.js scripts/test-convergence-view.js`.

## Per-node convergence targets — 11 December 2026

[Operium #87](https://github.com/JeanHuguesRobert/operium/issues/87) extends
the existing ONA scheduler rather than adding an orchestration service.
A node's trusted local catalogue can declare several explicit targets:

```yaml
mainline_convergence:
  enabled: true
  targets:
    - id: navigation-extension:local
      enabled: true
      script: cogentia/scripts/ops/reconcile-navigation-extension.mjs
      args: [ABS_INSTALLED_DIR, ABS_DESIRED_MANIFEST]
      interval_ms: 60000
```

The example requires owner-authorized local paths and an already synchronized
desired manifest. The existing MCP pilot continues to use its original
`services` entry. Each target produces an ordinary script job with a
`convergence:` prefix, obeying the existing node match, job allowlist and
disable switches. Duplicate IDs and invalid descriptors are errors.
The catalogue supplies intent, not permission to change another user's
installation or restart a protected service.

The adapter must report actual desired/installed/loaded identity, the
observed state and whether convergence is verified in its existing job
result detail. A successful observation or a reload acknowledgement is
not completion. ONA's existing journal persists the detail; use it for
NASA/work projections rather than introducing a new convergence database.
This first generic registration does not itself install files, enroll
a live extension, close COP work, or prove that a browser is current.

## Source-only release lifecycle — 12 December 2026

Operium #82 and #87 use the existing MCP convergence job, not a second
scheduler. Preparation and deployment hold the owner-local
`state/maintenance/mcp-release-lifecycle.lock` flock. After successful
convergence the worker requests the fixed broker operation
`service.collect` for the observed active revision. The broker requires
the MCP owner policy's explicit `collection_enabled: true`, holds the
same protected `service-deploy-receipts/active.lock` used for deployment,
and runs the fixed collector under ubuntu, without capabilities or root
code execution from the checkout. The collector takes the ordinary flock
nonblocking: a concurrent preparation causes a retry, never deadlock.
The broker lends a read-only descriptor of its protected lock.

The collector accepts only source-only legacy/v2 layouts whose source
bytes match published Git objects, and checks dependency identities and
the v2 application lock. All incoming links from surviving releases,
the effective service roots, visible process references, the published
desired revision and local HEAD protect their targets. A stale
preparation stage blocks collection. Unknown layouts, unique files and
directories containing their own dependency installations are retained.
At most 16 qualified leaves are removed per pass, with fsynced intent
and result receipts and health checks before and after. A complete scan
with no qualified leaves is cached for the active revision; a removal
requires another scan because it can expose a new leaf.

The ordinary CLI is read-only except when invoked with the protected
lock descriptor. The root service policy is installed by the node owner;
the local convergence job cannot grant it. Existing manual preparers
must use the canonical lock-aware implementation; old scripts and
independent owner maintenance must not run concurrently with collection.
The protected broker's result remains separate from the deployment
result. A failed collector may have removed some qualified copies;
inspect its journal rather than infer zero effects from an exit code.

### Historical MCP and ONA source-release lifecycle — 12 December

The same collector recognizes the narrow historical MCP layout without a
manifest when its only contents are exact published sources and borrowed
dependencies. It refuses extra evidence, activation scripts, local data and
owned dependency trees. No historical manifest is manufactured on disk.

ONA's thin releases have a separate target, plan schema, request namespace
and receipt prefix. Its existing protected owner policy must explicitly
enable collection; MCP permission never grants ONA collection. Both targets
use the same deployment lock and ordinary lifecycle flock. The existing MCP
convergence job can ask for ONA collection when MCP's scan is already
complete, at most one actual collection per tick. No self-restart or new
scheduler. The completed-scan cache expires after ten minutes, on a collector
code hash change, or when an ONA retirement exposes MCP dependencies.

For independent ONA deployment use the canonical checkout command
`node scripts/ops/mainline-convergence.js --deploy-ona`. It holds the same
flock during preparation and the existing broker deployment. It reuses the
running dependency installation only if the package and lock are unchanged,
checks exact source bytes before dispatch, and verifies the active runtime
directory and broker receipt. It is not executed inside ONA's own job.
Do not run older independent preparation scripts concurrently with collection.
Owned dependency trees, unique historical evidence and other unknown layouts
remain unqualified. The separate ONA collection receipt is not yet a new
NASA projection.

### Independent ONA npm runtime — 12 December

The lock-aware ONA preparation path no longer borrows `node_modules` from
an application release. It qualifies the current npm installation as a
relocatable tree (regular file bytes, entry modes and relative internal
symlinks), copies it once to the existing shared-runtime directory, and
verifies the copy. Resource identity binds the package-lock digest,
Node version, platform, architecture and full tree digest. Subsequent
preparations reuse the exact verified resource. No mutation of the running
release or of its dependency links. A Node or package-lock change requires
a new qualified installation rather than an implicit substitution.

The ONA collector can now retire an otherwise qualified, unreferenced
historical release with its own npm tree if the entire tree is identical
to this independently retained resource. The ordinary source comparison
excludes only that specifically verified subtree. The exact resource
identity is included in the removal plan, and recomputed at application.
The existing broker permission, health checks, reference graph and
lifecycle lock still apply.

This qualification does not apply to pnpm trees: their workspace links
can resolve outside node_modules and different locks need not describe the
same installed graph. Most historical pnpm package files are already hard
linked to the package store, so directory size is not reclaimable space.
Shared-runtime resources themselves are retained pending a separate
resource-lifecycle qualification when the last consumer disappears.

### FBF: bounded pre-deletion scan

The collector has a 65-second soft deadline covering qualification, final
reference scan and pre-deletion health checks, leaving time before the
broker's 125-second hard deadline. Exhaustion before a deletion journal
returns a clean busy observation with zero removals and no completed cache.
The soft timer is disarmed before any removal intent; batches contain at
most four releases. The protected hard deadline still retains uncertainty
if an actual removal is interrupted. This does not claim that every
possible stalled filesystem operation can be safely auto-reconciled.

### Protected deletion phase (FBF)

A broker requesting `--phase-protocol-v1` requires the ready frame,
then a plan-digest-bound deletion acknowledgement before the collector
can create its deletion journal. The worker emits no deletion intent
until this acknowledgement is received. Older installed brokers can
still execute the legacy path during the reviewed forward upgrade.
The worker records the exact request, protected phase, bounded cause,
exit/signal and disappearance observation; scan-budget deferral remains
distinct from ordinary lock contention. A completed scan still does
not imply that every historical layout is qualified.

The new broker automatically reconciles an interrupted qualification
only after the worker and its group are gone, the broker cgroup is
idle apart from itself, the selected application process is unchanged,
and no deletion acknowledgement was issued. An interruption after
the protected deletion boundary remains uncertain: do not infer zero
effects or blindly release exclusion. No new owner policy or scheduler.

### Atomic release retirement and interrupted destruction (FBF)

A qualified release is first detached by an atomic same-directory rename,
to `.retired-<revision>-<plan-digest>`. The original plan and the per-release
intent are fsynced before the rename; the release parent is fsynced before
physical destruction. No copy or rollback artifact is created. The original
canonical release name is never the target of recursive removal. Normal
receipts retain the existing plan/removed/verified observations and add a
retired event and request identity.

A subsequent authorized collection prioritizes unfinished detached inodes.
It requires the original durable plan digest and matching intent, exact
device/inode and ownership, absence of the original path, current pins and
reference checks for both original and detached names, and a fresh protected
broker acknowledgement. An unknown or ambiguous detached inode is not swept.
The old plan's unstarted releases require fresh qualification, not replay.
Resumed destruction has its own receipt; interrupted earlier batches are
not retroactively counted as verified gains. The existing broker's
post-acknowledgement uncertainty lock is still authoritative: a protected
reconciliation must precede any new collection if that lock is retained.
This change does not yet implement automatic reconciliation of that lock
or a crash of the broker itself.

The fixture kills a real child with SIGKILL during recursive destruction,
verifies the detached inode and refuses a recreated original, a new
reference, an unknown inode and a denied recovery acknowledgement before
resuming the exact interrupted deletion.

### Protected recovery of an interrupted retirement

The fixed phase-v2 broker route can request a read-only observation of the
exact acknowledged plan with the original protected lock descriptor.
The observer acquires the same ordinary lifecycle flock, verifies the
request and canonical plan digest, inspects original and detached names,
requires inode identity and durable intent for absent or detached items,
checks live references and four health endpoints. It never removes or
renames anything. A missing plan is accepted only in the atomic protocol,
whose plan is fsynced before any rename, and no matching detached name may
exist. Unknown or contradictory evidence stops recovery.

The root broker reconciles its own exclusion using this observation;
normal subsequent collection still requires a new request and a fresh
acknowledgement. A pending detached name invalidates the completed-scan
cache, so an interrupted physical destruction is not hidden by a previous
empty scan. Old brokers continue to use phase-v1 until upgraded.

### Effective startup configuration — 26 December 2026

[Living Code §3.1](https://github.com/JeanHuguesRobert/cogentia/blob/main/research/living_code.md#31-une-source-plusieurs-matérialisations--clarification-du-26-décembre-2026)
distinguishes source identity from the configuration actually consumed.
As a first concrete instance, ONA's existing `/health` and `/node/status`
expose `configuration_at_startup.jobs_enabled`, the parsed boolean used
by the process to decide whether to start the scheduler. This is not
proof that every scheduled job is running or healthy. It remains
separate from the existing job status observations.

The independent canonical ONA convergence worker includes this value in
its existing receipt, reading it from the consumer's health response
(after restart for a verified restart). An old or invalid response has
unknown configuration (null), not an inferred default. No desired
configuration policy or automatic toggle action is introduced. Only the
explicitly allowlisted boolean is copied, never the process environment,
tokens or arbitrary remote properties. No new endpoint, database,
scheduler, flag service or authority route. Extend existing adapters
when actual configuration-sensitive convergence requires it.

### FBF: independent Inox test entrypoints and Consent — 26 December

The 76a5905b..61bdcee9 Inox manifest delta added three direct test
entrypoints without changing dependencies or experimental runtime resources.
A closed list of test names and the omission of Consent from the positive
resource-qualification adapter caused a false preparation blocker.

Recognize new direct `test:<name>` entries of the form
`node scripts/test-<name>.js`, rather than maintaining a list of test names.
All pre-existing manifest entries must remain equal. This is eligibility
for the existing positive proof, not an unconditional manifest exemption:
compare committed experimental resource surfaces and the lock, verify
the actual installed resources and run the fixed experimental runtime tests.
Apply the same proof to MCP, Consent and ONA. Do not execute the newly
declared commands as part of this qualification. Other manifest changes,
changed resource surfaces and unqualified installations remain subject to
their existing preparation rules.

A deferred parent convergence invocation due to lifecycle contention
means Consent observation was deferred as well, not that Consent failed
or a receipt was lost. Project this as `deferred_busy` with convergence
unknown; do not inherit a previous green observation.
