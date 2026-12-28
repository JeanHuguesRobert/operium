---
title: La Nasa — Networked Agency Situational Awareness
description: Canonical meaning and architectural constraints of the FractaNet control-station concept.
document_role: source
document_kind: concept-definition
visibility: public
lifecycle_state: active
date: '2026-08-28'
language: en
related_projects:
  - FractaNet
  - Operium
  - Cogentia
  - COP
  - ONA
  - SOMA
classification_source: cogentia.js
classification_version: '1'
classification_rule: explicit-metadata
classification_confidence: medium
license: CC BY-SA 4.0
affiliation: Institut Mariani / C.O.R.S.I.C.A., 1 cours Paoli, F-20250 Corte, Corsica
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


# La Nasa — Networked Agency Situational Awareness

## Operational observation (2026-11-16)

This concept is **not a single physical process or central server**. After
retirement of the former `fracta` VPS, the ONA instance on `fracta2`
provides a live Tailnet-only observer at `http://fracta2:8794/`
(`GET /nasa/fleet`, `GET /nasa/node?host=fracta2`). It was
verified responding HTTP 200 with its own identity and the ThinkPad
observable. **This does not prove that the wall-mounted Pi display is
operating.** As of this observation, `rpi3-view` had been unavailable
on Tailscale for approximately nine days; its local power, LAN, screen
and session must be checked independently.

The public Cogentia Guide remained reachable on Fracta2, while the
**legacy Views Store** previously served by `fracta` at port 3423
was **not deployed on Fracta2** during the 2026-11-10 public-address
handoff. The old public `/api/views` endpoint returned HTTP 404.
These are three separate facts: observer availability, source
projection availability, and local kiosk availability.

La Nasa now probes its five known nodes concurrently with a bounded
observation deadline. A peer which did not answer in time is
`unconfirmed`, not automatically declared offline. Separately, a
time-stamped, sanitized Tailscale control-plane observation identifies
nodes reported offline by the mesh. **Tailscale presence is not proof
that ONA works; failed ONA is not proof that a machine is powered off.**
Retain sources, timestamps and uncertainty in future displays.

Do not re-expose old Views Store files on a public host without an
explicit destination and visibility review. Regenerated public views,
private operator views and a physical wall kiosk have different
access and publication boundaries.


## 2026-11-18 — Node-local compute and route-awareness frontier

The Principal's `https://jhn.baronsmariani.org/nasa` on Fracta2 now projects
four strictly local ONA reads: node health, legacy fleet probe, node-local
`/node/peers` registry and SOMA `/soma/object` compute measurements.
The last two are bounded and redacted in the authenticated JHN API; peer
endpoint URLs, service credentials and raw node payloads are not published.
The fixed five-host fleet view is supplementary evidence, **not** a routing
candidate directory.

ONA attractors only advertise `operium.node.v1` observability today.
The local peer cache survives a failed blackboard sync until TTL/retention
cleanup. Attractor freshness is recomputed on read from last_seen + TTL,
even if the stored `fresh` bit has not yet been updated by the sweeper;
after expiration, a record is not a fresh neighbor, whether retained or
deleted. An ONA status or a Tailscale online observation does not establish
a packet-specific compute capacity or a working multi-hop transport path.

