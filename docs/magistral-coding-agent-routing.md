---
title: Magistral → coding-agent routing (Guide synthesis)
date: '2026-08-24'
last_modified_at: '2026-12-30'
document_role: operational
document_kind: method
visibility: public
lifecycle_state: active
classification_source: cogentia.js
classification_version: '1'
classification_rule: explicit-metadata
classification_confidence: medium
license: CC BY-SA 4.0
affiliation: Institut Mariani / C.O.R.S.I.C.A., 1 cours Paoli, F-20250 Corte, Corsica
language: en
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


# Magistral → coding-agent routing (Guide synthesis)

**Owner:** Operium (operational state, apply, health).  
**App code:** Cogentia Guide / MCP, Inseme Magistral, Agent CLI Gateway.  
**Decision:** [`decisions/magistral-coding-agent-routing.md`](../decisions/magistral-coding-agent-routing.md).

## Current reading contract (2026-12-30)

This runbook records the evolution of **one Guide synthesis route**, not the
complete inventory of inference or Judgment capabilities. Do not apply a
historical map, provider version, secret synchronization command or topology
below as a current deployment recipe without reconciling its actual consumer.

- [Operium #77](https://github.com/JeanHuguesRobert/operium/issues/77)
  supersedes the September two-node edge topology: Fracta2 is now the
  production edge and compute node. Follow the current edge and convergence
  evidence in #77 and [#87](https://github.com/JeanHuguesRobert/operium/issues/87).
- The resident Magistral `/service-info` observation on 2026-12-30 declared
  local Codex ACP for `fractavolta-guide` and OpenAI embeddings. This is a
  dated declaration by that instance, not proof of end-to-end inference or
  an exhaustive capability inventory.
- The [current Magistral architecture](https://github.com/JeanHuguesRobert/inseme/blob/main/packages/magistral/README.md)
  distinguishes Judgment and Compute, with capability offers and execution
  bindings. Cloudflare Workers AI has a separate, exercised in-process
  Judgment path ([Inseme #197, December 28 evidence](https://github.com/JeanHuguesRobert/inseme/issues/197#issuecomment-8163009686));
  do not infer its absence from the resident router's service-info.
- Guide V2 activation/qualification belongs to [Operium #45](https://github.com/JeanHuguesRobert/operium/issues/45);
  V3 synthesis and the complementary BYOAI continuation belong to
  [Cogentia #330](https://github.com/JeanHuguesRobert/cogentia/issues/330).
  Follow their latest evidence rather than replaying the old promotion.
- The broader documentation reconciliation is tracked in
  [Cogentia #400](https://github.com/JeanHuguesRobert/cogentia/issues/400).

## Historical topology and routing recipes

The following sections preserve historical evidence and operator recipes.
Their commands and specific versions require current-state verification before use.

**Historical topology (2026-09-23, superseded by #77):** `fracta` is the public TLS/DNS edge only
(Caddy `cogentia.fractavolta.com` reverse-proxies `@mcp` paths to
`http://100.84.109.87:8791`, fracta2's Tailscale IP — same pattern already
used for `browser.fractavolta.com`). `fracta2` (11 GiB RAM / 2 OCPU,
aarch64) runs the actual `cogentia`, `mcp-cogentia`, `magistral`,
`agent-gateway`, and `agent-john-whatsapp` services and the Codex ACP
session. Fracta's own copies of those services are stopped and disabled
(no automatic failover exists; Caddy's proxy target is static). See
[Operium issue #55](https://github.com/JeanHuguesRobert/operium/issues/55)
for the migration record.

## Historical observed path (before ACP promotion)

```text
Browser (fractavolta.com/guide)
  → POST https://cogentia.fractavolta.com/guide/chat
      model: fractavolta-guide
  → mcp-cogentia :8791  (public pack + S7; client history)
  → POST cogentia daemon :8790/v1/chat/completions
      alias: fractavolta-guide → magistral
  → Magistral :8880  (router-only, OpenAI Chat Completions + SSE)
  → Agent CLI Gateway on capable host (e.g. ThinkPad :8793)
      model: grok | claude | codex
  → local coding-agent CLI (device auth)
```

Server turns are **stateless**. Conversation continuity is client `history`.

Keep **`COGENTIA_GUIDE_AGENT_GATEWAY=0`** so Guide does not bypass Magistral.

## Local Codex ACP promotion (September 2026 baseline)

When the shared integration test has passed, Magistral can directly
mobilize the locally authenticated Codex through ACP. This replaces the
historical remote Agent CLI Gateway hop for the `fractavolta-guide` tier while
preserving the same loopback OpenAI-compatible boundary for Cogentia. This
is live on `fracta2` as of 2026-09-23 (previously on `fracta`, before the
migration recorded in issue #55):

```text
Guide → Cogentia daemon → Magistral :8880 → ACP stdio → Codex (fracta2)
```

The service uses an isolated public workspace and an ACP read-only permission
policy. It does not inject MCP servers into Codex. The host-local executable
paths and ChatGPT authentication remain outside Git.

ACP prompts are bounded at 240 seconds on this production path: an initial
Guide request can contain a substantial public retrieval packet and Codex may
need time to inspect it. SSE remains the feedback channel while that bounded
operation runs.

With a single local Codex ACP provider, the promotion helper sets
`COGENTIA_GUIDE_PLANNER=0`: public retrieval planning remains deterministic,
while Codex is reserved for the synthesis turn. This prevents a short-lived
planner call from racing the longer synthesis session. Re-enable LLM planning
only once Magistral has a queue or an independent planning capacity.

### Keep the ACP model catalog aligned

`codex-acp` bundles its own Codex CLI and model catalog. Updating the separate
`codex` executable does not update that bundle. On 2026-10-27, the installed
ACP 1.6.2 bundled Codex 0.148.0 and rejected the configured `gpt-6-luna` model
with `model_not_found`, while the host Codex 0.164.0 catalog included it. The
Guide was returning a success-shaped response despite that provider failure.

The verified repair installed `@agentclientprotocol/codex-acp` 2.3.0 at the
helper's pinned path `/usr/local/node-v26.5.0/bin/codex-acp`; its declared
fallback dependency is Codex 0.164.0. The service explicitly sets
`CODEX_PATH=/home/ubuntu/.local/bin/codex`, so ACP runs the same Codex 0.164.0
binary as the host CLI rather than its bundled copy. Keep the active CLI current
during upgrades. The promotion helper checks only changes to Inseme's Magistral
runtime files, so unrelated local research edits do not block deployment. It
also locates Deno under `/home/ubuntu/.local/bin` on the verified Fracta2 host.

After promotion, verify `/service-info` advertises `acp_stdio`, both systemd
units are active, and a unique Guide SSE turn emits
`provider.acp.session_update` followed by `synthesis.completed` with
`model=codex-local`. A cached answer does not verify the provider path.

Apply from the fracta2 checkout after pulling Operium, Inseme and Cogentia:

```bash
cd /srv/cogentia/repos/operium
bash scripts/ops/enable-magistral-codex-acp-fracta.sh --dry-run
bash scripts/ops/enable-magistral-codex-acp-fracta.sh
```

The helper writes final (`zzzz-`) systemd drop-ins for Magistral and the Guide,
then restarts both services. The Guide points to the loopback router and reuses
the existing `MAGISTRAL_API_KEY` authority; no duplicate Guide secret is
created. If the new process fails to start or does not advertise an
`acp_stdio` capability at `/service-info`, it removes both drop-ins and
restores the previous Node router and Guide configuration. Revert manually by
removing those same drop-ins and restarting both services.

## Historical desired Magistral map (August–September 2026)

Canonical template (no secrets):

[`profiles/magistral-map.coding-agents.v1.json`](../profiles/magistral-map.coding-agents.v1.json)

| id | model | tier | weight | Notes |
|----|-------|------|--------|--------|
| coding-grok-fast | grok | fast | 100 | Prefer daily Grok Build |
| coding-claude-fast | claude | fast | 80 | Claude Code |
| coding-codex-strong | codex | strong | 50 | Strong tier |
| openai-* | gpt-* | **fallback** | low | Optional; 401 if key bad |

Live file on fracta2 (not in git):

```text
/etc/cogentia/magistral-openai-map.json
```

### Quality-first Guide map (2026-08 dogfood)

When **quality over cost** for public Guide synthesis (label remains `fractavolta-guide`):

| Profile | Role |
|---------|------|
| [`profiles/magistral-map.guide-quality-first.v1.json`](../profiles/magistral-map.guide-quality-first.v1.json) | Primary fast/strong → **`gpt-5.6-sol`**; nano demoted to fallback |

```bash
# On fracta2
sudo cp /etc/cogentia/magistral-openai-map.json \
  /etc/cogentia/magistral-openai-map.json.bak.$(date -u +%Y%m%dT%H%M%SZ)
sudo cp /srv/cogentia/repos/operium/profiles/magistral-map.guide-quality-first.v1.json \
  /etc/cogentia/magistral-openai-map.json
sudo chown root:ubuntu /etc/cogentia/magistral-openai-map.json
sudo chmod 640 /etc/cogentia/magistral-openai-map.json
sudo systemctl restart magistral.service
# optional: restart mcp-cogentia if caches assume old routes
sudo systemctl restart mcp-cogentia
```

`fractavolta-guide` → daemon alias `magistral` → tier **fast** → highest-weight fast node (`openai-fast` = sol).  
Cost optimization later: re-promote nano / coding nodes to `fast` with higher weight.

### Secret authority (copies vs overrides)

**Operium owns** the operational secret registry and rotation procedures
(private operator note `docs/secrets-management.md`, not linked from public views). Summary for this path:

| Location | Role |
|----------|------|
| **`inseme/.env`** | Workstation **FS authority** for `COGENTIA_API_KEY` (and provider keys) |
| **`instance_config` vault** (`cogentia_api_key`, `is_secret`) | **Edge authority** — edge functions have no FS; push with `sync-secrets.js --apply --vault` |
| `/etc/cogentia/magistral.env` | Runtime **copy** for `magistral.service` |
| Tool-host secrets (ThinkPad `~/.cogentia/secrets/agent-gateway.env`) | Runtime **copy** for Agent CLI Gateway |

**Naming:** **Cogentia** is the system name; **FractaVolta.com** is the commercial entity
that may deploy Cogentia in customer contexts. The shared bearer is **`COGENTIA_API_KEY` only**
(do not also set the same secret under `AGENT_GATEWAY_TOKEN=`). Legacy names remain code
aliases for reading only.

If a copy **must** differ from `inseme/.env`, put a **comment immediately above** the
override explaining why. No silent divergence. Prefer `EnvironmentFile=` over hardcoding
`Environment=TOKEN=…` in systemd drop-ins.

Bearer for gateway nodes: `COGENTIA_API_KEY` must reach Magistral’s process env so
`buildMagistralApiKeys()` can send `Authorization: Bearer …`. **Never** commit values.

Attractor (blackboard): `attractor:i7-thinkpad-jhr:agent-cli-gateway`  
Transport ref (observed): Tailscale `100.122.121.68` / MagicDNS `i7-thinkpad-jhr`.

**Gateway process lifetime (Windows tool host):** logon task, not a detached shell —
see [agent-gateway-windows-lifetime.md](agent-gateway-windows-lifetime.md)
(Linux analog: systemd `Type=simple`).

## Model aliases

| Name | Layer |
|------|--------|
| `fractavolta-guide` | Public Guide facade (`COGENTIA_GUIDE_MODEL`) |
| → `magistral` | Cogentia daemon when `COGENTIA_CHAT_MODEL=magistral` |
| tier `fast` | Magistral when `model === "magistral"` |
| `grok` / `claude` / `codex` | Agent gateway adapter models |

## Historical apply recipe (operator — via trust perimeter; reconcile before reuse)

**Since the 2026-09-23 migration ([issue #55](https://github.com/JeanHuguesRobert/operium/issues/55)),
`magistral.service` and `mcp-cogentia.service` run on `fracta2`, not
`fracta` — the commands and helper scripts below (still named `*-fracta.sh`,
not yet renamed) must be run on `fracta2` via
`ssh fracta2` (Tailscale alias) rather than `ssh fracta`.** `fracta` itself
now only owns the public Caddy edge and its own local vhosts (Views Store,
Rhuma, SimpliWiki, mail); see the topology note above.

Use trusted workstation: `ssh fracta` (see [fracta-trust-perimeter](fracta-trust-perimeter.md)),
then `ssh fracta2` for the actual apply.

```bash
# After operium + cogentia repos are current on the node (or scp map from operium)
sudo cp /path/to/operium/profiles/magistral-map.coding-agents.v1.json \
  /etc/cogentia/magistral-openai-map.json
sudo chown root:ubuntu /etc/cogentia/magistral-openai-map.json
sudo chmod 640 /etc/cogentia/magistral-openai-map.json
# COGENTIA_API_KEY: copy from inseme/.env (FS authority). Name COGENTIA_API_KEY only.
# Also push vault for edge: cd inseme/apps/platform && node scripts/sync-secrets.js --apply --vault
# If /etc/cogentia/magistral.env must differ, comment the override above the value.
# Value never logged / never git.
sudo systemctl restart magistral.service
# After inseme deploy of buildMagistralApiKeys fix, restart is required so router picks env.
sudo /srv/cogentia/repos/cogentia/scripts/ops/fracta-guide-stack.sh restart
```

Helper on fracta (after pull): `operium/scripts/ops/apply-magistral-coding-map-fracta.sh`  
Rotate system bearer: private operator note `docs/secrets-management.md` (section on rotating `COGENTIA_API_KEY`).

### Apply + verify (OP-FEAT-001 / issue #10)

```bash
# On fracta (trusted SSH)
cd /srv/cogentia/repos/operium
git pull --ff-only
bash scripts/ops/apply-magistral-coding-map-fracta.sh --dry-run   # show would_fast / current_fast
bash scripts/ops/apply-magistral-coding-map-fracta.sh             # install map, token hygiene, restart, verify

# Structural verify only (workstation or fracta)
node scripts/ops/verify-magistral-coding-map.js --human
# After scp/sudo cat of live map:
node scripts/ops/verify-magistral-coding-map.js --live /tmp/magistral-openai-map.json --human
```

`verify-magistral-coding-map.js` checks:

- profile invariants: `coding-*` at `fast|strong`, `apiKeyEnv=COGENTIA_API_KEY`, OpenAI not primary
- live compare: coding nodes present with matching tier/model, chat-completions URL, OpenAI not `fast` when coding is `fast`

Exit `0` = structure OK (does **not** prove Guide conversational quality — still smoke `/guide/chat`).

## Health (Operium tools)

## HTTP service identity

The public Guide, its Context daemon, and Magistral (both the current Node
router and experimental Deno pilot) publish a small, non-secret descriptor at `GET /service-info`. `HEAD
/service-info` returns the same response headers without a body. Each response
also includes a deliberately minimal `Server` identifier and a `Link` relation
to the descriptor:

```text
Server: Cogentia-Guide | Cogentia-Context | Magistral
Link: </service-info>; rel="describedby"; type="application/json"
```

The descriptor states the stable service id, role, instance/environment and
advertised interfaces. It contains neither a build version nor secret or
host-specific configuration. This makes an operational probe intelligible
without turning implementation detail into a public compatibility contract.

On Fracta, apply the Guide/Context part through the controlled helper:

```bash
cd /srv/cogentia/repos/operium
bash scripts/ops/deploy-cogentia-service-identity-fracta.sh --dry-run
bash scripts/ops/deploy-cogentia-service-identity-fracta.sh
```

The helper refuses tracked Cogentia checkout changes (untracked runtime cache
files do not block it), fast-forwards `main`, restarts the existing Guide stack,
then verifies the Context and Guide descriptors. Deploy
the matching Inseme change and restart `magistral.service` to expose the third
descriptor. It does **not** switch the current Node Magistral router to ACP.
That migration is separate: Fracta must first have Deno plus an authenticated
Codex/`codex-acp` installation under the service account, and a reviewed
systemd runtime configuration for the Deno pilot.

```bash
# From trusted workstation
cd operium && node bin/operium.js up --human
node bin/operium.js up --json --section public_face
node bin/operium.js up --json --section action
node bin/operium.js up --json --section services

# Optional: invoke coding agent via Operium (action plane), not public Guide
node bin/operium.js invoke tool --model grok -p "Say hello in one short sentence." --host i7-thinkpad-jhr
```

Public smoke (after map applied):

```bash
curl -fsS -m 30 https://cogentia.fractavolta.com/guide/health
curl -fsS -m 120 -X POST https://cogentia.fractavolta.com/guide/chat \
  -H 'Content-Type: application/json' \
  -d '{"question":"What is Potentics?","locale":"en"}'
# Expect: mode=conversational when coding gateway healthy; s7.ok for Potentics
```

## Guide semantic-retrieval signal

Semantic or hybrid retrieval is the nominal Guide regime. A keyword fallback or
a continuation-required retrieval run is **degraded**, not a normal operating
mode. The public `/guide/health` endpoint reports the last observed state:
`unknown` before a Guide retrieval has run, then `nominal` or `degraded`.

On Fracta, configure ONA with the non-secret endpoint reference
`ONA_GUIDE_HEALTH_URL=http://127.0.0.1:8791/guide/health`. Its
`guide_semantic` probe fails when that state is `degraded`, making the condition
visible in Operium status and its health score. Restore the embedding/index
path before treating a degraded answer as a model-quality result.

## Related Caddy split (observed 2026-07-26)

`cogentia.fractavolta.com` must split:

- **Guide/MCP/ops** → `127.0.0.1:8791`
- **Views Store** → `localhost:3423`

Template fragment for the MCP paths lives with the app as
`cogentia/deploy/fracta/Caddyfile.snippet` (app artifact). **Desired public
routing and change control** are Operium concerns (this doc +
[views-store-caddy-service](../decisions/views-store-caddy-service.md)).

## Failure modes

| Symptom | Check |
|---------|--------|
| `extractive_fallback` | Magistral nodes all failing; gateway offline; token mismatch |
| S7 ok but no prose | Synthesis path only — map/token |
| `operium up` action degraded | Blackboard attractor stale; ThinkPad sleep |
| OpenAI 401 in Magistral logs | Expected if cloud fallback key bad; keep fallback only |
| `magistral_router:false` / chat hits `:8081` | **`MAGISTRAL_API_KEY` empty in process env** (common if `inseme/.env` has a blank assignment after unit `Environment=`). Router enable only — not the gateway bearer. Health shows `chat_completions:false`. Fix: non-empty value (e.g. `local-loopback`) in the **last** systemd `EnvironmentFile=` (see `/etc/cogentia/magistral-router.env` + `zzz-router-key.conf`). |
| Daemon `ai_router_unavailable` ~15s while Magistal traffic log shows 200 | **`COGENTIA_AI_ROUTER_TIMEOUT_MS`** default 15s aborts Magistal→ThinkPad hops (often 15–30s). Set ≥90000 on `cogentia.service`. Also raise **`COGENTIA_MCP_TIMEOUT_MS`** on `mcp-cogentia` (planner + synthesis each need a hop). |
| Fracta cannot reach `:8793` | ThinkPad gateway process down (not Tailscale). Prefer `health?quick=1`; full `/health` is slow (adapter probes). |

### Observed timeouts (2026-07-28)

| Layer | Env | Working value on fracta |
|-------|-----|-------------------------|
| Cogentia daemon → Magistal | `COGENTIA_AI_ROUTER_TIMEOUT_MS` | `90000` (`cogentia.service.d/ai-router-timeout.conf`) |
| MCP Guide → daemon | `COGENTIA_MCP_TIMEOUT_MS` | `90000` (`mcp-cogentia.service.d/timeout.conf`) |
| Magistal router enable | `MAGISTRAL_API_KEY` | `local-loopback` (not `COGENTIA_API_KEY`) |

Public smoke expects `mode=conversational` and `s7.ok` for Potentics when gateway + Magistal + timeouts are healthy (allow ~60–120s wall clock for planner+synthesis).
