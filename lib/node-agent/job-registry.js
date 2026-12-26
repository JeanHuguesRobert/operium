import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expandHome, resolveCogentiaRoot } from "../paths.js";
import { resolveCatalogueNode } from "./catalogue.js";
import { gatewayEnvFiles } from "./job-env.js";

const operiumRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const DEFAULT_ATTRACTOR_SCRIPT = "cogentia/scripts/ops/attractor-heartbeat.js";

function resolveSecretsDir(env = process.env) {
  const ops = expandHome(String(env.COGENTIA_OPS_STATE_DIR || "").trim());
  if (ops) {
    const base = path.basename(ops).toLowerCase();
    if (base === "var") {
      return path.join(path.dirname(ops), "secrets");
    }
    if (base === ".cogentia") {
      return path.join(ops, "secrets");
    }
  }
  const home = expandHome(String(env.HOME || env.USERPROFILE || "").trim()) || os.homedir();
  return path.join(home, ".cogentia", "secrets");
}

function catalogueSecretPaths(node, hints = []) {
  const secrets = Array.isArray(node?.secrets) ? node.secrets : [];
  const out = [];
  for (const hint of hints) {
    const key = String(hint || "").toLowerCase();
    for (const entry of secrets) {
      const id = String(entry?.id || "").toLowerCase();
      const note = String(entry?.note || "").toLowerCase();
      if (!entry?.stored_in) continue;
      if (id.includes(key) || note.includes(key)) {
        out.push(entry.stored_in);
      }
    }
  }
  return out;
}

/**
 * Build platform-independent scheduled jobs from catalogue + env.
 * @returns {Array<{ job_id: string, kind: string, interval_ms: number, enabled: boolean, config: object }>}
 */
export function resolveNodeJobs(options = {}) {
  const config = options.config;
  const env = options.env || config?.env || process.env;
  const catalogue = options.catalogue;
  const hostname = String(options.hostname || config?.hostname || "").trim().toLowerCase();
  const intervalMs = Number(options.intervalMs || config?.jobIntervalMs || 180_000);
  const jobs = [];

  const node = options.catalogueNode
    || (catalogue ? resolveCatalogueNode(catalogue, { env, hostname }) : null);

  if (parseJobList(env.ONA_JOBS)) {
    const allowlist = new Set(parseJobList(env.ONA_JOBS));
    return buildCatalogueJobs({ node, hostname, intervalMs, env }).filter(
      job => allowlist.has(job.job_id) || allowlist.has(job.kind),
    );
  }

  if (parseBooleanEnv(env.ONA_JOBS, true) === false) {
    return [];
  }

  jobs.push(...buildCatalogueJobs({ node, hostname, intervalMs, env }));

  const extra = parseExtraJobs(env.ONA_EXTRA_JOBS_JSON);
  for (const job of extra) {
    if (job?.job_id) jobs.push(normalizeJob(job, intervalMs));
  }

  return dedupeJobs(jobs);
}

