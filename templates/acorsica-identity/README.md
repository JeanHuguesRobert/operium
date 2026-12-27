# acorsica.org identity service — Fracta2 deployment candidate

Owner packets: [acorsica.org #1](https://github.com/acorsica/acorsica.org/issues/1), [Cogentia #368](https://github.com/JeanHuguesRobert/cogentia/issues/368), [Operium #67](https://github.com/JeanHuguesRobert/operium/issues/67). Application source: [acorsica.org/identity/service](https://github.com/acorsica/acorsica.org/tree/main/identity/service). This directory is a versioned **deployment candidate**, not the installed configuration.

## Observed baseline, 2026-12-18

- Fracta2: Caddy active; port 8768 is occupied by a different service. Port 8769 was free at preflight. Recheck before activation; do not displace another listener.
- Both authoritative Cloudflare servers returned NXDOMAIN for `id.acorsica.org`. Direct probes of the Fracta2 public address from Fracta2 itself timed out. Existing published sites use the Fracta edge; qualify the actual external ingress before choosing the DNS target. This local observation does not establish external unreachability.
- Stalwart on Fracta2 is an internal JMAP service, without SMTP submission listener. Do not relax its existing relay/recipient policy or reuse the Principal's personal Gmail credentials for public identity verification. The earlier dedicated transactional SMTP proposal was superseded on 27 December: the provider now needs no outbound SMTP transport or credential. The historical relay on fracta could not be reached via the current mesh SSH route. No external email sent.
- The current normal agent execution route can prepare the application and configuration but not install system units or reload Caddy; the super route requires actual effect admission. Use the existing owner/authorized service-deployment route, not a new privilege broker.
- Application dependencies installed in canonical checkout (`npm ci --omit=dev --ignore-scripts --no-audit --no-fund`); verified with `operium environment inspect`. No runtime or public DNS activated.

## Activation contract

1. Provision the stable instance signing/encryption secret in the owner-managed file `/etc/acorsica-identity/identity-secret` (root-only 0600; at least 32 cryptographically random characters). Use existing secret provisioning mechanisms; never put the values in Git or chat. `identity.env` contains the non-secret settings from `identity.env.example`.
2. Reconcile application main, install locked production dependencies under the ordinary checkout owner and verify them with `node bin/operium.js environment inspect --repo /srv/cogentia/repos/acorsica.org/identity/service --profile production`. Run the application's HTTP and isolated HTTPS tests in a disposable test directory with dev dependencies. The service uses the canonical checkout and `DynamicUser` and systemd credentials; no second persistent code tree is needed. The unit runs Node without root authority; no durable registry or auth database is stored on the host. Configure a verified recovery path for the dedicated PostgreSQL stores and stable instance secret.
3. With the existing authorized deployment route, install the unit in `/etc/systemd/system/acorsica-identity.service`, reload systemd, start and verify it on loopback. `curl --fail -H 'Host: id.acorsica.org' http://127.0.0.1:8769/health` and the metadata endpoint at `/.well-known/oauth-authorization-server/api/auth` must succeed. Verify actual PID, working directory, installed lock and source revision; do not enable boot until the initial test succeeds. Confirm that SMTP configuration is unnecessary, verified accounts can authenticate, and the retired signup, verification and recovery routes remain closed pending inbound C2.
4. Reconcile the real public ingress; only then select and publish the exact DNS record for id.acorsica.org through the existing Cloudflare operator route. Install the Caddy fragment in the active import directory for the chosen edge; validate the **whole** Caddy configuration before reloading. The included candidate targets the local Fracta2 port. If an external edge is required, route through the existing authorized mesh and preserve the canonical Host, TLS and trustworthy originating-client IP. The direct-edge Caddy reverse proxy supplies its own forwarded-for header; confirm it cannot be supplied by an outside caller. Do not rely on arbitrary incoming forwarded headers. Limit request bodies as shown. Check authoritative DNS, public TLS certificate, HTTP redirect and exact issuer `https://id.acorsica.org/api/auth`. Never change the apex or existing virtual hosts to add this name.
5. Qualify Cogentia's current admission and discovery independently (including client-selective revocation even for an unexpired JWT). Use an isolated client/qualification route for the genuine ChatGPT OAuth/CIMD test, not a premature change to the working connectors. Preserve the existing accounts and Principal binding.

## Evidence

The unit and fragment passed `systemd-analyze verify` and `caddy adapt --validate` on Fracta2. The application test with isolated Caddy, a local ephemeral certificate, and `curl --connect-to` verified canonical HTTPS OAuth/CIMD/OIDC metadata, verified test-account sign-in and secure cookies. This is not a public HTTPS test. See the owning issue for the receipt. No new system unit, secrets, database, DNS record, Caddy route or third-party account was installed by preparing these templates.

## Persistence decision, 18 December 2026 — supersedes SQLite configuration

The JHN Supabase project holds the authoritative private class-1 registry (`identity_registry`); Fracta2 must be rebuildable. See acorsica.org #1 and Inseme migrations `20261218104814_class1_identity_registry`, `20261218105945_class1_identity_registry_operations`, `20261218110046_class1_identity_registry_proof_bound`. The operational launcher requires `auth-database-url` for the separate private `identity_auth` namespace and `registry-database-url` for a dedicated login inheriting `identity_registry_worker`, plus the stable instance secret. No database URL/secret goes into Git. Registry capability role is NOLOGIN, with read/append only. Provision the actual service login and auth schema through the existing secret-management route before activation; no shared postgres/admin or Supabase service-role credential. Use verified TLS. Direct JHN database DNS resolves to IPv6 only; Fracta2 has no IPv6 default route, so qualify the project's IPv4 session pooler via official Supabase connection configuration. Do not copy or recreate the former SQLite registry. The first imported identity must retain its stable record UUID; no automatic claim by email. Inbound email C2 remains to be integrated independently of OAuth qualification for already verified accounts. No systemd unit installed or public service activated by this change.

### PostgreSQL session pooler TLS — verified 2026-12-21

The JHN session pooler is `aws-0-eu-west-3.pooler.supabase.com:5432`. The official [Supabase Root 2021 CA](https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt) was downloaded over HTTPS and verified against both regional pooler hosts. The certificate SHA-256 fingerprint is `80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA`. Install the verified public CA at `/etc/acorsica-identity/postgres-ca.pem`; the unit passes it to the PostgreSQL client only, preserving full TLS verification. The two dedicated connection URLs are available under the private JHN Vault references `identity_auth_database_url` and `identity_registry_database_url`. Materialize only these secrets through the existing governed secret provisioning route into the corresponding systemd credential files. Both logins and schema isolation passed a real Fracta2 probe; no migration or service activation has occurred. The updated candidate no longer requires SMTP configuration. Actual service startup and schema migration remain to be qualified.

## Outbound SMTP removed — 2026-12-27

The candidate no longer loads an SMTP credential or sender configuration. The application
disables legacy outgoing enrollment, verification and recovery paths, without relaxing
verified-account login requirements. C2 remains a separate inbound proof and recovery lot.
This source change does not install an operating system unit, change DNS, create a real
account, or admit any OAuth client to COP. See the [Cogentia #368 implementation plan](https://github.com/JeanHuguesRobert/cogentia/issues/368#issuecomment-8121024301).


## Real PostgreSQL startup qualified — 2026-12-27

The application migrated the pre-provisioned private `identity_auth` schema
and started/restarted on Fracta2 loopback (port 8769) without SMTP. The initial
SQLSTATE 42501 was fixed by pinning each authentication session's search path
to the existing schema, not by granting database CREATE. The registry remains
unchanged (one identity); 12 auth tables, no users or sessions. The stable
instance secret now has a classified durable JHN Vault reference
`identity_instance_secret` (created only if absent, never rotated); its
public JWKS stayed identical across actual process restarts. The three
required secret references are therefore available for reconstruction.
Receipts: `f6cabd28-eef0-4da8-bb98-8f9e17aa4df2` (migration),
`8628d474-8d90-405c-bb00-3eb306e80dae` (stable secret),
`2a8bbf39-366b-4622-8413-6824cc319b24` (persistent JWKS).
Application correction: [6ae5e5d](https://github.com/acorsica/acorsica.org/commit/6ae5e5d5d5c2ace3c3ea736cb3742649cee3bc65).

For the first permanent installation, `install-fracta2.sh --check` verifies
the mainline checkouts, selected private Vault references, pinned CA, systemd
candidate and available port, without modifying system configuration.
`--apply` is the exact-state, resumable initial installation, using the
existing owner/authorized privileged execution path. It reads only the three
named Vault values into a private temporary directory and never prints them;
it refuses divergent pre-existing files, materializes root-owned credentials,
installs the unit, starts it, checks live health and OAuth/CIMD metadata, then
enables it at boot. It leaves DNS and Caddy untouched. Do not treat script
availability as delegated super authority or the dry run as service activation.

The qualification processes were stopped and temporary files removed. Until
the permanent unit is actually started and verified, systemd activation is
still outstanding.