As intended by the [Locality Principle](https://github.com/JeanHuguesRobert/cogentia/blob/main/research/locality_principle.md),
each node owns its local observations and can build situated views of other
nodes. It does not own their state or mandates. The intended
**Mesh Network Learning Computer** extends this to *computation*:
attractors advertise mobilizable capabilities; recorded packet hops,
outcomes and returns to Ithaca provide stigmergic evidence about paths.
A derived projection can influence future FractaRouting decisions without
becoming a second authority or a central trace registry.

The [Informational Gravity](https://github.com/JeanHuguesRobert/cogentia/blob/main/research/informational_gravity.md)
research addendum dated 2026-11-18 defines candidate path-trace fields and
two-/three-node Reality Tests. **Current status:** peer awareness and local
compute observation are implemented; packet-specific capacity benchmarks,
multi-hop routing, path-performance receipts, learned path attraction and
Ithaca assimilation are still unimplemented, and are not claimed by La Nasa.

The November 18 reality check also found and repaired a self-probe
startup race: ONA formerly probed its own /health endpoint before opening
the HTTP listener, producing a spurious failed health check after a normal
restart. The bootstrap now starts listening before its first self-probe.
A healthy HTTP listener is not a substitute for the rest of the health matrix.

## Corpus traffic projection — 2026-12-26

The existing ONA read perimeter serves `/nasa/traffic` (HTML, no JS required)
and `/nasa/traffic.json` (bounded structured report, no-store). A Fracta2
observer reads the canonical Corpus discovery aggregate with Cogentia's
strict reader, not a second telemetry store. Other nodes identify the source
node and link to it; they do not invent local counts. The projection preserves
UTC day gaps, source freshness and claimed crawler labels, and shows bounded
per-document aggregates only when evidence exists. No raw access log is
served by this route. The JSON contract is reusable by authenticated JHN,
operator consoles, and other authorized projections without a new collector.
Publication of the source does not establish that the running ONA has loaded it.

## Canonical expansion

In the FractaNet / Operium vocabulary, **NASA** is the deliberate backronym:

```text
Networked
Agency
Situational
Awareness
```

A **La Nasa** is a control-station surface that provides this situational awareness from a particular observer or operational viewpoint.

The name deliberately reuses the familiar cultural image of a NASA mission-control room. That is the wink. The architecture is different: La Nasa is neither an omniscient headquarters nor a central brain.

## Agency

**Agency** is used in the strong operational sense: capacity to act in context while preserving the distinctions between:

```text
capability
mandate
legitimacy
principal
authorization
execution
evidence
```

Agency MUST NOT be interpreted as unrestricted machine autonomy. A capability does not create a mandate, and visibility of an action does not authorize it.

## Situational Awareness

**Situational Awareness** is an observer-relative, evidence-bearing understanding of relevant distributed state, including questions such as:

- what exists;
- what is reachable;
- what is fresh, stale, uncertain, or disconnected;
- which capabilities are available;
- which agents exist and where their instances run;
- what can act;
- what may act, for which principal and under which mandate;
- what is acting or has acted;
- what evidence supports those assertions;
- what requires human attention or authorization.

The central invariant is:

> **La Nasa is a controllable projection of distributed states and events, not the represented reality and not a central brain.**

## Observer-relative and plural

There is no requirement for a single La Nasa.

A useful model is:

```text
FractaNet set S as observed by observer O
```

Different FractaNodes, Casas, operators, or other legitimate observers MAY expose different La Nasa projections. During partitions or partial failure, those projections MAY legitimately differ in reachability, freshness, cached state, or unresolved conflicts.

Therefore:

```text
La Nasa(O1) ≠ La Nasa(O2)
```

without either view necessarily being wrong.

## Control Station

The preferred full expression is:

> **La Nasa — a Networked Agency Situational Awareness Control Station**

A particular installation may be named by place or observer, for example:

> **La Nasa — Paoli Control Station**

The concise local name remains **La Nasa**.

## Mnemonic, not canonical expansion

The following secondary mnemonic usefully recalls four important things visible in the control room:

```text
Nodes
Agents
States
Acts
```

It is intentionally memorable, but it is NOT the canonical expansion of NASA.

## Relationship to existing Operium documents

This definition clarifies rather than replaces the existing FractaNet Control Center doctrine.

In particular it preserves these established properties:

- La Nasa is a projection, not the canonical store;
- it must expose provenance, evidence, freshness, and uncertainty;
- it distinguishes capability from legitimacy and mandate;
- it supports local, remote, constrained, and machine-readable projections;
- it is compatible with observer-relative ONA/SOMA views;
- it must degrade gracefully during disconnection;
- network membership alone does not confer administrative authority.

Related documents:

- [FractaNet Control Center](fractanet-control-center.md)
- [rpi3-view edge portal](rpi3-view-edge-portal.md)
- [Control room MIB-lite v0](control-room-mib-lite-v0.md)
- [SOMA — Semantic Object Management Architecture](soma-semantic-object-management-architecture.md)
- [ONA mesh-open read](ona-mesh-open-read.md)

## Canonical one-sentence definition

> **La Nasa is a Networked Agency Situational Awareness Control Station: an observer-relative, evidence-bearing operational projection that helps humans and authorized agents understand distributed state and agency without pretending to be an omniscient central brain or an authority merely because it can observe the system.**

## 2026-12-11 — Operational convergence evidence

The ONA status and mesh fleet view project the already enrolled owner-local
extension observations (#87, Cogentia #349) and existing MCP convergence
job journal. No new scheduler or convergence database. The first two
declared receipt sources are the Fracta2 systemd service journal and the
ThinkPad admin local receipt. The ONA reads them without acquiring browser
management rights. Fleet accepts typed observations from a matching node
identity, rechecks freshness and restricts fields to version, revision,
state, timestamp and source. A ten-minute observation age limit is used
for the three-minute pilot cadence; stale or unavailable is not current.
A successful scheduled job or reload request is not convergence. This
view reports the last dated observation, not an instantaneous browser
probe or a guarantee of continued availability. The portal uses the
existing read boundary and does not expose raw receipts or logs.

A subsequent scheduler invocation supersedes a previous success even when
it produces no typed receipt. On Linux the projection correlates systemd
invocation IDs and terminal job results; on Windows it checks the enrolled
task's last run, running state and result against the owner receipt. A
failure, running invocation or missing receipt is not a convergence proof.
The MCP job projection likewise rejects an earlier receipt if the last
scheduled run failed or has no matching event.

### MCP release collection — 12 December

The convergence view now contains a separate, optional collection projection
on the enrolled Fracta2 node. Completion requires the latest successful
worker observation and the local collector result to agree on the active
revision. A new empty scan does not erase the previous verified batches.
The view counts remaining release directories and aggregates the terminal
verified receipts (at most the latest 128 files, at most 256 KiB each).
Incomplete or unavailable history is explicitly identified. No raw plans,
paths, errors or root policy contents cross the fleet boundary. Counts of
unqualified releases are the collector's last observation, not an estimate
that all remaining copies are expendable.

An owner-local nonblocking flock collision is a deferred observation
(`deferred_busy`), not a failed deployment or evidence of convergence.
Protected broker ambiguity and other errors are still failures. Collection
completion and application convergence remain independent. No new scheduler,
authority or maintenance database.


## Public-surface audience (2026-12-26)

The Principal requested a generic public-surface contract, including La Nasa
observing its own audience. `profiles/public-web.json` declares the first
non-book surface `nasa-public`, with its existing canonical dashboard URL,
editorial title, description, intended readership and exact-page enrollment.
Living Books retain their existing canonical identity and compatible v1
reports; the same ONA job and storage read both contracts. The new
`public-surface.audience/v1` report is bound to the exact canonical page.
Caddy 2.6.2 `skip_log` excludes all other paths, aliases and methods; the
allowed request is reduced to a category marker, not a path or identifier.
Automatic `/ops/status` refreshes, JSON report reads and authenticated John
requests do not count as visits to the public dashboard. No private routes
are enrolled or added to the sitemap. The public page links to this document,
its own aggregate and the existing authenticated cockpit; the documentation
links back to [the public observer](https://cogentia.fractavolta.com/ops/dashboard).
The native NASA traffic projection federates enrolled books and other public
surfaces, without adding their independent time windows to Corpus totals.

The same mechanism now enrolls `oleole-public`, the canonical Olé Olé surface
at `https://oleole.acorsica.org/`. Its exact-page audience observation is
independent of API traffic, so context polling, presence APIs and other service
requests are not counted as page visits. Olé Olé therefore appears in La NASA
as a public surface using the same `public-surface.audience/v1` contract.

Owner-operated first enrollment (same existing installer):

    sudo python3 -B /srv/cogentia/repos/operium/scripts/ops/enable-living-book-audience.py nasa-public --apply

The installer resolves the declared profile, qualifies actual wildcard import
order, then adds a bounded Caddy profile and exact discovery/JSON routes. For
this first increment one exact-page enrollment per mixed vhost is supported;
multiple routes on the same host require an explicitly shared host-level map,
not conflicting log directives or duplicate sitemaps. This is a rolling
retained-log snapshot, not durable lifetime history. Missing and stale data
remain distinct from zero. No new resident process, no permission change to
existing services, no expansion of the public operational data perimeter.


## HTTP semantics qualification — RFC 9110 (2026-12-26)

The existing daily `health:public-web` job includes a bounded, independently
reported read-only profile from `profiles/public-web.json:http_semantics`.
The initial four representative targets are a static Living Book, a Corpus
article, the public NASA dashboard and the public John SPA entry. Each
check records its RFC 9110 section, normative level, state and small evidence
record. No response payload or raw request header is retained. The HTTP
qualification does not redefine the separate endpoint availability result.

Checks cover GET, HEAD and selected representation metadata (§9.3), validators
(§8.8), wildcard and entity-tag preconditions (§13.1), date revalidation,
a small byte range (§14.2, §15.3.7) and OPTIONS / Allow (§9.3.7, §15.5.6).
`pass`, `fail`, `gap`, `unsupported`, `not_applicable` and `inconclusive` are
separate states. Optional capabilities are not mandatory failures; a returned
206 must describe the range and a 405 must include Allow. Validator absence
is an optimization gap, not itself proof of a protocol violation. HEAD and
304 body measurement is client-visible, not a wire-level framing audit.
Only safe requests are issued, with a named synthetic user agent and bounded
body reads. No mutation methods, authentication probes or full RFC certification.

Native view: `/nasa/public-web`, JSON: `/nasa/public-web.json`, field
`http_semantics`. Existing on-demand refresh and scheduled publication are
reused. The initial qualification identified ignored preconditions on the
custom servers and missing Allow on John's public SPA; these are concrete
repair targets, not a conclusion about all their endpoints. Range support is
optional and can be improved independently. Historical audience categories
on category-only Caddy logs cannot yet separate these synthetic probes.


FBF follow-up: the selected public read representations use the shared
`cogentia/scripts/lib/http-representation.mjs` helper. The Corpus preserves
its existing content-derived ETags; NASA/Guide HTML and the John static SPA
now use the same evaluator. Preconditions run only after successful routing
and authorization, before sending the selected representation. Existing cache
policies remain unchanged. The John static fallback includes Allow on 405.
API mutation handlers and optional Range support are outside this repair.


The shared representation helper also supports a single byte range, including
open-ended and suffix ranges, bounded numeric parsing, 416 with complete length,
strong ETag If-Range, and priority of 304/412 over ranges. Unknown units,
malformed or multiple ranges are ignored; HEAD never transfers partial content.
No claim is made for date-based If-Range strength or multipart support.
The permanent profile additionally checks resumption, unsatisfiable ranges,
strong ETag distinction under compression (§8.8.3.3), and single-part 206 wire
length consistency (§15.3.7.1). On Fracta2 Caddy 2.6.2, dynamic compression
was observed preserving the uncompressed strong tag and compressing partial
responses while retaining the original Content-Range. The available Ubuntu
package is already current on that distribution. Qualification of a supported
newer Caddy version is a separate FBF deployment item; no unqualified binary
or edge configuration was installed. Use identity encoding for byte offsets
until the edge fix is qualified. The helper does not reduce origin-side reads
or rendering; it reduces transferred bytes.


### Caddy 2.11.9 candidate qualification (2026-12-26)

Official release: https://github.com/caddyserver/caddy/releases/tag/v2.11.9
(2026-11-05). Exact ARM64 Debian asset `caddy_2.11.9_linux_arm64.deb`,
SHA-256 `a226cafaddf2db7f392d232cecccc8b3bfaf8b2919f65d80e5e6aed15a97fe66`
from release metadata, verified before extraction. `scripts/ops/qualify-caddy-http.py`
is a read-only candidate comparison against the real Caddyfile and two
isolated fixtures (native static server and reverse proxy to the canonical
HTTP representation helper). It also exercises the existing book and
exact-page audience filters on separate loopback listeners. No fixture
or candidate is installed; temporary processes and data are removed.

Observed on both fixtures: 2.11.9 fixes the original distinct strong ETag
and compressed partial-range defects; the 206 body is exactly 2048 identity
bytes for the requested 2048-byte range, even when gzip is accepted. Identity
responses now have Vary: Accept-Encoding. The complete production Caddyfile
adapts (two HTTP servers, four logs), with deprecated `{args.N}` warnings;
the actual audience log and aggregate routes pass their scoped filter tests.
This is adaptation and fixture qualification, not a live configuration load.

Remaining upstream behavior: a gzip If-None-Match gets 304 with the identity
ETag rather than the gzip tag; If-Match with the current gzip tag gets 412;
If-Match with the identity tag can get a gzip 200. This is inconsistent with
representation-specific validators (§8.8.3.3, §13.1.1, §15.4.5). The permanent
observer now checks compressed revalidation and If-Match where distinct tags
are present. The fixture script exit code indicates the original regression
and audience/config gates only; the `compressed_preconditions_pass` field
explicitly retains the residual failure. Candidate upgrade is an incremental
improvement, not complete protocol conformance.

Package service unit diff: upstream adds ambient `CAP_NET_ADMIN` and removes
`LimitNPROC=512`. Fracta2's current caddy user already belongs to `www-data`,
so the upstream postinst group operation adds no membership here. Preserve
current effective service restrictions if the owner elects to deploy;
do not accept unrelated privilege expansion as part of this HTTP repair.
No package installation, service restart, or system configuration change
was made during qualification. Agent clients can use `Accept-Encoding: identity`
for byte ranges and strong representation-specific preconditions.


### Reassessment of inherited Caddy service settings (2026-12-26)

The Principal explicitly requested that inherited constraints be evaluated
against their current purpose, not mechanically retained in Super Agile mode.
This reassessment supersedes the earlier suggestion to preserve both service
settings unchanged. Neither setting originated in a FractaNet-specific policy.

* `LimitNPROC=512`: upstream removed it on 2024-02-09 in
  https://github.com/caddyserver/dist/pull/111, following the discussion
  https://github.com/caddyserver/dist/pull/108#issuecomment-1935300782.
  systemd recommends per-unit `TasksMax` rather than per-UID RLIMIT_NPROC.
  Fracta2 Caddy uses 11 tasks and already has effective TasksMax=13008.
  Do not reintroduce the arbitrary historical 512 or invent another local cap
  in the absence of a demonstrated need. Observe task use through existing ONA.
* `CAP_NET_ADMIN`: upstream added it on 2023-05-30 in
  https://github.com/caddyserver/dist/pull/98 to permit QUIC socket buffer
  force operations (see https://github.com/caddyserver/dist/issues/97).
  On Fracta2 both kernel maxima are already 4194304 bytes; unprivileged socket
  tests requesting 7340032 bytes returned 8388608 in both directions (Linux
  doubles socket buffer accounting). More importantly, the exact verified
  2.11.9 binary was run on an isolated loopback TLS listener with internal
  temporary CA, disabled trust installation, and no effective or ambient
  capabilities. Its actual UDP listener had rb=8388608 and tb=8388608;
  it advertised h3 and served HTTPS/2 200 without UDP buffer warnings.
  No QUIC transfer benchmark was performed (local curl lacks HTTP/3).
  No broader network-administration capability or host sysctl change is needed
  for the demonstrated buffer requirement. Retain only the capability needed
  for low port binding (`CAP_NET_BIND_SERVICE`, host threshold 1024).

Revised owner upgrade: use the already qualified and hash-pinned package,
with an explicit systemd drop-in containing `[Service]`, an empty
`AmbientCapabilities=`, and `AmbientCapabilities=CAP_NET_BIND_SERVICE`.
Do not set LimitNPROC; inherit the new upstream service default and existing
systemd TasksMax policy. Verify actual post-install capability, tasks quota,
UDP socket buffers, public endpoints and audience filters. The candidate
fixture was removed; production Caddy PID470320 and all live settings remain
unchanged. This is a reasoned purpose-preserving configuration choice, not a
blanket preservation of legacy settings or a blanket acceptance of defaults.


### Audience classification — first common increment (2026-12-26)

Caddy 2.11.9 provides `map` and `log_append`. The common
`audience-request-class.caddy` snippet maps User-Agent to fixed labels before
log persistence. It uses the same declared-agent vocabulary and precedence
as the Corpus observer (synthetic probe first, named crawler declarations,
other crawler, unclassified). Raw User-Agent, headers, IP and query remain
excluded. Labels are claims, not verified agent identity or human attribution.
The static book logs retain their existing resource scope; the exact public
page additionally observes HEAD, still excluding polling, private routes,
other hosts and discovery endpoints. Requires modern Caddy with log_append;
the legacy 2.6.2 is no longer the active edge version.

The existing five-minute reducer publishes a backwards-compatible optional
`traffic` object: total document-category requests, disjoint activities
(`get_complete` for GET 200, `get_partial` for GET 206, `get_not_modified` for
GET 304, `head` for HEAD of any status, `other` for remaining outcomes),
declared-agent totals and synthetic activities as a subset. Absent or invalid
legacy labels become `historical_unknown`, never assumed ordinary traffic.
The existing pages/PDF/EPUB counts remain unchanged. The native NASA view
projects only bounded known aggregate fields, and exposes the Corpus methods
already recorded in its source. These counts measure requests, not unique
people or reading completion; past skipped HEAD cannot be reconstructed.

Owner migration: `sudo python3 -B scripts/ops/upgrade-audience-classification.py --apply`
from the canonical Operium checkout (dry-run without --apply). It accepts only
the exact previously enrolled snippet bytes (or the current version), stages
all live imports for adaptation, updates only the two shared snippets and
common classifier, validates and reloads the existing Caddy service. Existing
logs, enrollment records, sites and access policies remain intact. No new
process or log store. Referrer classification and durable history are separate
increments; no inference about human vs autonomous/delegated agent from UA.