function buildCatalogueJobs({ node, hostname, intervalMs, env }) {
  const jobs = [];
  if (!node) return jobs;
  if (node.resource_id === "resource://fracta2" && hostname === "fracta2") {
    jobs.push({
      job_id: "health:public-web", kind: "script", interval_ms: 86_400_000, enabled: true,
      config: { script: path.join(operiumRoot, "scripts/ops/check-public-web.mjs") },
    });
    jobs.push({
      job_id: "observe:living-book-audience", kind: "script", interval_ms: 300_000, enabled: true,
      config: { script: path.join(operiumRoot, "scripts/ops/observe-living-book-audience.mjs") },
    });
  }
  // The same backup policy can be executed by the owner's OS task when ONA
  // runs under a different identity. Only explicitly enrolled ONA nodes run it.
  const backup = node.cognitive_backup;
  if (backup?.enabled === true && backup.scheduler === "ona" &&
      String(node.hostname || "").trim().toLowerCase() === hostname) {
    const { repo_root, receipt_path, interval_ms = 86_400_000 } = backup;
    if (![repo_root, receipt_path].every(v => typeof v === "string" && v.trim() && v.length <= 2048) ||
        !Number.isSafeInteger(interval_ms) || interval_ms < 3600_000)
      throw Error("invalid_cognitive_backup_configuration");
    jobs.push({job_id: "backup:cognitive-git", kind: "script", interval_ms, enabled: true,
      config: {script: "operium/scripts/ops/cognitive-backup.js", args: [repo_root, receipt_path]}});
  }
  // One explicitly designated capture/forward producer. Peers need no new daemon.
  const artifacts = backup?.artifacts;
  if (backup?.enabled === true && backup.scheduler === "ona" && artifacts?.enabled === true &&
      String(node.hostname || "").trim().toLowerCase() === hostname) {
    const { root, peers, capture_interval_ms = 86400000, forward_interval_ms = 3600000 } = artifacts;
    if (typeof root !== "string" || !root.trim() || !Array.isArray(peers) || !peers.length ||
        ![capture_interval_ms, forward_interval_ms].every(v => Number.isSafeInteger(v) && v >= 60000))
      throw Error("invalid_cognitive_artifact_backup_configuration");
    jobs.push({job_id:"backup:cognitive-artifacts-capture",kind:"script",interval_ms:capture_interval_ms,enabled:true,
      config:{script:"operium/scripts/ops/cognitive-artifact-backup.js",args:["capture",backup.repo_root,root]}});
    jobs.push({job_id:"backup:cognitive-artifacts-forward",kind:"script",interval_ms:forward_interval_ms,enabled:true,
      config:{script:"operium/scripts/ops/cognitive-artifact-backup.js",args:["forward",backup.repo_root,root,JSON.stringify(peers)]}});
  }
  const recovery = node.recovery_observer;
  if (recovery?.enabled && Array.isArray(recovery.targets)) {
    jobs.push({
      job_id: "recovery:ona-observer",
      kind: "script",
      interval_ms: Number(recovery.cadence_ms || 300000),
      enabled: true,
      config: {
        script: "operium/scripts/ops/recover-ona-observer.js",
        cwd: "operium",
        args: recovery.targets,
      },
    });
  }

  // The local catalogue declares intent; the existing broker independently
  // checks deployment authority. A job registration is not an authority grant.
  const convergence = node.mainline_convergence;
  if (convergence?.enabled === true && node.resource_id === "resource://fracta2" && hostname === "fracta2" && convergence.services?.includes("mcp-cogentia.service")) {
    jobs.push({job_id: "convergence:mcp-cogentia", kind: "script",
      interval_ms: intervalMs, enabled: true,
      config: {script: "operium/scripts/ops/mainline-convergence.js", cwd: "operium",
        github_wake:[{repository:"JeanHuguesRobert/cogentia",event:"push",ref:"refs/heads/main"}]}});
  }

  // Explicit per-node convergence targets use the existing script job and
  // its evidence journal. No new scheduler or deployment authority.
  // The legacy fixed MCP pilot remains registered above.
  if (convergence?.enabled === true &&
      String(node.hostname || "").trim().toLowerCase() === hostname &&
      Array.isArray(convergence.targets)) {
    const ids = new Set(jobs.map(job => job.job_id));
    const enrolled = convergence.targets.filter(t=>t?.enabled===true);
    const graph = new Map(enrolled.map(t=>[t.id,t.forward_to??[]]));
    for (const [id,edges] of graph) {
      if(!Array.isArray(edges)||edges.length>16||new Set(edges).size!==edges.length||
         edges.some(next=>typeof next!=="string"||!graph.has(next)||next===id))
        throw Error("invalid_convergence_forward_target");
    }
    const visiting=new Set(),visited=new Set();
    function visit(id){
      if(visiting.has(id))throw Error("cyclic_convergence_forward_targets");
      if(visited.has(id))return;
      visiting.add(id);for(const next of graph.get(id))visit(next);
      visiting.delete(id);visited.add(id);
    }
    for(const id of graph.keys())visit(id);
    for (const target of convergence.targets) {
      if (!target || target.enabled !== true) continue;
      const { id, script, args = [], interval_ms = intervalMs, github_wake = [] } = target;
      // Exact push bindings are local observation routing, not authority.
      if (!Array.isArray(github_wake) || github_wake.length > 16 ||
          github_wake.some(b=>!b || Object.keys(b).length!==3 ||
            typeof b.repository!=="string" || b.repository.length>256 ||
            !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(b.repository) ||
            b.event!=="push" || typeof b.ref!=="string" ||
            !/^refs\/heads\/[A-Za-z0-9._/-]{1,200}$/.test(b.ref)))
        throw Error("invalid_convergence_github_wake");
      if (typeof id !== "string" || !/^[a-z0-9][a-z0-9._:-]{0,100}$/.test(id) ||
          typeof script !== "string" ||
          !/^(?:cogentia|operium)\/scripts\/ops\/[a-zA-Z0-9_-]+\.m?js$/.test(script) ||
          !Array.isArray(args) || args.length > 32 ||
          !args.every(arg => typeof arg === "string" && arg.length <= 2048) ||
          !Number.isSafeInteger(interval_ms) || interval_ms < 1000)
        throw Error("invalid_mainline_convergence_target");
      const job_id = "convergence:" + id;
      if (ids.has(job_id)) throw Error("duplicate_mainline_convergence_target");
      ids.add(job_id);
      jobs.push({job_id,kind:"script",interval_ms,enabled:true,
        config:{script,args:[...args],
          ...(github_wake.length?{github_wake:github_wake.map(b=>({...b}))}:{}),
          ...(github_wake.length||graph.get(id).length||[...graph.values()].some(edges=>edges.includes(id))
            ?{settle_wakes:true,forward_to:graph.get(id).map(next=>"convergence:"+next)}:{})}});
    }
  }

  const ona = node.operium_node_agent;
  if (ona) {
    const envFiles = uniqueFiles([
      ona.blackboard_env,
      ona.secrets_file,
      env.ONA_ATTRACTOR_ENV_FILE,
      env.ONA_HEARTBEAT_ENV_FILE,
      path.join(resolveSecretsDir(env), "ona-blackboard.env"),
      path.join(resolveSecretsDir(env), "ona-heartbeat.env"),
      path.join(os.homedir(), "srv", "cogentia", "secrets", "ona-heartbeat.env"),
    ]);
    if (envFiles.length || env.COGENTIA_BLACKBOARD_URL) {
      jobs.push({
        job_id: "heartbeat:operium-node",
        kind: "ona.heartbeat",
        interval_ms: intervalMs,
        enabled: true,
        config: { env_files: envFiles },
      });
    }
  }

  const gateway = node.agent_gateway;
  if (gateway?.heartbeat_script) {
    const envFiles = gatewayEnvFiles(gateway, env);
    jobs.push({
      job_id: "heartbeat:agent-gateway",
      kind: "script",
      interval_ms: intervalMs,
      enabled: fileExists(gateway.blackboard_env) || Boolean(env.COGENTIA_BLACKBOARD_URL),
      config: {
        script: gateway.heartbeat_script,
        env_files: envFiles,
        cwd: "cogentia",
      },
    });
  }

  const bb = node.blackboard;
  if (bb?.attractor_id || bb?.attractor_id_planned) {
    const secretsDir = resolveSecretsDir(env);
    const attractorEnv = path.join(secretsDir, `attractor-${hostname}.env`);
    const envFiles = uniqueFiles([
      bb.env_file,
      attractorEnv,
      ...catalogueSecretPaths(node, ["attractor", "blackboard-upsert", "retrieval"]),
      env.COGENTIA_ATTRACTOR_ENV_FILE,
      path.join(os.homedir(), "srv", "cogentia", "secrets", `attractor-${hostname}.env`),
    ]);
    jobs.push({
      job_id: "heartbeat:retrieval-inline",
      kind: "script",
      interval_ms: intervalMs,
      enabled: envFiles.some(fileExists),
      config: {
        script: bb.heartbeat_script || DEFAULT_ATTRACTOR_SCRIPT,
        env_files: envFiles,
        cwd: "cogentia",
      },
    });
  }

  return jobs;
}

