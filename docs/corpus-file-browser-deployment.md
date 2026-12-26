---
title: Corpus File Browser — FractaNode deployment and operations
description: Operational runbook for deploying, verifying and maintaining the public Corpus HTTP surface on FractaNodes.
language: en
document_role: operational
document_kind: documentation
visibility: public
lifecycle_state: working
date: 2026-12-21
last_modified_at: 2026-12-21
canonical_url: https://github.com/JeanHuguesRobert/operium/blob/main/docs/corpus-file-browser-deployment.md
---

# Corpus File Browser — FractaNode deployment and operations

## Responsibility and topology

Cogentia defines [the public HTTP contract](https://github.com/JeanHuguesRobert/cogentia/blob/main/docs/corpus-portal.md), admission, semantic navigation, source identity and aggregate discovery evidence. Operium owns the deployment and its operational observations. The first instance is Fracta2; the contract is not tied to this node. There is no node federation or automatic replica routing yet.

Fracta2 profile:

- Public HTTPS: https://corpus.fractavolta.com/; DNS-only CNAME to fracta.fractavolta.com, managed in the fractavolta.com Cloudflare zone. The reserved address transferred to Fracta2 is documented in [public-IP cutover](fracta2-public-ip-cutover.md). Do not use the historical fracta2.fractavolta.com address as a substitute.
- Existing Caddy edge: [corpus.caddy](../templates/fracta2-public-edge/corpus.caddy), installed in /etc/caddy/fracta2-edge-https/. HTTP redirects to HTTPS; HTTPS proxies only to 127.0.0.1:8799. No new public port and no proxy to the privileged Cogentia daemon.
- [Service](../profiles/systemd/corpus-file-browser.service) runs Node as ubuntu from /srv/cogentia/repos/cogentia. The registry and published Git objects remain the sources. The public keyword search backend is loopback-only.
- [Attestation service](../profiles/systemd/corpus-public-origins-refresh.service) and [hourly timer](../profiles/systemd/corpus-public-origins-refresh.timer) use [atomic refresh](../scripts/ops/refresh-corpus-public-origins.sh). The default state directory is /var/lib/cogentia/state/public-corpus, owned by ubuntu; origins.json is the current evidence and discovery-counts.json the aggregate observation. No raw access log is needed for these counters.

## Configuration

The systemd units supply CORPUS_NODE_ID, CORPUS_PORT and CORPUS_PUBLIC_ORIGINS_FILE. An optional /etc/cogentia/corpus-file-browser.env may override them; do not copy credentials into versioned files.

| Variable | Meaning / default |
| --- | --- |
| CORPUS_NODE_ID | Node identity, fracta2 in the first deployment |
| CORPUS_PORT | Loopback port 8799 |
| CORPUS_PUBLIC_ORIGINS_FILE | Required fresh provider attestation; production path above |
| CORPUS_REGISTRY / COGENTIA_REGISTRY | Optional registry path override; canonical discovery otherwise |
| CORPUS_PUBLIC_ORIGINS_MAX_AGE_MS | Default 86400000 (24 hours) |
| CORPUS_PUBLIC_BASE_URL | HTTPS origin, required for sitemap; default corpus.fractavolta.com on fracta2 |
| CORPUS_PUBLIC_SEARCH_URL | Local Context Gateway origin, default http://127.0.0.1:8790 |
| CORPUS_DISCOVERY_STATE | Optional explicit aggregate state path; default beside origins.json on port 8799 |

The attestation refresh requires existing authorized GitHub CLI access for provider visibility checks. A failed refresh must not replace good evidence. Expired evidence fails closed. It verifies repository visibility; it does not fetch or publish corpus content. Existing Git convergence brings new published refs into the node. Never introduce a per-request upstream GitHub dependency.

## First installation / replay

Use the existing authorized owner context. The following installers are read-only by default and refuse conflicting existing units/configuration. On another FractaNode, explicitly adapt the profile, paths, origin and edge; the Fracta2 installer is not a generic fleet deployment command.

    cd /srv/cogentia/repos/operium
    bash scripts/ops/install-corpus-file-browser.sh
    sudo bash scripts/ops/install-corpus-file-browser.sh --apply
    curl -fsS http://127.0.0.1:8799/health

Only after a healthy loopback service, use the existing bounded Cloudflare provisioner (dry run first, existing authorized secret source; never print its credentials):

    node --env-file=/srv/cogentia/secrets/guide.env scripts/provision-kys-services-dns.mjs --site=corpus
    node --env-file=/srv/cogentia/secrets/guide.env scripts/provision-kys-services-dns.mjs --site=corpus --apply
    bash scripts/ops/install-corpus-public-edge.sh
    sudo bash scripts/ops/install-corpus-public-edge.sh --apply

The edge installer validates the full Caddy configuration, reloads it and tests HTTP redirect; if a newly installed fragment fails validation/reload/redirect it attempts rollback of that fragment only. TLS and ordinary public DNS are separate acceptance checks. Do not edit an unrelated Caddy site or create duplicate ingress. Replay an installer only if needed; a live healthy installation does not require rerunning it.

## Direct mutualized activation (Operium #87, Cogentia #388)

The Principal chose a direct transfer, not parallel activation, on 2026-12-26.
The current standalone and the embedded MCP host use the same HTTP runtime.
The one-time migration profile preserves the existing loopback port 8799,
public HTTPS origin, Caddy route, attestation timer and aggregate file.
Stop and disable the standalone service before starting the new writer; the
existing process termination handler flushes counters. No second active writer.

From the canonical Operium checkout, qualify the current Cogentia main using
its existing MCP release preflight, then run:

    bash scripts/ops/activate-embedded-corpus.sh
    sudo bash scripts/ops/activate-embedded-corpus.sh --apply

The apply step requires the existing owner's authorized systemd configuration
and stop/restart authority. It installs only the Corpus MCP drop-in, transfers
port ownership and verifies both loopback health endpoints, new MCP PID,
startup source and public HTTPS health. Failure remains observable for forward
repair; do not blindly repeat the cutover. No automatic parallel fallback.
After verification, subsequent code updates use the existing MCP convergence
route, not this migration script. Verify anonymous HTTP contract and counter
continuity before declaring completion. The standalone unit file is retained
as inactive historical configuration until its references are reconciled.
The first migration is not observed simply by publishing this profile.

## Routine update and verification

Before updating, inspect scoped worktree changes and verify the intended published source revision. Do not replace unrelated WIP. Ordinary document/ref changes are visible dynamically; code changes require an authorized service restart:

    sudo systemctl restart corpus-file-browser.service
    systemctl is-active corpus-file-browser.service corpus-public-origins-refresh.timer
    curl -fsS http://127.0.0.1:8799/health
    curl -fsS https://corpus.fractavolta.com/health
    curl -fsS https://corpus.fractavolta.com/robots.txt
    curl -fsSI https://corpus.fractavolta.com/llms.txt

Test HTTPS from an independent ordinary client using normal DNS, not only local curl or a forced IP. Check TLS hostname, HTTP redirect, HTML/Markdown/JSON parity, exact RAW SHA-256 against the admitted Git blob, private/unregistered paths returning generic 404, and public search. Use a labelled synthetic user agent (Corpus-RealityTest-Bot) where appropriate. The [functional contract](https://github.com/JeanHuguesRobert/cogentia/blob/main/docs/corpus-portal.md#http-contract) is the authoritative acceptance matrix. Public repository count can evolve; avoid treating twenty as a permanent requirement.

## Short-retention edge access log (#391)

The existing Caddy vhost uses the reusable `public_access_log` snippet to
record timestamp, HTTP method, host, path (without query), status, duration
and bytes. Request/response headers, client IP and port, TLS details and user
identity are removed from this access log. The path is not a trusted document
identifier: it can include an arbitrary requested path. Do not expose individual
edge records through NASA or a public route. The separate Corpus aggregate
counts only actually admitted document identifiers and keeps its existing
crawler/referral categories; these observations are complementary.

Caddy 2.6.2 creates the log file with mode 0644 even when `mode 0600` is supplied;
the directory is therefore owned by caddy with mode 0700. Rotation is configured
at 10 MiB, at most three rotated files and 72h for rotated files (not a strict
age limit on the active file). The edge log begins only after activation.

    bash scripts/ops/enable-corpus-access-log.sh
    sudo bash scripts/ops/enable-corpus-access-log.sh --apply

The owner-authorized apply changes only the known Corpus edge fragment,
validates/reloads the existing Caddy service and verifies a filtered live record.
Other publications can reuse the same snippet after explicit enrollment; no
site-wide logging change or new daemon is part of this migration.

## Observation and monitoring

The existing [public-web profile](../profiles/public-web.json) describes expected public endpoints. Test the source profile without replacing the full persisted scheduled report:

    cd /srv/cogentia/repos/operium
    node scripts/ops/check-public-web.mjs /srv/cogentia/repos/barons-Mariani/scripts/ops/living-book-publication-profiles.json --host corpus.fractavolta.com

The daily health:public-web ONA job consumes the profile of its installed release. Source-profile tests are not proof that the deployed job runs that profile. Inspect the active release and the actual report:

    systemctl show operium-node-agent -p WorkingDirectory --value
    node -e 'const r=require("/var/lib/cogentia/state/public-web/latest.json"); console.log(JSON.stringify({observed_at:r.observed_at,corpus:r.checks.filter(x=>x.url.includes("corpus.fractavolta.com"))},null,2))'

Use the existing [ONA deployment procedure](operium-node-agent-install.md) to converge the runtime; never edit an immutable release in place. The targeted checks currently cover redirect, root, health, robots, sitemap, concepts, books and search. Add additional acceptance probes through the normal profile review and deployment process.

Read the discovery aggregate locally:

    cd /srv/cogentia/repos/cogentia
    node scripts/corpus-file-browser.js --discovery-report

It is a 30-day rolling, owner-only daily aggregate, not a visitor database or verified crawler identity. The [weekly review contract](https://github.com/JeanHuguesRobert/cogentia/blob/main/docs/sunday-consolidation-master-plan.md#discoverability-review--planned-integration) describes the planned consumer; no new timer is enrolled by this document.

## Incident and recovery

- Loopback fails: inspect service status and scoped logs, e.g. journalctl -u corpus-file-browser -u corpus-public-origins-refresh --since today. Confirm published ref availability, registry admission and current attestation timestamp. Do not disable the admission gate to restore availability. Use the existing refresh unit with owner authorization if appropriate.
- Loopback succeeds, public HTTPS fails: compare the declared and installed Corpus edge fragment, authoritative and ordinary resolver responses and certificate. Negative DNS caching can differ by client. Do not edit hosts files or redirect to an older public IP to claim external availability.
- Search fails while browsing works: test the existing Context Gateway's public keyword surface; do not enable a private view as recovery.
- Source revision is good but runtime is old: use the normal scoped code handoff/restart. For a regression, prepare a reviewed corrective commit or owner-approved scoped rollback; preserve unrelated WIP. Re-run the acceptance checks. Do not reset the shared checkout destructively.
- Observation fails: document availability and aggregate-state error separately. Preserve prior evidence; missing counts are unknown, not zero. Do not reconstruct individuals.

## Dated reality checkpoint — 2026-12-21

At the documentation audit, HTTPS and loopback were operational, with twenty admitted repositories and a 51-URL sitemap; independent ThinkPad HTTPS and Chromium navigation tests had succeeded. The hourly refresh timer was active; origin evidence timestamp 06:32 UTC. The discovery observer was active after the 06:32 UTC restart; a durable report existed at 06:33 UTC (see functional contract for the measured snapshot).

The Operium source profile contains eight targeted checks, previously all passing. The installed ONA release was still 868ecbb1971d5b5b2f8e38c6ec488157138bf3b3; the persisted report at 04:13 UTC had zero Corpus probes. Runtime monitoring convergence remains pending. Search Console declaration is confirmed by the Principal; indexing is not yet verified.

Operational packet: [Operium #92](https://github.com/JeanHuguesRobert/operium/issues/92). Functional master: [Cogentia #382](https://github.com/JeanHuguesRobert/cogentia/issues/382); observatory [#391](https://github.com/JeanHuguesRobert/cogentia/issues/391); documentation [#392](https://github.com/JeanHuguesRobert/cogentia/issues/392).
