---
title: Authorized multi-packet ONA consumer
author: unknown
affiliation: "Institut Mariani / C.O.R.S.I.C.A., 1 cours Paoli, F-20250 Corte, Corsica"
date: '2026-10-18'
license: CC BY-SA 4.0
language: en
status: working-paper — experimental implementation profile
document_role: operational
document_kind: implementation-guide
visibility: public
lifecycle_state: working
update_policy: UP-DEFAULT-REVIEWED
canonical_url: https://github.com/JeanHuguesRobert/operium/blob/main/docs/github-packet-consumer.md
generated_by: Codex
provenance:
  origin_type: repository
  origin_repository: JeanHuguesRobert/operium
  origin_ref: https://github.com/JeanHuguesRobert/inseme/issues/165
  origin_date: '2026-10-18'
  derived_from: []
review:
  status: unreviewed
  reviewed_by: []
---

# Authorized multi-packet ONA consumer

Resume https://github.com/JeanHuguesRobert/inseme/issues/165.

This experimental Operium implementation generalizes the
[#141 adapter](mobile-termux-diagnostic.md) through the existing ONA script-job
hook and COP event store. It adds no daemon, scheduler or default job. It has
completed a bounded resident Reality Test on 2026-10-18 under fresh Principal
authorization. The policy is now disabled. The original feature branch was
stacked on `feat/mobile-termux-diagnostic-141`; the Principal subsequently
authorized redeployment and convergence toward main. See the evidence below.

## Contract and authority

The new `operium.packet-request/v1` descriptor is an ONA implementation profile,
not a new COP core invariant or a replacement for the `compute.batch` Actions
contract. The latter accepts repository computations and is deliberately not
turned into a resident arbitrary-code runner. Existing Magistral
ExecutionBinding/ExecutionReceipt constructors and the `cop_events` store are
reused unchanged. A typed descriptor appears in exactly one JSON fence in an
open GitHub issue. Prose outside that descriptor is context, never shell or
authority. A changed descriptor under an admitted packet identity is rejected;
new work needs a new ID and a separately authorized grant.

```json
{
  "schema": "operium.packet-request/v1",
  "id": "example-hash-1",
  "repository": "example-owner/example-repository",
  "issue": 1,
  "operation": {"kind": "local.sha256/v1", "text": "hello"},
  "timeout_ms": 1000,
  "return": {"github_issue": 1}
}
```

Three source-defined providers exist:

| Operation | Scope | Control reference |
| --- | --- | --- |
| `local.sha256/v1` | Hash at most 4096 UTF-8 bytes supplied as text; no file access | `operium:local-sha256:v1` |
| `mobile.termux.diagnostic/v1` | Fixed `whoami && git --version` on `poco-jhr`, through the #141 strict SSH invocation on host `fracta` | `operium:mobile-termux:v1` |
| `service.health.check/v1` | One bounded GET of a named service health endpoint from the protected local catalogue | `operium:service-health:v1` |

Mobile output is filtered; stderr is withheld. Timeout is 100–15000 ms, output
is bounded, and no Issue string becomes a shell command, host or executable.
SSH termination does not prove remote process termination; the two fixed
commands have no intended persistent effects. Simulation requires an injected
test executor and cannot use the default real SSH executor.

Independent authority is a locally supplied Ed25519-signed grant, verified
against an operator-controlled issuer-to-Principal/public-key mapping. The
signature covers sorted-key canonical JSON of the complete `grant` object.
No key is retrieved from GitHub and no signing/issuing command is supplied.
The grant contains:

```text
schema = operium.packet-grant/v1
id, issuer, principal
request_sha256 = SHA-256 of canonical request JSON
implementation_sha256 = actual transitive source-file digest from inspect
provider_ref, control_ref
effect_ceiling = read-only
max_executions = 1
execution = true
timeout_ms = request timeout
simulation = false for a real provider (true only in test fixtures)
not_before, expires_at = finite ISO dates
publish_receipt = separate explicit permission to return the sanitized receipt
```

The envelope is `{grant, signature}` with base64 signature. Expiry, source,
digest, provider, control, effect ceiling and budget are checked before the
claim and again immediately before execution. Local policy is reloaded around
effects. Revoked grant IDs persist as COP events and cannot be un-revoked merely
by removing them from the policy list. A local policy/key-store writer is
inside the trust boundary; protect these files like other operational authority
material. Signatures do not protect against a compromised trusted host.
Deploy only immutable source checkouts. The cached ONA module captures its
source digest at import and refuses a later tick if disk sources changed;
a fresh grant must not relabel already-loaded old code as a new implementation.

Issue authorship and signed webhook delivery establish provider observations,
not Principal authorization. Existing Inseme webhook ingress remains separate:
no webhook-to-this-consumer activation is claimed. This increment uses bounded
API reconciliation of an explicitly configured list, suitable for existing ONA
polling repair. A push wake-up may invoke the same idempotent tick only after
its ingress/control linkage is separately validated; it must not carry grants.

## Local operator surface and activation ceiling

`node scripts/ona-packet-consumer.js inspect` prints source revisions and file
digests without reading keys or executing work. The pinned tested sibling
Inseme revision is `71b9e7e6b5c8c9cbf0cd03973a77c346e85d65f6`.

`node scripts/ona-packet-consumer.js tick` runs one bounded pass only when
`ONA_PACKET_CONSUMER_POLICY` names a protected local policy. With no policy it
returns `policy_not_configured`. The same exported `runScheduledHeartbeat`
function plugs into ONA's existing `script` job; no scheduler code was changed.

Policy fields are `schema: operium.packet-consumer-policy/v1`, `enabled`, an
absolute retained `db_path`, `repositories` allowlist, `issuers` mapping
(`principal`, PEM `public_key`), `revoked_grants`, `callback_actor`, and
`requests`. Each request entry supplies `repository`, `issue`, `id` and
`signed_grant`. At most eight entries are inspected per tick. GitHub reads have
a 5-second deadline; each callback subprocess has a 10-second deadline and
bounded output. A worst-case eight-entry tick can approach eight minutes;
use one existing serial scheduler job with a suitable interval, never overlapping
parallel databases. No unlimited discovery or recursive polling is performed.
Failed observations, unavailable providers and failed callbacks leave durable
per-request repair events. Subsequent ticks defer that request for 30 seconds,
then exponentially up to 15 minutes. Other requests continue independently.
The tick reports API-read attempts and provider quota as `not_estimated`.
This is bounded repair inside the existing scheduler, not the full shared
quota/reserve allocator discussed in Inseme #89.

The store must already exist; missing stores fail closed instead of silently
creating a new execution universe. Initial provisioning, persistent activation,
keys, real grants, service restart and deployment all remain separate explicit
Principal gates. Do not reuse the expired #141 grant or its retained store for
a new experiment. Reserve a distinct new store only for a distinctly authorized
new execution identity, never to replay an uncertain old execution.

## Persistence and recovery

Observations and rejection decisions are recorded. Admitted packets enter an
event-backed queue. A SQLite `BEGIN IMMEDIATE` transaction atomically spends
the grant's one-execution budget and records the binding/claim. The receipt
is appended after provider completion. There is no automatic lease takeover:

| Recorded state | Recovery |
| --- | --- |
| Queue only, provider unavailable | Retry capability resolution under a still-valid grant |
| Claim without receipt | `needs_acceptance`; reconcile outcome, never delete claim or retry execution automatically |
| Receipt, no delivery | Retry only authorized delivery using the immutable result |
| Delivery present | Return the recorded receipt; no new provider or callback effect |
| Changed request/source/provider under same identity | Reject, even when the new grant is validly signed |
| Expired/revoked grant | No new execution or publication; retained evidence stays readable locally |

Claims coordinate only handlers sharing the same retained SQLite store. There
is no global exactly-once promise. A handler crash after claim can sacrifice
liveness to avoid duplicate effects. Grant consumption is not reset by failure.

Callback recovery checks exact body, actor, comment ID and destination. The
same SQLite transaction serializes competing local deliveries. If GitHub POST
succeeded before a crash, the next attempt recovers the exact existing comment
instead of rerunning the provider. The first 100 comments are the bounded repair
window; if full and no exact match is found, publication fails closed. Manual
reconciliation is then needed. External GitHub deletion/editing or eventual
visibility can defeat exact-body recovery; GitHub offers no transactional
idempotency key here, so global exactly-once delivery is not claimed.

## Validation and next gate

Run `node --test scripts/test-packet-consumer.js` plus the #141 provider/resident
tests and `node scripts/test-ona-jobs.js`. Tests generate ephemeral authority keys,
use temporary stores, mock GitHub and SSH, and exercise real independent worker
processes against one store. They prove local mechanisms, not live service
behavior. The dedicated CI workflow pins the sibling Inseme dependency.

Before a live Reality Test, obtain a fresh scoped Principal grant, reviewed
source revision, deployment/activation authority and callback scope. Then show
one accepted request, one unauthorized rejection, exact GitHub readback, cold
replay without duplicate execution, and retained receipts. The bounded test below
satisfies those live checks; further activation remains separately governed.

## Verified resident Reality Test — 2026-10-18

The Principal explicitly authorized the bounded deployment, fresh grant and
callback, then confirmed redeployment and convergence toward main. This is an
operational observation, not promotion of this experimental profile to doctrine.

- Deployed Operium `ecd235b613c3aa644257c8e7a91633679418465b`, reconciled with
  main at that time, and Inseme `71b9e7e6b5c8c9cbf0cd03973a77c346e85d65f6`
  in isolated sibling checkouts under `/srv/cogentia/deployments/packet-165/repos`.
- Added the `packet:inseme-165` script job to the existing ONA scheduler through
  an additive systemd environment drop-in, preserving #141. ONA was restarted
  once at 07:56:13 UTC; no other service or SSH trust was changed.
- Invalid signature rejected at 07:56:45 UTC, with no claim or provider effect.
  The interrupted session outlasted the first grant; it was never executed.
  After resumption, a fresh one-hour grant was signed with an ephemeral key
  held only in memory, under the independently given Principal mandate.
- The resident job completed the fixed mobile diagnostic at 16:05:20 UTC:
  exit 0, `u0_a393`, Git `2.56.0`, simulation false. Execution identity:
  `3b4f2e63-2b27-4a09-b253-75d7cba2be57`.
- [Automatic receipt and verified return](https://github.com/JeanHuguesRobert/inseme/issues/165#issuecomment-6252058909).
  [Retained sanitized evidence](evidence/packet-165-reality.json) includes cold
  replay, scheduler observation and disabled-policy verification. One binding,
  spent grant, receipt and delivery remain; cold replay made zero API reads.
  The first evidence assertion incorrectly required observation counts to stay
  fixed; replay may append an observation. The corrected check compares effects,
  and confirms no duplicate execution or delivery.
- All 27 focused tests passed on Windows and Fracta; all 32 test scripts at the
  deployed revision passed on Linux. The broader Windows run encountered Bash
  access denial, not a consumer failure.

The retained store is `/srv/cogentia/var/packet-165/resident.sqlite`; never replace
it to retry work. `policy.json` there now has `enabled: false`. The additive job
remains inert and returns `policy_disabled`; future execution requires a new
explicitly bounded mandate. Keep the #141 store untouched. Recovery is to disable
this policy first; removing only `165-packet-consumer.conf` and restarting ONA
restores the previous job set when such housekeeping is authorized. Retain source
checkouts, policy evidence and both stores.

The demonstrated ingress is GitHub API reconciliation. Signed webhook wake-up
linkage and general recurrent execution are not claimed by this test.

## Acceptance resolution

The 2026-10-18 acceptance audit maps all seven criteria in Inseme #165 to the
published source, two-provider/multi-packet tests, durable recovery tests, fixed
operation allowlist, main CI, independently authorized resident test and this
resumable operator record. The bounded API consumer contract is complete.

The issue's preference for push wake-up is tracked as [Inseme #166](https://github.com/JeanHuguesRobert/inseme/issues/166).
It is not represented as deployed or as a prerequisite in #165's explicit
acceptance list. Existing COP wake creates calendar obligations rather than
advancing script jobs; the follow-up must establish the actual authenticated
relay, preserve wakes during execution, and keep independent execution grants.
This supersedes the earlier checkpoint's interpretation that #165 must stay open
solely for webhook linkage. Completion does not promote this experimental profile
to doctrine or authorize another live execution.

## On-demand service checks and reusable bounded grants

Resume [Inseme #172](https://github.com/JeanHuguesRobert/inseme/issues/172).

The service-check extension supports repeated requests within a signed scope.
It is implementation, not evidence of activation. The previous #165 deployment
remains pinned; changing source invalidates its implementation digest.

A request retains the existing envelope and uses
`operation: {"kind":"service.health.check/v1","service":"ona-fracta"}`.
The local policy maps that name through
`service_checks: {"ona-fracta":{"url":"http://127.0.0.1:8794/health","hostname":"fracta"}}`.
The provider checks the actual runtime hostname before spending a grant; a
loopback URL cannot silently refer to a different machine's service.
The Issue cannot supply a URL, port, command, credentials or script. Deployment
operators must select endpoints safe for read-only GET and disclosure of the
sanitized health result. Redirects and URL credentials are refused; response
reading is limited to 16 KiB and the request's deadline. Bodies and network
errors are not published. No credentials or authentication headers are supplied.

The observation reports reachability, HTTP status, declared health, a sanitized
reported version/commit when present, and time. `reported_healthy` means the
endpoint returned HTTP success and `ok: true`. It does not establish an actual
deployed revision or a working user journey: `deployed_revision_verified: false`
and `functional_check: not_performed` remain explicit. A completed observation
can describe a degraded service; receipt completion is not service success.

The Ed25519 `operium.service-check-grant/v1` keeps the existing issuer, Principal,
source digest, provider/control references, read-only ceiling, simulation,
timeout, callback permission and validity fields. Instead of a single request
digest it signs:

```json
{
  "requests": [{"repository":"owner/repository","issue":1}],
  "services": ["ona-fracta"],
  "catalogue_sha256": "SHA-256 of canonical policy.service_checks",
  "max_executions": 20,
  "min_interval_ms": 60000
}
```

Validity is at most 31 days; the lifetime budget is 1–1000 executions and the
minimum interval is at least one minute, shared across the entire grant. There
is no silent renewal. The signature authorizes only service checks on the named
issues/services, not mobile commands or other operation kinds. Local policy
revocation is durable. Changing a used grant's contents under its ID fails
closed. Claims atomically consume budget in the same retained event store;
failed attempts spend budget too. Receipt replay does not spend it again.

For a dedicated request Issue, configure one `requests` entry with repository,
issue, `follow_issue: true`, and the signed reusable grant, omitting `id`. The
operator replaces the typed descriptor with a new unique request ID for each
check. Reusing an ID replays its receipt; editing its contents conflicts. This
is a typed request interface, not a natural-language interpreter. No per-request
local signature/configuration edit is needed within the standing scope.

Use `scripts/ona-service-checks.js` as the ONA script-job entrypoint for service
checks. It launches the existing consumer tick asynchronously in a bounded child
process. Do not use the synchronous in-process consumer for a probe of the parent
ONA server: that blocks its HTTP event loop and causes a false timeout. The first
live #172 ONA check exposed this on 2026-10-19 (local time); its timeout receipt
and spent budget are retained. The isolated-process regression checks that a
parent HTTP server remains responsive while its child probes it. This adds no
daemon or scheduler and does not permit an Issue-selected executable.

The consumer first retries any completed, undelivered receipt for that Issue,
then observes the current request on a later tick. Thus an edited Issue cannot
erase a pending callback. Callback failure/backoff remains bounded; exhaustion
or revocation is explicit and does not authorize a new store. Grants scope which
Issue may request work; Issue authorship alone remains insufficient authority.

Suggested first activation envelope, subject to Principal selection: one named
ONA endpoint on Fracta, one dedicated public Issue, seven days, twenty checks,
one per minute at most. Keep service results suitable for that public return
channel. Broader functional checks, authenticated services, repair/restart and
deployment operations require their own capabilities and mandates.


## Authenticated ingress wake — #166 (prepared implementation, not live activation)

The existing JHN signed ingress first verifies HMAC and the repository allowlist,
then appends the observation to the COP journal. Only a durable append (not an
ignored or merely spooled delivery) can produce a minimal reconciliation hint.
The FractaFunction relay uses the existing ONA `POST /node/cop` endpoint with
packet type `cop/node.github-observation.v1`. No new endpoint or scheduler.
The local ONA receiver requires explicit `ONA_GITHUB_WAKE_ENABLED=1`, loopback
transport and a domain-separated HMAC derivative of the existing peer token.
The JHN bootstrap optionally receives the peer token from the operator's
existing secret source and derives the scoped token; the Deno worker receives
only that derivative, never the peer token. The scoped credential is rejected
for every other COP packet type. The ordinary peer token is insufficient for
this specific wake route. JHN relay activation requires
`FRACTAFUNCTION_GITHUB_WAKE_ENABLED=1` and the existing peer token at bootstrap.
Neither flag, job configuration, credential access nor deployment is enabled by
this commit.

Only already enabled script jobs with an explicit local `config.github_wake`
binding may be woken. Example configuration fragments (illustrative, not
production configuration):

```json
[
  {"repository":"example/repo","event":"issues","issue":7},
  {"repository":"example/repo","event":"issue_comment","issue":7},
  {"repository":"example/repo","event":"workflow_run","workflow_name":"CI","conclusions":["failure","timed_out"]}
]
```

A push observation may also match a local exact branch binding, e.g.
`{"repository":"example/repo","event":"push","ref":"refs/heads/main"}`.
Deleted branches, tags and invalid SHAs do not produce a wake. The pilot
MCP convergence job binds Cogentia main on its enrolled node; the SHA
in the hint is descriptive and is not copied into the job command or
wake payload. Multiple deliveries coalesce through the existing due
job. See [SPF convergence](release-runtime-and-restart-receipts.md#store-process--forward-convergence--22-december-2026).

The hint contains no job ID, script, grant, or command. ONA selects matching
jobs locally; the existing consumer independently re-reads authoritative
GitHub state and enforces its grant and budget. A wake updates the existing
scheduler and durable COP wake journal in one transaction. Duplicate delivery
IDs do not advance the same job twice. A failed relay preserves the successful
durable ingress acknowledgement and returns a separate deferred wake receipt;
normal polling is the recovery path. No direct replay of a historical
execution or automatic repair is implied. A spooled append is reconciled by
polling, not relayed prematurely.

Tests: `node --test scripts/test-ona-github-wake.js scripts/test-ona-job-wake.js runtimes/serverless/bootstrap-jhn-deno.test.js`.
The test server uses real loopback HTTP, isolated SQLite, fixture credentials
and a simulated already-authenticated ingress receipt; this is not a production
GitHub-to-job acceptance test. The existing signed-ingress tests independently
cover HMAC and durable custody. For a live bounded test, first commission an
appropriate read-only job under its own authority and explicit local binding;
activate only the two relevant runtime flags and verify one genuine signed
delivery, durable wake, job reconciliation, duplicate rejection, and recovery.
Never re-enable the historical #165 policy or grants to manufacture evidence.

## First FBF observation consumer (read-only, prepared)

`scripts/ops/ona-ci-observer.js` reads GitHub Actions workflow `ci.yml` on
main, at most four recent runs per repository, initially Inseme and Operium.
It checks transport status and the existing typed result artifact independently.
Artifacts whose attempt identity is ambiguous are not treated as verified.
An explicit historical replay also inspects two real Inseme failures. The
ONNX CUDA 404 diagnosis is a deliberately narrow source-defined rule, based
on the actual failed log and the known issue #199 and its pinned verification
run; unknown causes remain separate and require judgment. A later recurrence
does not inherit historical success. No automatic issue creation, closure,
repair, rerun, or grant is authorized by an observation.

Manual read-only Reality Test:

```sh
node scripts/ops/ona-ci-observer.js --historical JeanHuguesRobert/inseme
node scripts/ops/ona-ci-observer.js JeanHuguesRobert/operium
```

The existing ONA script-job adapter returns the observation as structured
job detail (`fbf.ci.observed.v1`); the scheduler writes its existing
`ona.job.completed` operational log. This log is TTL-retained, not a durable
anomaly registry or proof of canonical COP commissioning. The NASA-specific
projection remains to be verified and extended if necessary.

For owner-reviewed activation, configure one already governed ONA script job
per repository, with `ONA_CI_OBSERVER_ENABLED=1` and its matching repository
as the sole script argument. Example **not installed**:

```json
{
  "job_id": "fbf:ci:inseme",
  "kind": "script",
  "enabled": true,
  "interval_ms": 900000,
  "config": {
    "script": "operium/scripts/ops/ona-ci-observer.js",
    "args": ["JeanHuguesRobert/inseme"],
    "github_wake": [
      {
        "repository": "JeanHuguesRobert/inseme",
        "event": "workflow_run",
        "workflow_name": "CI",
        "conclusions": ["success", "failure", "timed_out", "startup_failure", "action_required", "cancelled", "neutral", "skipped", "stale"]
      }
    ]
  }
}
```

Success completions must wake reconciliation too: a green transport may
contain a failed semantic receipt. Use existing GitHub CLI authentication;
do not issue a new credential or modify the historical #165 policy. Individual
CLI reads time out after 15 seconds. The first profile is bounded in scope
but serial I/O may delay other ONA jobs under slow GitHub service; measure the
actual latency before permanent activation. Keep the periodic reconciliation
even when push is working. Separate owner activation, source release, COP
mandate/budget, and real signed delivery-to-job proof.

## Durable FBF evidence and Principal NASA view

The resident CI jobs record normalized anomaly/run/attempt facts and changed scan
outcomes in the existing local `cop_events` journal before acknowledging
successful job completion. Repeated identical facts are idempotent. The
projection survives ordinary TTL sweeps and a sliding CI window; the latest
failed execution takes precedence over older historical correction evidence.
No new database or table is required. Calendar replay selects calendar event
kinds before applying its existing limit, so unrelated durable evidence
cannot crowd out obligations.

`GET /node/fbf` is loopback-only, rejects browser Origin, and is read-only.
Inseme's existing Principal-only NASA control endpoint projects its bounded
fields; the public dashboard and delegated views remain unchanged. The view
distinguishes missing scans, incomplete scans and observed CI windows, and
shows anomaly counts, repository, evidence links, historical correction and
recurrence. Commissioned work is explicitly unknown until joined to canonical
COP work evidence; a linked GitHub issue is not itself a commission.
Unknown causes and missing receipts remain review items, not proven defects.
No automatic repair, closure, budget or grant is created.

Reality tests include cold reopen, TTL, empty window, duplicate observation,
new recurrence, calendar kind isolation, actual resident job completion, and
read-only endpoint boundary. Initial historical replay is explicit; existing
production observations are not automatically rewritten or imported. A live
historical seed and UI acceptance require a separate scoped activation.
