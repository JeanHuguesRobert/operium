---
title: DNS Provider Portability and Reversible Migration
author: unknown
description: A provider-neutral operational model for authoritative DNS, controlled migration, and verified return paths.
document_role: operational
document_kind: architecture-note
visibility: public
lifecycle_state: working
update_policy: UP-INFRASTRUCTURE-HEALTH
language: en
date: '2026-08-29'
last_modified_at: '2026-11-19'
related:
  - fractavolta-dns.md
  - fractanet-mesh.md
classification_source: cogentia.js
classification_version: '1'
classification_rule: explicit-metadata
classification_confidence: medium
license: CC BY-SA 4.0
affiliation: Institut Mariani / C.O.R.S.I.C.A., 1 cours Paoli, F-20250 Corte, Corsica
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


# DNS Provider Portability and Reversible Migration

## FractaNet DNS operations

| Operator question | Where to look |
|---|---|
| How does a node resolve a peer name inside the mesh? | [FractaNet mesh and MagicDNS](fractanet-mesh.md#tailnet-naming-observed-2026-07-04) |
| Who answers for a public domain, and which state do we expect? | [Public reconciliation profile](../profiles/dns-reconciliation.v1.json) and [live reconciliation](#read-only-public-reconciliation) |
| Which edge and origin serve a public name? | [Fracta2 service inventory and live audit](fracta2-public-hosts-reconciliation-2026-11-10.md#inventory-by-service-not-just-hostname) |
| Where do I make a public DNS or redirect change? | [Cloudflare from Fracta2](#preferred-cloudflare-configuration-route--fracta2-2026-12-16) and [provider-neutral change procedure](#provider-neutral-operations) |
| Where do I verify mail routing? | [Inbound mail forwarding verification](inbound-mail-forwarding-verification.md) |
| Where is the original Gandi zone inventory? | [Historical FractaVolta zone snapshot](fractavolta-dns.md) |

### Check public web services from Fracta2

Run from the Operium checkout with the adjacent Barons-Mariani checkout:

```sh
node scripts/ops/check-public-web.mjs
```

[The web profile](../profiles/public-web.json) records published book IDs,
public services, redirect destinations, sites awaiting publication and intentionally retired hostnames.
Book hostnames come from the Living Book publication profiles. Add a book ID
when deployment evidence confirms publication. The command keeps checking
published books even if a local vhost disappears.

The JSON output lists each expected and observed HTTP result, pending
publications and unclassified names found in the default Fracta2 Caddy
configuration paths. Caddy declarations are discovery evidence. This
command does not enumerate DNS zones or inspect authenticated browser
sessions. A nonzero exit indicates a failed published endpoint or a probe
execution error. Pending publications and unclassified names are listed
for review. Full scans also observe pending HTTPS roots independently of the
published checks, retaining the actual HTTP status or transport error in
`pending_observations`. A successful pending observation does not confirm
publication, and a failed pending observation does not alter the published
endpoint exit status. Intentionally retired names are listed separately, not
probed. NASA displays these categories together with the published-check
count; older reports without observations explicitly show pending names as
not probed. The inventory is not an exhaustive DNS-zone survey.
For Hosted Browser, public HTTP 401 verifies only the authentication edge.
A separate aggregate of enabled local registry listeners reuses the bounded
HTTPS observer; unavailable or unknown listeners are visible even when the
edge passes. No workspace identities, credentials, ports or authenticated
desktop evidence are published. A stopped workspace is unavailable, not an
automatic restart request; the public-endpoint denominator remains separate.

After a change, select one or more published hosts or exact URLs. Host
selection covers every configured protocol and path for that host. A
selected redirect also checks its expected destination.

```sh
node scripts/ops/check-public-web.mjs --host baronsmariani.org --host www.baronsmariani.org
node scripts/ops/check-public-web.mjs --url https://museum.baronsmariani.org/
```

On Fracta2, ONA registers `health:public-web` with a 24-hour interval.
The job writes `/var/lib/cogentia/state/public-web/latest.json` atomically
and logs failure and recovery transitions. The authenticated ONA portal
serves the report at `/nasa/public-web` and `/nasa/public-web.json`.
Targeted checks print JSON to stdout.

### Judgment handoff

The full report emits `judgment_needed` for unclassified Caddy hosts and
unconfirmed publication, with a stable key per hostname and a source when
available. A known prepared publication does not require qualification.
Endpoint failures remain probe results. On-demand scoped CLI checks do not
infer inventory-wide decisions.

Use the key to find or record one cognitive packet for the qualification
work. The report is an observation and does not create, commission or
dispatch that work. Packet creation and launch are independent. John
presents the question and evidence to the Principal and asks whether to
launch now, defer until an explicit condition, or leave the work pending.
Record any deferred condition with the packet. Its satisfaction makes the
work eligible for John's review and does not itself dispatch it.

### Publication and classification notes

These notes describe what is known about hosts outside the published
monitoring inventory. Update the profile when publication or retirement
is confirmed.

#### pertitellu-baronsmariani-org

Public HTTPS and exact Corte identity verified. On 2026-12-31, the common
Inseme Platform was activated on this host and the distinct national host.
The documentary landing remains available at `/archives` and the read-only
Git Wiki at `/wiki`. Public consultations and propositions APIs respond 200.
The public-web inventory checks the actual SPA, archives, Wiki, health,
identity and public catalogs. See [Operium #93](https://github.com/JeanHuguesRobert/operium/issues/93).

#### lepp-baronsmariani-org

Public DNS and HTTPS, the common Platform frontend and distinct national
identity verified on 2026-12-31. Corte's archives are not served here.
Consultations and propositions catalogs respond 200; no Corte proposition
is exposed through the national API. Civic write workflows are qualified
independently. See [Operium #93](https://github.com/JeanHuguesRobert/operium/issues/93).

#### autonomia-baronsmariani-org

Publication is unconfirmed in Operium. The name did not resolve during
the inventory survey. The [Autonomia dossier](https://github.com/JeanHuguesRobert/barons-Mariani/blob/main/research/autonomia.md)
identifies the underlying project.

#### rossignol-baronsmariani-org

Publication is unconfirmed in Operium. The name did not resolve during
the inventory survey. See the [Rossignol collection entry](https://github.com/JeanHuguesRobert/barons-Mariani/blob/main/musee-mariani/collections/rossignol.md)
for the underlying project.

#### rialzu-acorsica-org

Publication is unconfirmed in Operium. The name did not resolve during
the inventory survey. No deployment checkpoint has been established
for this hostname in the monitoring inventory.

#### cogentia-fractavolta-com

Fracta2 Caddy declares this hostname. Its Guide and MCP facade is
described in the [public edge deployment record](fracta2-public-hosts-reconciliation-2026-11-10.md#acceptance-criteria-after-privileged-install).
The monitoring profile checks the root redirect and the Guide health JSON, including the live daemon context API identity and positive health. The remote Cogentia peer watchdog uses the same Guide contract for independent network observation (Operium #90). HTTP 200 alone is insufficient.

#### cop-fractavolta-com

Fracta2 Caddy declares this hostname. The [public edge deployment record](fracta2-public-hosts-reconciliation-2026-11-10.md#acceptance-criteria-after-privileged-install)
lists `/cop/health` as its service check. The monitoring profile verifies the root redirect and the COP-specific JSON contract: ok, online status and cognitive packet protocol. No privileged daemon routes are exposed.

### Diagnose resolution and service reachability

For a mesh hostname, run `getent hosts <node-name>` on a Linux mesh client,
and use `tailscale status` to check peer visibility. For public names,
run the following from the Operium checkout. Replace the example zone and
host with the ones under investigation.

```sh
node bin/operium.js dns reconcile --manifest profiles/dns-reconciliation.v1.json
zone=baronsmariani.org
host=www.baronsmariani.org
dig @1.1.1.1 +short NS "$zone"
for ns in $(dig @1.1.1.1 +short NS "$zone"); do
  for rrtype in A AAAA CNAME; do
    dig @"$ns" +norecurse +noall +answer "$host" "$rrtype"
  done
done
dig +noall +answer "$host" A
for scheme in http https; do
  curl -sS -L --max-time 10 -o /dev/null \
    -w '%{http_code} redirects=%{num_redirects} final=%{url_effective}\n' \
    "$scheme://$host/"
done
```

Compare the configured target with authoritative answers and the node's
resolver. When the authority already serves the expected record and the
node still sees the previous answer, record its remaining TTL. For an
independent HTTPS probe, use `curl --resolve "$host:443:$ip"` with an IP
from the verified answer, keeping the hostname and TLS verification.
Repeat the ordinary request after cache expiry. For a redirect, check the
first response's `Location` and the final URL and status.

## Preferred Cloudflare configuration route — Fracta2 (2026-12-16)

Use the Cloudflare API from the authorized Fracta2 operator process first
for DNS and Single Redirect changes. Node.js and the Operium checkout are
already present. The existing provisioner can resolve the Cloudflare
credential inside the process from the JHN configuration vault when the
operator loads the local JHN runtime environment. Keep credential values in
the operator process and out of output and receipts.

Read-only DNS preflight on Fracta2, from the Operium checkout:

```sh
node --env-file=/srv/cogentia/secrets/guide.env \
  scripts/provision-kys-services-dns.mjs --site=museum
```

The provisioner covers its allowlisted DNS-only CNAMEs. For a Single Redirect,
use the Cloudflare Rulesets API from the same authorized operator context.
Read the exact zone, DNS records and phase entry point first. Reconcile only
the intended records and rule, then read them back and test the public URLs
over HTTP and HTTPS. Check both authoritative DNS servers and a public
resolver if the node resolver still serves earlier records. The ThinkPad
operator route remains available when the Fracta2 route is unavailable.

On 2026-12-16 Fracta2 authenticated directly to Cloudflare and verified that
the Museum CNAME matched the expected record. In invocation
`43e8520f-d9ff-4e6e-aa56-35b03add672b`, the provider accepted a DNS record
PATCH and a Single Redirect rule PATCH using their current values. Provider
read-back confirmed identical DNS and rule settings, with ruleset version 1
retained. This exercised both write endpoints without changing the configured
behavior.

The active rule **Forward Barons Mariani to the Museum** redirects
`baronsmariani.org` and `www.baronsmariani.org` to
`https://museum.baronsmariani.org/` with HTTP 302. Both Cloudflare
authoritative servers and public resolvers returned proxied addresses.
Invocation `9d0b9152-9bd0-4abb-84cc-ae2d8b975b06` used those addresses
to verify both hosts over HTTP and HTTPS, each reaching the Museum in one
redirect with a final HTTP 200. At that time the Fracta2 default resolver
still cached the old Gandi records with about 104 minutes of TTL remaining.

On 2026-12-17 at 08:43 CET, invocation
`1f4a762e-d0f7-4ce6-8f1b-5c950272232a` confirmed that the default
Fracta2 resolver now returned Cloudflare addresses for both names. All
four ordinary HTTP and HTTPS probes reached the Museum in a single redirect
with a final HTTP 200.


### Update an existing Cloudflare redirect from Fracta2

The example below previews a destination change for **Forward Barons Mariani
to the Museum**. It checks the current destination before preparing a
single-rule PATCH and carries forward the existing matching expression,
status, query handling and rule order. Use the existing destination as
both values for a read-only connectivity check. For an authorized change,
set the two values to the observed and intended URLs, review the preview,
then change `REDIRECT_APPLY=0` to `REDIRECT_APPLY=1` and rerun. Keep the
observed URL for a possible return operation.

```sh
REDIRECT_CURRENT=https://museum.baronsmariani.org/ \
REDIRECT_TARGET=https://museum.baronsmariani.org/ \
REDIRECT_APPLY=0 node --env-file=/srv/cogentia/secrets/guide.env --input-type=module - <<'JS'
const { SUPABASE_URL, VITE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: key,
  REDIRECT_CURRENT, REDIRECT_TARGET, REDIRECT_APPLY } = process.env
const vault = new URL(SUPABASE_URL || VITE_SUPABASE_URL)
if (vault.origin !== 'https://ndiysuhzmztatpxbkezn.supabase.co' || !key)
  throw Error('Expected the JHN runtime configuration')
const keys = 'cloudflare_api_token,cloudflare_api_key,cloudflare_email'
const response = await fetch(vault.origin + '/rest/v1/instance_config?select=key,value&key=in.(' + keys + ')', {
  headers: { apikey: key, Authorization: 'Bearer ' + key },
  signal: AbortSignal.timeout(12000),
})
if (!response.ok) throw Error('JHN vault HTTP ' + response.status)
const credentials = Object.fromEntries((await response.json()).map(row => [row.key, row.value]))
const token = credentials.cloudflare_api_token || credentials.cloudflare_api_key
if (!token) throw Error('Cloudflare credential missing')
const headers = !credentials.cloudflare_api_token && credentials.cloudflare_email
  ? { 'X-Auth-Email': credentials.cloudflare_email, 'X-Auth-Key': token }
  : { Authorization: 'Bearer ' + token }

async function cf(path, method = 'GET', body) {
  const res = await fetch('https://api.cloudflare.com/client/v4' + path, {
    method, headers: { ...headers, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(12000),
  })
  const data = await res.json()
  if (!res.ok || !data.success) throw Error('Cloudflare HTTP ' + res.status)
  return data.result
}

if (new URL(REDIRECT_TARGET).protocol !== 'https:') throw Error('Expected an HTTPS target')
if (!['0', '1'].includes(REDIRECT_APPLY)) throw Error('Expected REDIRECT_APPLY=0 or 1')
const zones = await cf('/zones?name=baronsmariani.org&status=active')
if (zones.length !== 1 || zones[0].name !== 'baronsmariani.org') throw Error('Unexpected zone')
const zone = '/zones/' + zones[0].id
const entry = zone + '/rulesets/phases/http_request_dynamic_redirect/entrypoint'
const ruleset = await cf(entry)
const rule = ruleset.rules.find(item => item.id === '37eaf7a3d2804580b342a3ba034022c4')
if (!rule?.enabled || rule.action !== 'redirect' ||
    rule.expression !== '(http.host in {"baronsmariani.org" "www.baronsmariani.org"})' ||
    rule.action_parameters?.from_value?.target_url?.value !== REDIRECT_CURRENT)
  throw Error('Redirect changed since the expected state')
const { action, action_parameters, expression, description, enabled, ref } = rule
action_parameters.from_value.target_url.value = REDIRECT_TARGET
console.log(JSON.stringify({ rule: description, current: REDIRECT_CURRENT,
  target: REDIRECT_TARGET, apply: REDIRECT_APPLY === '1' }))
if (REDIRECT_APPLY === '1' && REDIRECT_TARGET !== REDIRECT_CURRENT) {
  await cf(zone + '/rulesets/' + ruleset.id + '/rules/' + rule.id, 'PATCH',
    { action, action_parameters, expression, description, enabled, ref })
  const result = (await cf(entry)).rules.find(item => item.id === rule.id)
  if (result?.action_parameters?.from_value?.target_url?.value !== REDIRECT_TARGET)
    throw Error('Redirect read-back mismatch')
  console.log('Redirect target verified by provider read-back')
}
JS
```

After an update, check the first response and then follow it over HTTP and
HTTPS for both names. To restore the previous destination, use the same
procedure with the current and target URLs reversed. For initial rule
creation, use Cloudflare's [Single Redirect API procedure](https://developers.cloudflare.com/rules/url-forwarding/single-redirects/create-api/).

## FractaVolta public delegation reconciliation — 2026-12-17

Cloudflare and Google public resolvers both returned
`josephine.ns.cloudflare.com` and `viddy.ns.cloudflare.com` as nameservers
for `fractavolta.com`. Both nameservers answered authoritatively for the
zone. The apex MX records still point to Gandi
(`10 spool.mail.gandi.net`, `50 fb.mail.gandi.net`). The
[reconciliation profile](../profiles/dns-reconciliation.v1.json) now marks
Cloudflare DNS as active and keeps the November staging checkpoint as history.
The delegation check does not date the cutover or verify record parity,
mail delivery, registrar account state, or rollback readiness.

The November cutover plan below is historical for this domain. Any future
mail change starts from the current Cloudflare zone and a fresh authenticated
inventory of the forwarding rules.

## 3Code-triggered email migration resumption — 2026-11-19

**Principal direction:** create the inbound alias
`3code@acorsica.org` for the first C.O.R.S.I.C.A. 3Code registrar,
and take the opportunity to finish moving the *active* Gandi
inbound forwarding aliases to Cloudflare. This extends the existing
[Operium #37](https://github.com/JeanHuguesRobert/operium/issues/37)
Cognitive Packet; it does not authorize renewal or restoration of the
abandoned `lepp.fr` domain.

**Live evidence (2026-11-19, from Fracta2 public DNS, two
authoritative nameservers per zone):**

| Domain | Live authoritative nameservers | Live inbound apex MX | Historical provider-side forwarding state, NOT reverified |
| --- | --- | --- | --- |
| `acorsica.org` | Cloudflare | Gandi `spool.mail.gandi.net`, `fb.mail.gandi.net` | Eight Gandi aliases in 2026-11-13 profile; exact local parts and destinations require fresh authenticated export. New `3code` alias is **requested, not created**. |
| `baronsmariani.org` | Cloudflare | Three `route*.mx.cloudflare.net` | Sixteen Cloudflare forwarding rules reported in 2026-10-06 snapshot; fresh authenticated comparison still required. |
| `fractavolta.com` | Gandi | Gandi `spool.mail.gandi.net`, `fb.mail.gandi.net` | Ten Gandi aliases in 2026-11-13 verified checkpoint, but only one corresponding Cloudflare rule then existed; the zone was `pending` and Email Routing unconfigured. |

Live public DNS and HTTPS reconciliation on 2026-11-19 found expected
nameserver assignments for all three domains, with HTTPS 200 for
`acorsica.org`, `fractavolta.com`, `www.fractavolta.com`; the
`baronsmariani.org` apex HTTPS check still failed. That web issue is
separate from the verified Cloudflare MX ingress. A public MX query
**cannot** enumerate per-address routes, verify destinations or prove
delivery.

**Operator plan, before any DNS or mail write:**

1. Re-read **authenticated** Gandi forwarding aliases and destinations
   for `acorsica.org` and `fractavolta.com`, Cloudflare enabled
   forwarding rules and verified destinations for all three zones, and
   zone DNS record sets. Never reconstruct aliases from the role
   template alone or expose a physical forwarding destination publicly.
2. For `acorsica.org`: stage the exact existing Gandi alias mapping,
   **plus** `3code@acorsica.org`, as Cloudflare rules pointing to
   verified destination(s). The new 3Code route and all retained legacy
   routes must be enabled and checked, with catch-all disabled.
   Because its current Gandi root MX conflict with Cloudflare Email
   Routing onboarding, the public MX replacement is a separate
   impact-bearing cutover after a complete rule/destination review.
   Preserve any legitimate Gandi outbound SPF authorization and DKIM.
3. For `fractavolta.com`: resume the already staged 40/40 Cloudflare
   DNS parity checkpoint and nine missing forwards **only through a
   current authorized provider path**. The previous batch was blocked
   by safety controls; do not silently retry via an alternate shell.
   Verify the exact ten routes, Cloudflare Email Routing and root
   MX/SPF/DKIM before separately reviewing the Gandi **nameserver**
   cutover. Preserve `mail.fractavolta.com` Stalwart MX untouched.
4. `baronsmariani.org` is **not** a Gandi mail migration target:
   reconcile existing Cloudflare rule parity, verified destinations
   and the independent HTTPS incident instead of re-creating or
   replacing its working MX.
5. Keep old Gandi forwarding configurations during MX cache expiry.
   Test receipt using an independently sent message **only when
   specifically authorized for that individual send**. Verify original
   recipient headers and the trusted adapter's interpretation before
   enabling 3Code `CAMPAIGNS_INBOX`. Without such evidence keep
   registrar registration email confirmation disabled.
6. Capture provider-side read-back receipts, updated provider-neutral
   profiles, and rollback/failure handling under Operium #37. Do not
   call the migration completed on DNS visibility alone.

**Execution checkpoint:** the present pass had read-only public DNS,
Cognitive Packet and profile access. It did **not** establish an
authenticated Gandi/Cloudflare provider session to inspect current
private rules or destinations. No forwarding rule, MX, NS, SPF, alias
or mailbox was created, deleted or changed; no email was sent.

---


## Email ingress reconciliation — 2026-11-18 (authoritative DNS)

This read-only snapshot corrects any assumption that Cloudflare already
forwards all inbound mail for every domain. The authoritative nameservers
and live MX records were queried from Fracta2 and checked directly against
both authoritative Cloudflare nameservers for the two Cloudflare zones.
Cloudflare Email Routing requires Cloudflare routing MX records to handle
incoming mail for a domain.

| Domain | Authoritative DNS | Public apex MX | Observed conclusion |
| --- | --- | --- | --- |
| baronsmariani.org | viddy.ns.cloudflare.com and josephine.ns.cloudflare.com | route1.mx.cloudflare.net, route2.mx.cloudflare.net, route3.mx.cloudflare.net | Cloudflare is the current MX receiver. Individual rules and actual onward delivery are not verified by MX alone. |
| acorsica.org | The same Cloudflare nameservers | spool.mail.gandi.net, fb.mail.gandi.net | Cloudflare manages authoritative DNS, but root-domain incoming MX still targets Gandi, not Cloudflare Email Routing. |
| fractavolta.com | Gandi nameservers | spool.mail.gandi.net, fb.mail.gandi.net | Gandi remains authoritative DNS and the public mail receiver at this observation. |

Independent public SPF records corroborate the ingress split:
baronsmariani.org publishes the Cloudflare Email Routing SPF include and
the Cloudflare routing DKIM selector, while acorsica.org and
fractavolta.com publish Gandi mail SPF includes. These DNS indicators
do not themselves prove that every forwarding address or destination works.

The independent MX for mail.fractavolta.com points to itself; this does not
change the apex mail picture. services.acorsica.org is a web hostname, not
an independently verified receiving mailbox.

Interpretation: the owner's intended Cloudflare forwarding architecture
is partially visible at baronsmariani.org, but the assertion that all
forwarding is already on Cloudflare is not supported for the above domains.
Cloudflare forwarding rules might exist but cannot receive apex email
while the public MX still sends mail to Gandi, without some additional
explicit delivery mechanism.

Not inspected: authenticated Cloudflare Email Routing configuration,
forwarding rules, catch-all settings, verified destinations, Gandi aliases,
or actual delivered-mail receipts. Do not assume that 3code@acorsica.org
exists or that an inbound-mail registration challenge is deliverable;
first verify the receiving alias, its provider, and the complete path.

No configuration changes were performed: DNS, MX, Cloudflare/Gandi
settings, identities, destination mailboxes and messages are unchanged.
This observation is not a completed migration certificate and does not
supersede the dated 2026-11-13 fractavolta.com migration gate below.

Provider reference:
https://developers.cloudflare.com/email-service/configuration/domains/

---

## Current implementation checkpoint — 2026-11-13

**Do not execute a nameserver cutover based on the dated 2026-08-30 evidence below.** The authoritative, sanitized operational checkpoint is [Operium #37 (2026-11-13)](https://github.com/JeanHuguesRobert/operium/issues/37#issuecomment-6840908382); the structured public status is [dns-reconciliation.v1.json](../profiles/dns-reconciliation.v1.json).

As verified using the owner's authorized provider APIs on 2026-11-13:

- Gandi remains the live DNS provider and registrar for `fractavolta.com`; the current export has **43 RRsets / 47 DNS values**.
- Gandi forwards **10** explicit addresses to the same external operator-controlled recipient. The recipient is already verified in Cloudflare; its physical address remains outside the public Corpus.
- A **new Cloudflare zone, pending**, has been created with the same Cloudflare-assigned nameservers as `acorsica.org` and `baronsmariani.org`. **40 eligible DNS records were staged**, with exact key/value parity (40/40), no proxies. The two old root Gandi MX records and five legacy Gandi client-discovery SRV records were intentionally excluded; the independent `mail.fractavolta.com` MX was retained.
- Exactly **one of ten** explicit Cloudflare forwarding rules is present; Email Routing is **disabled / unconfigured**, and its root MX/SPF/DKIM transition is not finished. A batch attempt for the remaining rules was blocked and an independent check confirmed that no additional rules had been created.
- **No live Gandi nameserver change, apex MX change, registrar transfer or external mail send occurred.** Preserve the live working configuration until all ten rules, Email Routing activation, DNS parity and subsequent delivery/HTTPS verification have passed their own gates.

The August evidence below is retained as **historical evidence**, not a current readiness certificate. Cold resumes must re-read live provider state before any new effect; no blocked operation may be retried blindly.

## Purpose

Authoritative DNS is an operational dependency, not merely a registrar
setting. This note defines how Operium records and governs that dependency
when a domain moves between DNS providers.

The objective is not provider avoidance. It is a **chosen, observable, and
reversible dependency**: a provider may add edge, security, and automation
capabilities while the domain owner retains a tested route to export, compare,
and return.

## Boundary

This capability applies independently to each domain:

```text
registrar
  != authoritative DNS provider
  != edge/security provider
  != origin host
```

Secrets, API-token values, browser profiles, and end-user identities are never
stored in this repository. Operium records only provider names, secret
references, observed state, and verification evidence.

## Domain control record

For every managed domain, maintain a control record with these fields:

| Field | Meaning |
|---|---|
| Registrar | Contractual holder and nameserver-change authority. |
| Active authoritative DNS | Provider currently answering public DNS. |
| Standby DNS | A provider with an exportable, verified return path. |
| Edge mode | DNS-only, reverse proxy, or tunnel-backed public edge. |
| Desired zone | Versioned, non-secret declaration of intended records. |
| Provider snapshots | Dated, provider-native recovery evidence. |
| Migration state | `source`, `mirror-verified`, `pending`, `active`, `returning`, or `failed`. |
| DNSSEC state | Explicitly recorded before a nameserver transition. |

## Provider-neutral operations

Every adapter must support the same operational ladder:

```text
export -> normalize -> diff -> dry-run -> apply -> resolve -> service-verify
                                      \-> snapshot -> return-verify
```

`apply` is an explicit, human-authorized action. A successful API response is
not sufficient evidence: public authoritative answers and each dependent
service must be checked after propagation.

## Current providers

### Gandi LiveDNS

Gandi LiveDNS is a viable authoritative-DNS and return-path adapter. Its v5
API accepts scoped personal access tokens and supports record operations and
snapshots. As observed on 2026-08-29, `fractavolta.com` was still served by
Gandi LiveDNS and its domain settings reported automatic snapshots enabled.

### Cloudflare

Cloudflare is a candidate edge-oriented authoritative-DNS adapter. Its API
can manage zones and records, and its wider platform can later provide a
tunnel-backed public edge and authenticated browser access. These are optional
capabilities; DNS migration must remain valid with all records set to DNS-only.

On 2026-08-29, the Cloudflare zone for `fractavolta.com` was created in
`pending` state. Pending state does not alter public DNS; activation requires
an explicit nameserver change at the registrar after the mirrored zone has
been verified.

## `fractavolta.com` mirror evidence — 2026-08-30

The Gandi source export contained 38 RRsets and 42 individual record values:
six A, 26 CNAME, three MX, five SRV and two TXT values. All source TTL values
were compatible with Cloudflare (300 or 10,800 seconds).

The initial pending Cloudflare zone contained 40 DNS-only records: six A, 26
CNAME, three MX, three SRV and two TXT. No Cloudflare record was proxied. This
did not alter the public authoritative answers while Gandi nameservers remained
active.

Two Gandi SRV values intentionally use the DNS root target `.` to denote a
disabled service. Cloudflare's record API rejects that target because it
requires a hostname. They were deliberately not substituted, omitted silently,
or redirected. The zone is therefore **not mirror-verified** and its
nameservers must not yet be changed.

## Intentional mail profile — 2026-08-30

The intended mail capability is inbound forwarding only. Gandi currently has
no mailbox for this domain and forwards `contact`, `info`, `jhr`, and `john`
to one operator-owned external mailbox. The `john` address was added on
2026-08-30 to preserve a distinct intent-bearing entry point.

IMAP, POP3 and SMTP client auto-discovery is outside that intended capability.
The three representable SRV records were removed from the pending Cloudflare
zone; the two root-target SRV records remain deliberately unrepresented. The
pending zone now has 37 DNS-only records (six A, 26 CNAME, three MX and two
TXT), with no SRV records.

This is an intended configuration decision, not evidence that Cloudflare Email
Routing is active. Before any nameserver transition, Cloudflare Email Routing
must be onboarded, the external destination verified, and explicit rules for
all four local parts created. That onboarding will replace the incoming-mail MX
and associated authentication records; it must be reviewed as a mail-provider
transition, not treated as a passive DNS mirror.

## `fractavolta.com` migration gate

Before replacing Gandi nameservers with the Cloudflare-assigned nameservers:

1. Export the current Gandi LiveDNS zone using its authenticated API.
2. Normalize and compare it with the Cloudflare zone.
3. Preserve apex GitHub Pages records, the `mail` subdomain, origin records,
   and all application CNAMEs. Record current mail MX/DKIM/SPF evidence, then
   choose and validate the intended incoming-mail provider explicitly.
4. Keep imported Cloudflare records DNS-only for the first activation.
5. Record DNSSEC status and do not enable or transfer it implicitly.
6. Verify public DNS answers and dependent HTTPS/mail services before any
   Cloudflare proxy, Tunnel, Access, or origin-firewall change.

The return path is equally explicit: export Cloudflare, reconcile the Gandi
zone, verify the Gandi snapshot, change nameservers back at the registrar, and
verify public answers and services again.

## Acceptance evidence

A domain migration is complete only when Operium has dated evidence for:

- source and target zone exports;
- a zero-unexplained-difference comparison;
- registrar nameservers matching the intended provider;
- authoritative DNS responses from the new provider;
- apex, mail, and declared application-host checks;
- the provider-native snapshot or equivalent rollback artifact;
- the tested return procedure and its remaining assumptions.

## La Nasa projection

La Nasa may show a small, observer-local DNS configuration projection beside
the fleet view. It is an awareness surface, not a DNS control plane and not a
provider API client.

The ONA portal reads only an operator-written, public snapshot at
`ONA_NASA_DNS_STATUS_JSON` (default:
`<ops-state>/nasa-cache/dns-status.json`). The snapshot contains a dated,
sanitized state such as:

```json
{
  "schema": "operium.nasa.dns-view.v1",
  "observed_at": "2026-08-29T12:00:00Z",
  "source": { "kind": "operator-snapshot", "reference": "dns export/diff evidence" },
  "domains": [{
    "domain": "example.net",
    "migration_state": "pending",
    "registrar": "Example Registrar",
    "active_authoritative_dns": "Source DNS",
    "standby_dns": "Target DNS",
    "edge_mode": "dns-only",
    "dnssec_state": "not_observed"
  }]
}
```

The portal exposes the same projection in `/nasa/fleet` and `/status.json`.
When the file is absent or malformed, it explicitly reports
`no_public_snapshot` or `invalid_public_snapshot`; it never fills a missing
state from credentials or provider assumptions. The permitted fields exclude
record contents, tokens, account identifiers, origin IP addresses, browser
profiles, and end-user identities.

Writing or refreshing this snapshot stays outside La Nasa. It follows the
read-only export/normalize/diff workflow, preserving the distinction between
observed provider state and intended evolution.

## Read-only public reconciliation

The first implementation is deliberately credential-free and cannot mutate a
provider. `profiles/dns-reconciliation.v1.json` is the public, dated control
record for the four initial domains. It retains no mailbox destinations,
provider identifiers, tokens, or record contents.

```bash
operium dns reconcile --manifest profiles/dns-reconciliation.v1.json
```

It queries the public nameserver delegation through Cloudflare and Google
resolvers, checks the expected provider suffix, and makes HTTPS `HEAD` checks
for the declared public surfaces. Its structured result separates observed
answers, detected drift, and resolver uncertainty. It does not prove private
provider configuration, forwarding-rule contents, Cloudflare-zone readiness,
or mail delivery; those remain dated operator evidence.

Public resolver and HTTPS checks, together with dated operator evidence for
private mail and pending-zone state, are sufficient for this capability.
Provider-API read adapters are intentionally out of scope: they add convenience,
not an operational capability needed for a safe DNS change.
Write/apply commands remain separate, explicitly human-authorized actions.
