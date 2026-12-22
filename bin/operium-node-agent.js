#!/usr/bin/env node

import { loadOnaConfig } from "../lib/node-agent/config.js";
import { syncLocalIdentity } from "../lib/node-agent/local-state.js";
import { appendEventLog, openNodeMemoryDb } from "../lib/node-agent/db.js";
import { createOnaHttpServer, startOnaHttpServer } from "../lib/node-agent/http-server.js";
import { createJobScheduler } from "../lib/node-agent/job-scheduler.js";
import { createProbeWorker } from "../lib/node-agent/probe-worker.js";
import { resolveNodeMemoryPath, resolveOnaLogPath } from "../lib/node-agent/paths.js";
import { DatabaseSync } from "node:sqlite";
import { completePendingRestartActions } from "../lib/node-agent/management-actions.js";
import { attachNavigationAssistantGateway } from "../lib/node-agent/navigation-gateway.js";
import { attachCommissionedWorkWake } from "../lib/node-agent/commissioned-work-wake.js";

const startedAt = new Date().toISOString();
// Published source observation at startup; no repository version selection.
const sourceAtStartup = import.meta.url === "file:///srv/cogentia/repos/operium/bin/operium-node-agent.js"
  ? (await import("../../cogentia/scripts/lib/mcp-source-observation.js")).observeMcpSources(undefined,undefined,{publishedOnly:true})
  : null;

function printHelp() {
  console.log(`operium-node-agent — FractaNode control-plane daemon

Usage:
  node bin/operium-node-agent.js
  ONA_COP_DELIVERY=0 node bin/operium-node-agent.js

Environment:
  ONA_BIND              listen address (default 127.0.0.1)
  ONA_PORT              listen port (default 8794)
  ONA_HOSTNAME          catalogue hostname override
  ONA_NODE_ID           node id override (default resource://<hostname>)
  ONA_PROBE_INTERVAL_MS probe interval (default 180000)
  ONA_PROBE_TIMEOUT_MS  per-probe timeout (default 5000)
  ONA_JOBS              enable in-process job scheduler (default 1; 0 to disable)
  ONA_JOB_TICK_MS       scheduler tick interval (default 15000)
  ONA_JOB_INTERVAL_MS   default heartbeat job interval (default 180000)
  ONA_JOB_TIMEOUT_MS    per-job timeout (default 120000)
  ONA_COMMISSIONED_WORK_WAKE  project and dispatch existing funded COP work (default 0)
  COGENTIA_COMMISSIONED_WAKE_IDENTITY_FILE  explicit owner-only JHN service identity reference
                        requires configured canonical standing mission and work stores; no new grant
  ONA_COP_DELIVERY      enable COP outbox delivery (default 1)
  ONA_PEER_TOKEN        required when ONA_COP_DELIVERY=1
  ONA_READ_TOKEN        read API bearer token (optional if ONA_MESH_OPEN_READ=1)
  ONA_ADMIN_TOKEN       admin API bearer token
  ONA_MESH_OPEN_READ    allow unauthenticated GET status/SOMA read (Tailscale trust; default 0)
  OPERIUM_REGISTRY      catalogue YAML path
  COGENTIA_BLACKBOARD_URL  aggregator probe target
  COGENTIA_OPS_STATE_DIR  ops state directory
  ONA_DB_PATH           sqlite path override
  ONA_LOG_PATH          structured log file path
  ONA_HEALTH_PUBLIC     allow unauthenticated /health when bind != loopback
  OPERIUM_GRAPH_DB      optional SQLite Corpus graph cache path
  ONA_NAV_ASSIST_GATEWAY  hold local navigation-assistant extension (default 1)
  ONA_NAV_ASSIST_GATEWAY_PORT  loopback port (default 8765)
  OPERIUM_COGENTIA_ROOT sibling Cogentia checkout for the gateway module

Endpoints:
  GET /health
  GET /.well-known/soma  (safe SOMA descriptor; public with ONA_HEALTH_PUBLIC=1)
  GET /soma/vocabulary  (SOMA semantics; public with ONA_HEALTH_PUBLIC=1)
  GET /soma/object      (managed node; read token or ONA_MESH_OPEN_READ=1)
  GET /soma/observations (samples; read token or ONA_MESH_OPEN_READ=1)
  GET /soma/actions     (definitions; read token or ONA_MESH_OPEN_READ=1)
  POST /soma/actions/observation.refresh (admin token)
  POST /soma/actions/agent.restart (admin token; ONA only)
  GET /node/status      (read token or ONA_MESH_OPEN_READ=1)
  GET /node/peers       (?fresh=1 for fresh attractors only)
  GET /node/snapshot    (full local projection)
  GET /node/drift       (catalogue drift for this node)
  GET /node/logs        (?kind=&limit=&since=)
  POST /node/probe      (ONA_ADMIN_TOKEN)
  POST /node/cop        (ONA_PEER_TOKEN or ONA_ADMIN_TOKEN)
  GET /graph/*           read-only Corpus graph routes (read token when public)
  La Nasa (mesh-open desk UI, no CGI):
  GET /  /index.html /boot.html /simple.html
  GET /cgi-bin/fleet | /nasa/fleet
  GET /cgi-bin/node?host= | /nasa/node?host=
  GET|POST /cgi-bin/action?host=&name= | /nasa/action
  GET /status.json  /cgi-bin/home
  Env: ONA_NASA_STATIC  ONA_NASA_CACHE_DIR  ONA_MESH_DESK_SESAME
`);
}

