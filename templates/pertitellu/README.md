---
title: Pertitellu Corte / LePP Fracta Preview
author: Jean Hugues Noël Robert, baron Mariani
affiliation: Institut Mariani / C.O.R.S.I.C.A., 1 cours Paoli, F-20250 Corte, Corsica
date: '2026-09-15'
last_modified_at: '2026-12-29'
version: '0.1'
status: working-paper
license: CC BY-SA 4.0
language: fr
document_role: template
update_policy: UP-DEFAULT-REVIEWED
provenance:
  origin_type: repository
  origin_repository: unknown
  origin_ref: unknown
  origin_date: '2026-09-15'
  derived_from: []
review:
  status: unreviewed
  reviewed_by: []
---

# Pertitellu Corte / LePP Fracta Preview

## État effectif — 31 décembre 2026, 11:40 UTC

La Platform Vivante commune est publiée sur les deux origines HTTPS,
avec identités distinctes. Le fragment effectivement chargé est
`Caddyfile.civic-platform-https.fragment` (SHA-256
`18cb680f892417e2ac373e73d0036b3baf84585a7eb0d3a2f07b2a7a690b4229`).
La bascule a été exécutée par le chemin Super canonique, sous mandat v15,
et vérifiée en HTTPS. Le worker ONA civique existant converge le backend
et le bundle commun depuis `main`. Les catalogues publics consultations et
propositions fonctionnent ; le portefeuille reste indisponible (503).
Les archives Corte (41 PDF) sont à `/archives`, le Wiki Git reste à `/wiki` ;
le domaine national ne sert pas les archives de Corte. Les anciennes étapes
preview ci-dessous sont historiques, ne pas les réexécuter. Voir #93.

## Actualisation du 29 décembre 2026

Le service commun utilise Node (le runtime Fracta2 disponible), depuis le
checkout canonique Inseme. Il ne charge plus le fichier .env ni de clé
administrateur ; il lit uniquement l'URL et la clé publique du projet
mutualisé. L'identité de chaque domaine est résolue dans l'annuaire
effectif. Le Petit Parti national et U Pertitellu cortenais sont distincts.
Le service écoute en boucle locale, port 8893, et exige le Host exact.

