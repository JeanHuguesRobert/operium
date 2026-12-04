---
title: Project environment profiles
language: en
date: '2026-12-03'
document_role: operational
document_kind: method
visibility: public
lifecycle_state: working
update_policy: UP-DEFAULT-REVIEWED
---

# Project environment profiles

Cognitive packet [#86](https://github.com/JeanHuguesRobert/operium/issues/86).
Host tool profiles describe installed capabilities on a node. Project profiles
describe the dependency set needed for a particular project and purpose.
Neither implies authority to install, publish or deploy.

| Profile | Intent | npm installation plan |
|---|---|---|
| production | Run a released application | `npm ci --omit=dev` |
| development | Edit, build and debug | `npm ci --include=dev` |
| test | Development dependencies plus an explicit validation command | `npm ci --include=dev`, then `npm test` |

Use the project's declared package manager and lockfile, not a global preference.
Do not update a dependency or regenerate a lockfile merely to restore missing
installed packages. The first adapter supports standalone npm projects with a v2
or v3 package-lock.json; the pnpm adapter supports lockfile v9 importers, direct registry pins and local workspace links. Yarn requires its own adapter.

## Observe and prepare

```bash
operium environment inspect --repo /path/to/project --profile test --human
operium environment inspect --repo /path/to/project --profile production
```

The inspector compares the manifest and lock root, checks installed direct
non-optional package versions against exact locked versions, and reports a typed
`operium.npm-environment.v1` result, including the lock SHA-256 and command argv.
It does not invoke npm, project code or a test. Direct matches do not establish
transitive dependencies, executable links, runtime compatibility, imports or
functional readiness. Production mode checks required runtime pins; it does not
certify the absence of dev-only packages in the current workspace.

The default plan includes `--ignore-scripts --no-audit --no-fund`. For a trusted
project that requires lifecycle scripts, request a plan with
`--allow-project-scripts`. This does not change npm's existing script policy or
grant permission to execute. Verify npm configuration, node version, and
project-specific prerequisites before execution. Some native modules or project
bootstrap links require a permitted lifecycle script; verify actual functionality.

## pnpm workspace inspection and modernization

The same inspect command selects the pnpm adapter from the root packageManager
declaration. It compares importer specifiers, direct installed package versions
and workspace link targets. The report is `operium.pnpm-environment.v1`.
It covers lockfile importers, not discovery of new workspaces absent from the
lockfile, and does not establish transitive integrity or runtime readiness.

Principal direction (2026-12-03): target the most recent validated stable
versions, preferring current LTS for runtimes where available. Separate locked
environment restoration from modernization. Prepare upgrades in a disposable
execution locality (prefer existing hosted CI for public project validation
where appropriate), test the exact toolchain and lockfile, and return evidence
and proposed source changes. Do not silently upgrade active services. A cache
is keyed by toolchain, lockfile, platform and relevant installation profile,
and is not evidence that the environment is ready.

Initial Reality Probe on Fracta2 (2026-12-03): Inseme, 31 lockfile importers,
386 required direct dependency checks: 193 matching, 184 version mismatches,
9 missing; Cogentia, four importers, 32 checks: 18 matching, 14 missing.
These are per-importer counts, not unique packages. Inseme COP Core locked
Vitest 5.0.1 and TypeScript 7.0.2 while installed versions were 1.6.1 and
5.9.3. No installation or lockfile change was performed by the probe.
Use the existing GitHub Compute Fabric for bounded modernization campaigns;
Reality Tests on 2026-12-03 validated Node 26.14.0 and pnpm 12.26.0
on pinned public Inseme and Cogentia revisions, with Deno 2.9.6 for Magistral.
pnpm 12 adds a separate YAML document locking the package manager; application
dependency documents were structurally identical before and after migration.
Move overrides to pnpm-workspace.yaml and explicitly migrate the lifecycle
allowlist to allowBuilds. The inspector handles both lockfile layouts and checks
the separate toolchain pin. For Deno consuming a pnpm-managed workspace, the
Magistral probe used manual nodeModulesDir and an explicit COP Core subpath map.
Evidence: Inseme runs 47219390300 and 47219389363; both typed probe reports
validated true. These are isolated validation results, not deployments.
Publication must reconcile deployment-triggering workflows and platform-pinned
package managers separately; never silently trigger a production release.

## Apply and verify with existing capabilities

Use an authorized inactive development checkout or an isolated validation
workspace; `npm ci` replaces node_modules. Check resource headroom and active
users first. Never run this as an implicit production deployment or with sudo.
Keep the source and lock identity before and after the install. Use the existing
[release preflight](../scripts/ops/release-preflight.js) for actual imports and
[CI result supervisor](../scripts/ops/supervise-ci-result.js) for bounded
validation and receipts, or the existing isolated remote validation worker for
supported projects. Do not introduce a second scheduler or remote action plane.

Example, for a trusted npm project with an approved lifecycle requirement:

```bash
cd /path/to/project
node /path/to/operium/scripts/ops/supervise-ci-result.js \
  --out /path/to/evidence/install --phase install --timeout-ms 120000 \
  -- npm ci --include=dev --no-audit --no-fund
# Inspect result.json and continue only if passed is true.
node /path/to/operium/scripts/ops/supervise-ci-result.js \
  --out /path/to/evidence/test --phase test --timeout-ms 300000 -- npm test
```

The supervisor exit status records receipt creation, not the test outcome: read
`result.json.passed`. The existing remote worker additionally supervises process
groups. Neither is a security sandbox. Record source/lock identity, runtime,
profile, tool observations, command outcomes and residual limits. Do not infer
browser execution from a successful bundle build. Reversal is reinstalling the
previous explicit dependency profile from the same lock in an inactive workspace.

## Observed case: L8, 2026-12-03

[Inox #42 checkpoint](https://github.com/JeanHuguesRobert/Inox/issues/42#issuecomment-7391133759):
Fracta2 had all five direct runtime packages but none of the four dev packages.
`npm ci --include=dev --no-audit --no-fund` restored the full locked environment.
The complete test command returned zero, and the browser bundle compiled. The
lockfile was unchanged; no service or production release was modified. npm's
esbuild postinstall policy was not relaxed. After restoration, the local profile
inspector confirmed 5/5 production and 9/9 test direct versions. Those inspector
results are distinct from the test campaign evidence.