function normalizeJob(raw, defaultIntervalMs) {
  return {
    job_id: String(raw.job_id).trim(),
    kind: String(raw.kind || "script").trim(),
    interval_ms: Number(raw.interval_ms || raw.intervalMs || defaultIntervalMs),
    enabled: raw.enabled !== false,
    config: raw.config && typeof raw.config === "object" ? raw.config : {},
  };
}

function dedupeJobs(jobs) {
  const seen = new Map();
  for (const job of jobs) {
    seen.set(job.job_id, job);
  }
  return [...seen.values()];
}

export function resolveScriptPath(scriptRef, env = process.env) {
  const ref = String(scriptRef || "").trim().replace(/\\/g, "/");
  if (!ref) return null;

  const absolute = path.resolve(expandHome(ref));
  if (fs.existsSync(absolute)) return absolute;

  const cogentiaRoot = resolveCogentiaRoot(env);
  const candidates = [];

  if (ref.startsWith("cogentia/") && cogentiaRoot) {
    candidates.push(path.join(path.dirname(cogentiaRoot), ref));
    candidates.push(path.join(cogentiaRoot, "..", ref.replace(/^cogentia\//, "")));
  }
  if (ref.startsWith("operium/")) {
    candidates.push(path.join(operiumRoot, ref.replace(/^operium\//, "")));
    if (cogentiaRoot) {
      candidates.push(path.join(path.dirname(cogentiaRoot), ref));
    }
  }
  if (cogentiaRoot) {
    candidates.push(path.join(cogentiaRoot, ref));
    candidates.push(path.join(cogentiaRoot, "scripts", "ops", path.basename(ref)));
  }
  candidates.push(path.join(operiumRoot, ref));

  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (fs.existsSync(resolved)) return resolved;
  }
  return null;
}

export function resolveJobCwd(cwdHint, env = process.env) {
  const hint = String(cwdHint || "").trim().toLowerCase();
  if (hint === "cogentia") return resolveCogentiaRoot(env);
  if (hint === "operium") return operiumRoot;
  if (cwdHint) {
    const resolved = path.resolve(expandHome(String(cwdHint)));
    if (fs.existsSync(resolved)) return resolved;
  }
  return resolveCogentiaRoot(env) || operiumRoot;
}

function uniqueFiles(files) {
  const seen = new Set();
  const out = [];
  for (const file of files) {
    if (!file) continue;
    const key = path.resolve(expandHome(String(file))).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(expandHome(String(file)));
  }
  return out;
}

function fileExists(filePath) {
  if (!filePath) return false;
  try {
    return fs.existsSync(path.resolve(expandHome(String(filePath))));
  } catch {
    return false;
  }
}

function parseJobList(value) {
  const raw = String(value || "").trim();
  if (!raw || raw === "1" || raw === "true") return null;
  if (raw === "0" || raw === "false") return [];
  return raw.split(/[,;]/).map(part => part.trim()).filter(Boolean);
}

function parseExtraJobs(value) {
  const raw = String(value || "").trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseBooleanEnv(value, fallback) {
  if (value == null || value === "") return fallback;
  const clean = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(clean)) return true;
  if (["0", "false", "no", "off"].includes(clean)) return false;
  return fallback;
}