async function main() {
  if (process.argv.includes("-h") || process.argv.includes("--help")) {
    printHelp();
    process.exit(0);
  }

  let config;
  try {
    config = loadOnaConfig();
  } catch (error) {
    console.error(JSON.stringify({
      ok: false,
      error: error.code || "config_failed",
      message: error.message || null,
    }, null, 2));
    process.exit(1);
  }

  const { db, dbPath, migration } = openNodeMemoryDb({
    env: config.env,
    nodeId: config.nodeId,
    hostname: config.hostname,
  });
  const incarnation = `ona:${config.hostname}:${startedAt}`;
  const completedRestarts = completePendingRestartActions(db, incarnation);
  let graphDb = null;
  if (process.env.OPERIUM_GRAPH_DB) {
    graphDb = new DatabaseSync(process.env.OPERIUM_GRAPH_DB);
  }

  const worker = createProbeWorker({ db, config });
  const server = createOnaHttpServer({
    config,
    db,
    graphDb,
    startedAt,
    sourceAtStartup,
    getNodeId: () => worker.getIdentity().node_id,
    runProbe: (options) => worker.runCycle(options),
    incarnation,
  });
  // The first probe includes GET /health of THIS ONA instance. The HTTP
  // listener must already be accepting connections, or a routine restart
  // falsely marks an otherwise healthy node as degraded for an entire cycle.
  const listen = await startOnaHttpServer(server, config);
  const initial = await worker.runCycle();
  syncLocalIdentity(db, initial.identity);

  appendEventLog(db, "ona.started", {
    node_id: initial.identity.node_id,
    hostname: initial.identity.hostname,
    db_path: dbPath,
    migration,
    log_path: resolveOnaLogPath(config.env),
    memory_path: resolveNodeMemoryPath(config.env),
    initial_probe: initial.summary,
  });
  worker.start();

  const navigationGateway = await attachNavigationAssistantGateway({
    env: config.env,
    instance: config.hostname,
  });
  appendEventLog(db, "ona.navigation_gateway", {
    skipped: navigationGateway.skipped,
    listening: navigationGateway.listening,
    deferred: navigationGateway.deferred,
    reason: navigationGateway.reason || null,
    port: navigationGateway.port || null,
    instance: navigationGateway.instance || null,
  });

  const commissionedWake = await attachCommissionedWorkWake({
    env:config.env,node_id:config.nodeId,
  });
  appendEventLog(db,"ona.commissioned_work_wake",{
    enabled:commissionedWake.enabled,reason:commissionedWake.reason||null,
  });
  let jobScheduler = null;
  if (config.jobsEnabled) {
    jobScheduler = createJobScheduler({ db, config, runCommissionedWake:commissionedWake.handler,
      listCommissionedWakes:commissionedWake.listWakes });
    jobScheduler.start();
    appendEventLog(db, "ona.jobs_started", {
      jobs: jobScheduler.listJobs().map(job => ({
        job_id: job.job_id,
        kind: job.kind,
        enabled: job.enabled,
      })),
    });
  }

  console.error(JSON.stringify({
    ok: true,
    service: "operium-node-agent",
    url: listen.url,
    node_id: worker.getIdentity().node_id,
    hostname: worker.getIdentity().hostname,
    db_path: dbPath,
    schema_version: migration.latest,
    health_score: initial.summary?.health_score ?? null,
    jobs_enabled: config.jobsEnabled,
    scheduled_jobs: jobScheduler?.listJobs().length ?? 0,
    incarnation,
    completed_restart_actions: completedRestarts.length,
    navigation_assistant_gateway: {
      skipped: navigationGateway.skipped,
      listening: navigationGateway.listening,
      deferred: navigationGateway.deferred,
      reason: navigationGateway.reason || null,
      port: navigationGateway.port || null,
    },
  }, null, 2));

  const shutdown = (signal) => {
    jobScheduler?.stop();
    worker.stop();
    navigationGateway.stop();
    appendEventLog(db, "ona.stopping", { signal });
    server.close(async () => {
      try { await commissionedWake.close(); } finally {
        db.close();
        process.exit(0);
      }
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((error) => {
  console.error(JSON.stringify({
    ok: false,
    error: error.code || "boot_failed",
    message: error.message || null,
  }, null, 2));
  process.exit(1);
});
