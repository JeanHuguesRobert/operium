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

## Actualisation du 29 décembre 2026

Le service commun utilise Node (le runtime Fracta2 disponible), depuis le
checkout canonique Inseme. Il ne charge plus le fichier .env ni de clé
administrateur ; il lit uniquement l'URL et la clé publique du projet
mutualisé. L'identité de chaque domaine est résolue dans l'annuaire
effectif. Le Petit Parti national et U Pertitellu cortenais sont distincts.
Le service écoute en boucle locale, port 8893, et exige le Host exact.

L'adaptateur fournit `/api/instance` et un health qui distingue
`identity_ready` de `backend_ready` (false tant que les fonctions civiques
ne sont pas raccordées). Le template systemd a été corrigé mais n'est
pas encore installé ; les instructions de preview Fracta ci-dessous
sont historiques. Source et qualification : [Inseme #59](https://github.com/JeanHuguesRobert/inseme/issues/59).


## Civic edge integration — 29 December 2026 (Operium #93)

The national DNS-only CNAME `lepp.baronsmariani.org` to
`fracta.fractavolta.com` has been created and verified through Cloudflare
(provider read-back plus both authoritative and two independent public
resolvers). It is distinct from the existing Corte hostname. TLS is not
yet available for the national host.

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
the two candidate fragments. No live Caddy reload or systemd installation
has yet been performed.

Initial installation remains a node-owner operation: the existing protected
service-deploy broker has no descriptor for this service, and the normal
agent executor cannot write the systemd or Caddy directories. Use the
prepared `owner-activate-civic-preview.sh` batch, with the candidate directory
and verified manifest SHA-256 recorded in #93, rather than a new privilege
channel. It validates the current edge, starts the fixed unprivileged unit,
checks both identity bindings and Wiki isolation, installs only the two
civic fragments and generated landing, reloads Caddy, and tests public TLS,
Wiki and neighboring vhosts. The exact owner invocation and verification
receipt belong in #93. Subsequent code convergence must use the existing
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