L'adaptateur fournit `/api/instance` et un health qui distingue
`identity_ready` de `backend_ready` (false tant que les fonctions civiques
ne sont pas raccordées). Le service systemd est installé depuis le 29 décembre ; les instructions de
preview Fracta ci-dessous sont historiques. Source et qualification : [Inseme #59](https://github.com/JeanHuguesRobert/inseme/issues/59).


## Civic edge integration — 29 December 2026 (Operium #93)

The national DNS-only CNAME `lepp.baronsmariani.org` to
`fracta.fractavolta.com` has been created and verified through Cloudflare
(provider read-back plus both authoritative and two independent public
resolvers). It is distinct from the existing Corte hostname. Trusted HTTPS is now verified on both hosts.

The exact two HTTP and HTTPS vhosts are now defined in
`Caddyfile.civic-http.fragment` and `Caddyfile.civic-https.fragment`. The
shared loopback Node service preserves the original Host. Only its health,
identity, and Wiki routes are connected; the existing static documentary
landing retains its 41 PDF links and links to the Wiki. The national
landing identifies the distinct instance and links to its identity and
health, but does not publish Corte's Wiki or claim national civic functions.
The existing `2038.baronsmariani.org` Living Book and other vhosts are not
changed. `backend_ready:false` describes the unfinished interactive backend.

The updated landing is generated from the Inseme source (commit ad9fda0
and its successors) with `build-pertitellu-preview.js --documentary-only`.
An isolated real Caddy/Node/registry/Git integration test passed 20 HTTP
checks, and the complete live Caddy import graph adapted successfully with
the two candidate fragments. The Principal installed the service and reloaded Caddy on 29 December 2026.
Independent public verification passed on both hosts; the deployed edge
fragments match the versioned templates byte for byte. The service is
active and enabled, with zero observed restarts. The active landing SHA-256
is `0130034cb81857a4c8645eb4ea3531ef6572c88af3479b9d7036ef07b7e912b2`.
The Principal reported source `6589fd5fe1027738e351dba3c3709f76005ab239`
at activation; the checkout matched at independent observation.

Historical initial installation used a node-owner operation: the existing protected
service-deploy broker has no descriptor for this service, and the normal
agent executor cannot write the systemd or Caddy directories. The Principal executed the
prepared `owner-activate-civic-preview.sh` batch, with the candidate directory
and verified manifest SHA-256 recorded in #93, rather than a new privilege
channel. It validates the current edge, starts the fixed unprivileged unit,
checks both identity bindings and Wiki isolation, installs only the two
civic fragments and generated landing, reloads Caddy, and tests public TLS,
Wiki and neighboring vhosts. The exact owner invocation and verification
receipt are recorded in #93. Do not rerun the initial activation batch
for ordinary mainline changes. Subsequent code convergence must use the existing
ONA / Operium #87 path; no parallel scheduler is introduced.

### Historical Fracta preview documentation

Ce modèle expose une version de prévisualisation (preview) pour l'instance collective
civique **`pertitellu-corte` (LePP / Corte)** à l'adresse :
`https://fracta.fractavolta.com/pertitellu/`.

## Architecture d'exploitation

1. **Serveur API / Health** :
   - Service Deno léger `pertitellu-fracta-preview.service` (port `8893`).
   - Endpoint de santé : `/health` ou `/api/health`.

2. **Ingress Caddy** :
   - Fragment `Caddyfile.fracta-preview.fragment` à insérer dans le bloc de site `fracta.fractavolta.com`.
   - Les requêtes sous `/pertitellu/*` sont servies depuis `/srv/pertitellu/fracta-preview/current`.
   - Les appels API sous `/api/pertitellu/*` et `/api/health` sont relayés vers `127.0.0.1:8893`.

3. **Génération du bundle statique** :
   ```bash
   pnpm --filter platform run build:pertitellu:preview
   ```

4. **Secrets et Vault** :
   - Aucun secret applicatif n'est committé dans Git.
   - Les clés et paramètres d'instance sont résolus depuis `instance_config` (Vault Supabase).

## Living Platform — 31 December direction

`python3 -B scripts/ops/prepare-civic-frontend.py` prepares a single common
SPA from an exact published Inseme `main` archive. The offline frozen pnpm
installation and build are isolated from the working checkout and its local
configuration. Only `index.html`, compiled assets and the two public images
are projected into an immutable-by-convention content-addressed candidate under
`/srv/cogentia/releases/civic-frontend/`; no legacy public documentation tree,
source maps, or local env files are copied. The candidate manifest hashes all
projected files. Preparation does not set `current` or change the edge.

`Caddyfile.civic-platform-https.fragment` is the proposed replacement for the
installed preview fragment. Both exact origins use the same release pointer;
identity and health stay on the existing loopback service. Unopened APIs
remain 503. Corte keeps its 41-document landing at `/archives` and its existing
read-only `/wiki`; the national host cannot fetch those archives. The SPA will
provide its own situated navigation, feature availability and profile route
(#59), including a link to the retained Corte archives. The existing HTTP
redirect fragment is unchanged. Use the existing owner edge activation route for the one-time transition to
the common SPA. On 31 December the Principal explicitly removed the global
preview regime: the current mainline frontend is deployed by default, while
individual unavailable features report their actual status. A presentation
defect is a forward-repair task, not a reason to block unrelated qualified
routes. Keep situated data/authority boundaries. Subsequent frontend
convergence uses #87/#93 and the atomic pointer, not a second scheduler.
The identity endpoint reports identity health and source revision; it is not
a global frontend/backend readiness gate. Historical preview receipts above
are evidence of the preceding deployment, not current activation criteria.

`PLAYWRIGHT_MODULE=<installed playwright module> node scripts/ops/verify-civic-frontend.mjs <candidate release>`
checks every manifest hash and probes the real application in Chromium on both
exact hostnames, using the existing public identity API and public registry.
It blocks unsolicited non-GET traffic and unsituated legacy civic-table reads,
checks situated identity, home availability and the personal profile route.
`--live` performs the same read-only UI smoke after activation. It intentionally
blocks realtime, so the connection indicator is not part of this check. This
is not an acceptance test of every interactive civic workflow.

### 31 December — Platform Vivante

The Principal removed the global identity-preview regime. Presentation
findings in the Chromium smoke are reported independently, not promotion
failures; identity, runtime errors and unintended unscoped reads remain
material defects. The generic civic server owns `/api/*` dispatch and its
actual per-route availability, rather than duplicating feature activation
rules in Caddy. Legacy Netlify endpoints remain unmapped. `prepare-civic-frontend.py
--promote <release>` verifies the manifest and atomically sets the single
unprivileged `current` pointer; this is independent of the one-time owner
edge change. A pointer update is not evidence of public activation until
HTTPS serves that bundle on both origins.

### 31 December — one mainline and forward repair

The shared web directory is a derived materialization of published Inseme
`main`, not a separate release line. The existing civic ONA worker now
observes and converges the frontend as well as the backend (`--converge` on
its existing build helper). A change in main triggers a new build when it
changes inputs; the exact historical migration-strategy document alone
is not an input. Do not ignore Markdown generally: legal text is compiled.
Both public origins must actually serve the current materialization and
identity before the frontend can report convergence. Missing activation
is not a reason to rebuild the same materialization on every tick.
The one-time edge operation validates the complete configuration and
reports failure for forward repair, without reinstalling old configuration.
Retire unused reproducible previous materializations after checking current
consumers and concurrent work; do not retain them as rollback reserves.
