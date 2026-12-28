---
document_role: operational
document_kind: health-note
visibility: public
lifecycle_state: active
classification_source: cogentia.js
classification_version: '1'
classification_rule: explicit-metadata
classification_confidence: medium
license: CC BY-SA 4.0
affiliation: Institut Mariani / C.O.R.S.I.C.A., 1 cours Paoli, F-20250 Corte, Corsica
language: en
date: '2026-09-15'
update_policy: UP-DEFAULT-REVIEWED
status: current-with-historical-record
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


# Olé Olé public DNS health

## Current production state — 2026-12-28

`oleole.acorsica.org` has been migrated from the historical Netlify target to the Fracta2 public edge.

```text
oleole.acorsica.org.  CNAME  fracta.fractavolta.com.   DNS-only
```

Verified from Fracta2 after the cutover:

| Surface | State | Evidence |
| --- | --- | --- |
| Public DNS | **verified** | 1.1.1.1, 8.8.8.8 and the local resolver return `fracta.fractavolta.com.` |
| HTTPS | **LIVE_VERIFIED** | `https://oleole.acorsica.org/` → HTTP 200, served by Caddy |
| TLS | **LIVE_VERIFIED** | Let’s Encrypt certificate SAN includes `oleole.acorsica.org`, valid 2026-12-28 → 2027-03-28 |
| Frontend identity | **verified** | HTML title `Olé Olé`; public Fracta2 artifact |
| Presence API | **verified** | `/api/oleole/health` → HTTP 200, `runtime: fracta-preview` |
| Static asset | **verified** | public JS asset → HTTP 200 |

The production hostname no longer depends on Netlify. Netlify remains available as an auxiliary substrate for portability and compute experiments; the old Netlify CNAME/site is not the canonical path.

The Caddy route is currently loaded in the live Caddy configuration through Fracta2's admin API. A root-owned persistent Caddy fragment is versioned in Inseme at `apps/oleole/fracta/oleole.caddy.candidate`, with installer `apps/oleole/fracta/install-oleole-fracta2-edge.sh`.

## Historical observation — 2026-08-13

The external DNS zone for `acorsica.org` was historically updated with:

```text
oleole  300  IN  CNAME  jhn-baronsmariani-org.netlify.app.
```

The `oleole.acorsica.org` alias was historically assigned to the JHN Netlify site; this is no longer the production routing.

The historical Netlify site also had `oleole.baronsmariani.org` as an alias. This observation is retained only as historical provenance; it is not the current production routing.

## Historical Netlify health

| Surface | State | Evidence |
| --- | --- | --- |
| Historical DNS | recorded | Operator supplied the former Netlify CNAME shown above. |
| Authoritative DNS resolution | verified | 2026-08-13: `ns1.gandi.net` and `ns2.gandi.net` both returned the CNAME with TTL 300. |
| Recursive public DNS resolution | verified | 2026-08-13: workstation resolver returned the Netlify CNAME (TTL 104). |
| Netlify TLS | verified | 2026-08-13: HTTPS smoke requests returned HTTP 200 on both public aliases. |
| Olé Olé Edge API | verified | 2026-08-13 deploy `6a7deefc69a83aaaf789d08e`: `/api/oleole/health` returned HTTP 200 JSON on both aliases. |

## Next persistence check

After the protected root deployment installs the versioned Caddy fragment, re-run the HTTPS/API smoke and a Caddy restart check to verify that the vhost survives service restart.
