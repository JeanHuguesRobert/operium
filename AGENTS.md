---
shared_instructions: https://github.com/JeanHuguesRobert/cogentia/blob/main/instructions/AGENTS.shared.md
document_role: operational
document_kind: agent-mandate
visibility: public
lifecycle_state: active
classification_source: cogentia.js
classification_version: '1'
classification_rule: agent-mandate
classification_confidence: strong
license: CC BY-SA 4.0
affiliation: Institut Mariani / C.O.R.S.I.C.A., 1 cours Paoli, F-20250 Corte, Corsica
language: en
date: '2026-09-15'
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


# AGENTS.md — Operium agent mandate

This file gives operational instructions to AI agents and human assistants working in the `JeanHuguesRobert/operium` repository.

It is not the full doctrine. It is the compact local mandate for maintaining a versioned operational environment registry.

## Instruction order

Read Cogentia's shared operational layer
[`instructions/AGENTS.shared.md`](https://github.com/JeanHuguesRobert/cogentia/blob/main/instructions/AGENTS.shared.md)
first, then apply this local mandate and any more specific instruction. Local
rules may strengthen constraints but must not weaken the shared layer.

Operium is the infrastructure-health evidence layer for the wider corpus. Cogentia defines the
corpus-level mandate and traceability invariant; Operium records service health, deployment state,
capability availability, and recovery evidence. Do not treat hidden configuration as a security
boundary, and do not infer availability from a mandate alone.

## Super Agile operational convergence

Apply the [canonical Super Agile engineering policy](https://github.com/JeanHuguesRobert/cogentia/blob/main/instructions/AGENTS.policy-engineering.md#super-agile--forward-only-development-live-reality-tests). Operium owns the operational convergence of active services to their canonical mainlines and relevant dependency revisions: use existing authorized deployment capabilities, observe actual running revisions and health, and treat unintended divergence as FBF. A prepared release or published commit is not a live Reality Test. Optimize time to Reality, discovery and forward repair, not avoidance of every intermediate failure. Record actual blockers in the owning packet; do not introduce new approval ceremonies for acts already covered by standing authority.

**Observable configurations (2026-12-26):** apply the common Super Agile distinction between source revision, included capability, effective configuration and qualification. Reuse existing health/status observations and convergence receipts to identify relevant materializations. An observed flag is not an authority grant or proof of functional health. Do not copy environments or secrets, invent a flag registry, or require a universal configuration schema. Extend observations when a real consumer or convergence decision needs them.

**Live-code execution:** under Super Agile, prefer the existing canonical checkout as the execution root, with hot reload or targeted restart and observable source/dependency identity (including uncommitted changes). Do not require release preparation, archives or a composite release identifier unless a concrete runtime or independent authority requirement demands it. The existing pinned-release broker remains an authorized route for services that require it until a suitable live-code route is implemented and verified. Do not bypass its controls. Reconcile concurrent edits and retire redundant artifacts after checking live references.

## Repository role

`operium` documents operational environments:

```text
current state
+ intended evolutions
+ health
+ risks
+ incidents
+ decisions
+ public/private separation
```

It is not a monitoring tool first. It is a versioned operational memory that can later connect to scripts, dashboards, probes, agents and AI assistants.

## Methodological references

Apply Cogentia by reference:

- [`cogentia/research/agent_configuration_layer.md`](https://github.com/JeanHuguesRobert/cogentia/blob/main/research/agent_configuration_layer.md)
- [`cogentia/research/optimistic_mainline_governance.md`](https://github.com/JeanHuguesRobert/cogentia/blob/main/research/optimistic_mainline_governance.md)

## Core instruction

Before modifying this repository, distinguish:

```text
fact
assumption
intended evolution
incident
risk
decision
private data
public view
operational health
```

Do not present an intended evolution as current state.  
Do not present an assumption as a verified fact.  
Do not expose private operational details in public views.

## Language and audience

Conversation with Jean Hugues Robert may follow his language, including French.
Repository artifacts must instead serve Operium's international and generic
scope:

- Write public GitHub Issues, pull requests, comments, commit messages,
  documentation, schemas, CLI output and user-facing UI copy in English by
  default.
- Preserve source quotations and proper names in their original language when
  useful; add an English explanation when the surrounding artifact is public.
- Use another language only when the artifact explicitly targets that language
  or Jean Hugues Robert requests it for that specific artifact.
- Do not infer a Francophone product scope from a French operator conversation.
- Prefer terminology that remains meaningful outside the current deployment,
  while keeping concrete Fracta/Fractanet evidence in examples and runbooks.

## Fix Bugs First (attention reminder and agent self-discipline)

When Operium (or an ops-touching session) feels **out of control**, apply
[`docs/fix-bugs-first.md`](docs/fix-bugs-first.md):

1. `operium backlog list --kind bug --status openish --human`
2. `operium backlog gate --subsystem <slug>` before agent-initiated feature
   work in that slug
3. Prefer fixing or waiving **bugs** over inventing new features
4. Update `backlog/items.yaml` (authority); GitHub Issues are the discussion mirror

Mention relevant pending priority work to the Principal once, then follow the
Principal's present request. The subsystem gate is agent self-discipline for
agent-initiated feature work; it does not constrain the Principal. A Principal
override is neither an incident nor a missing-waiver case.

Do not invent a parallel ops path that bypasses the backlog.

## Direct-main rule

This repository follows **Optimistic Mainline Governance** by reference, not by copying the doctrine here.

Small direct commits to `main` are acceptable when explicitly authorized, scoped, reversible, inspectable by diff, and reported after completion.

For `operium`, direct-main work is appropriate for small documentation updates, registry entries, health notes, risk notes and decision traces.

Use an issue, checkpoint, branch, PR, staged patch or human validation when a change touches private operational details, broad structural changes, public/private boundaries, or several repositories at once.

## Operational deployments

**Operium owns operational deploy state** for Fractanet/fracta (health, desired
routing, secret *references*, apply procedure, evidence). Application repos
(cogentia, inseme, …) may ship unit scripts and config *fragments*; agents must
not invent a second control plane under those repos.

- Observe: `operium up`, `operium node diagnose`
- Action plane: `operium invoke tool` (optionally `--via guide`)
- Fracta Guide synthesis routing: `docs/magistral-coding-agent-routing.md`

When changing live routing (Caddy, Magistral map, systemd), record the decision
in Operium and update health notes. Do not leave operational runbooks only under
`cogentia/deploy/`.

**Stigmergy for other agents:** the same rule is mirrored in the Cogentia corpus
(`cogentia/research/operium_owns_operational_deploy.md`), workspace `Claude.md` /
`GROK.md`, and Claude memory `feedback_operium_owns_ops.md`.

## Operational discipline

When editing registry material, preserve:

- repository/path clarity;
- date of observation or decision;
- distinction between observed state and intended change;
- health score or uncertainty when relevant;
- known risks;
- next action;
- public/private classification.

## Validation

Before presenting work as ready, report:

```text
Scope:
Files changed:
Operational facts changed:
Assumptions added or modified:
Checks run:
Known risks:
Reversibility:
Next step:
Human validation needed: yes/no
```

If no operational check was possible, say so explicitly.

## Authorization rule

Agents may prepare, draft, summarize, route, compare, inspect and propose.

Agents must not commit, push, publish or otherwise stabilize an action unless Jean Hugues Robert has given explicit, scoped authorization for that operation.

When authorization is ambiguous, prepare the batch and ask before acting.

### Standing authorization — `poco-jhr` (2026-07-29, permanent until revoked)

Jean Hugues Robert granted **standing autonomy** on the Termux node `poco-jhr`
(SSH alias `poco-jhr`). Agents with mesh SSH **must act without re-asking** for:

| In scope (do freely) | Out of scope (still ask) |
|----------------------|---------------------------|
| Git hygiene: `fetch --prune`, checkout default `main`/`master`, `pull --ff-only`, delete local non-default branches | Force-push, `reset --hard` of unique unpushed work, rewrite published history |
| Sync corpus checkouts to origin default branch when clean / ff-only | Merging or discarding ambiguous unique WIP without a saved patch under `~/srv/cogentia/work/` |
| Shell profile install/refresh (`profiles/shell/termux-android.profile.sh`, `install-termux-shell-profile.sh`) | Changing secrets under `~/srv/cogentia/secrets/`, rotating keys |
| Re-run `scripts/ops/phone-branch-cleanup.sh` or equivalent | Stopping/restarting live ONA / agent-gateway in a way that may drop an active agent session without need |
| Inspect status, logs (non-secret), health | Pushing to GitHub from the phone unless the session already has scoped push auth for that change |

**Revocation:** only an explicit message from Jean Hugues Robert that changes this
rule. Do not re-prompt for the in-scope items in later conversations.

Record: conversation 2026-07-29; also `profiles/tools.termux-android.v1.yaml`
(`agent_autonomy`) and `docs/workstation-shell-profile.md`.
