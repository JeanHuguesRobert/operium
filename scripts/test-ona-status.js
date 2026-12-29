#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { loadOnaConfig } from "../lib/node-agent/config.js";
import { openNodeMemoryDb } from "../lib/node-agent/db.js";
import { computeHealthScore, applyProbeCycle } from "../lib/node-agent/local-state.js";
import { createProbeWorker } from "../lib/node-agent/probe-worker.js";
import { buildNodeStatus } from "../lib/node-agent/status.js";
import { createOnaHttpServer, startOnaHttpServer } from "../lib/node-agent/http-server.js";
import { gatewayProbeUrl, probeOnaServices } from "../lib/probes.js";

const servers = [];
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "operium-ona-status-"));
const dbPath = path.join(tmpDir, "node_memory.sqlite");

try {
  const onaPort = await startMockService({ ok: true, service: "operium-node-agent" });
  const gatewayEnv = path.join(tmpDir, "gateway.env");
  fs.writeFileSync(gatewayEnv, "AGENT_GATEWAY_TOKEN=fixture-gateway\n");
  const gatewayPort = await startMockService({ ok: true, service: "agent-cli-gateway" }, "Bearer fixture-gateway");
  const inoxPort = await startMockService({ ok: true, service: "inox-serve" });
  const guidePort = await startMockService({
    ok: true,
    service: "fractavolta-guide",
    context: { semantic_retrieval: { state: "nominal" } },
  });
  const degradedGuidePort = await startMockService({
    ok: true,
    service: "fractavolta-guide",
    context: { semantic_retrieval: { state: "degraded" } },
    effectiveness:{schema:"cogentia.guide-effectiveness/v1",state:"degraded_observed",completed:3,
      outcomes:{synthesis_candidate:1,documentary_leads:2},latest:{reason:"guide_daily_ceiling"}}
  });
  const aggregatorPort = await startMockService({
    ok: true,
    schema: "operium.up.v1",
    role: "runtime-aggregator",
  });

  const catalogue = {
    ok: true,
    nodes: [{
      resource_id: "resource://test-thinkpad",
      hostname: "test-thinkpad",
      capabilities: ["agent.cli.gateway", "inox-serve"],
      agent_gateway: { port: gatewayPort, secrets_file: gatewayEnv },
      transport: {
        local_url: `http://127.0.0.1:${inoxPort}`,
        inox_serve_port: inoxPort,
      },
    }],
  };

  const cycle = await probeOnaServices(catalogue, {
    hostname: "test-thinkpad",
    onaPort,
    env: {
      COGENTIA_BLACKBOARD_URL: `http://127.0.0.1:${aggregatorPort}/ops/blackboard`,
      COGENTIA_API_KEY: "fixture-unrelated",
      ONA_GUIDE_HEALTH_URL: `http://127.0.0.1:${guidePort}/guide/health`,
    },
    timeoutMs: 3000,
  });

  assert.equal(cycle.catalogue_node, "test-thinkpad");
  assert.equal(cycle.resource_id, "resource://test-thinkpad");
  assert.equal(gatewayProbeUrl(catalogue.nodes[0]), `http://127.0.0.1:${gatewayPort}/health?quick=1`);
  assert.equal(gatewayProbeUrl({
    agent_gateway: { bind: "tailscale", port: 8793 },
    transport: { tailscale_ip: "100.122.121.68" },
  }), "http://100.122.121.68:8793/health?quick=1");

  const kinds = cycle.probes.map(probe => probe.probe_kind);
  assert.deepEqual(kinds, ["ona", "gateway", "inox", "guide_semantic", "guide_effectiveness", "aggregator"]);
  assert.ok(cycle.probes.every(probe => probe.skipped || probe.ok === true));

  const degradedGuideCycle = await probeOnaServices(catalogue, {
    hostname: "test-thinkpad",
    onaPort,
    env: { ONA_GUIDE_HEALTH_URL: `http://127.0.0.1:${degradedGuidePort}/guide/health` },
    timeoutMs: 3000,
  });
  const degradedGuide = degradedGuideCycle.probes.find(probe => probe.probe_kind === "guide_semantic");
  assert.equal(degradedGuide.ok, false);
  assert.equal(degradedGuide.result.error, "guide_semantic_retrieval_degraded");
  const effectiveness=degradedGuideCycle.probes.find(p=>p.probe_kind==="guide_effectiveness");
  assert.equal(effectiveness.ok,false);assert.equal(effectiveness.result.documentary_leads,2);
  assert.equal(effectiveness.result.latest_reason,"guide_daily_ceiling");
  const unknown=cycle.probes.find(p=>p.probe_kind==="guide_effectiveness");
  assert.equal(unknown.ok,null);assert.equal(unknown.skipped,true);
  assert.equal(unknown.result.synthesis_candidates,null);
  assert.equal(effectiveness.result.documentary_orientation,0);
  assert.equal(effectiveness.result.measured_native_neurons,null);
  const expectedPort=await startMockService({ok:true,service:"fractavolta-guide",
    context:{semantic_retrieval:{state:"unknown"}},
    effectiveness:{schema:"cogentia.guide-effectiveness/v1",state:"degraded_observed",assessment:"expected_test_only",
      completed:1,outcomes:{documentary_leads:1},qualification:{matched_expected_tests:1,unqualified:0},
      latest:{reason:"guide_resident_not_enabled",at:"2026-12-28T15:05:27.294Z"}}});
  const expectedCycle=await probeOnaServices(catalogue,{hostname:"test-thinkpad",onaPort,
    env:{ONA_GUIDE_HEALTH_URL:`http://127.0.0.1:${expectedPort}/guide/health`},timeoutMs:3000});
  const sem=expectedCycle.probes.find(p=>p.probe_kind==="guide_semantic");
  assert.equal(sem.ok,null);assert.equal(sem.skipped,true);assert.equal(sem.result.semantic_retrieval,"unknown");
  const effect=expectedCycle.probes.find(p=>p.probe_kind==="guide_effectiveness");
  assert.equal(effect.ok,null);assert.equal(effect.skipped,true);assert.equal(effect.result.state,"expected_test_only");
  assert.equal(effect.result.history_state,"degraded_observed");assert.equal(effect.result.matched_expected_tests,1);
  assert.equal(effect.result.documentary_leads,1);assert.equal(effect.result.synthesis_candidates,0);
  assert.equal(effect.result.latest_at,"2026-12-28T15:05:27.294Z");

  const failedCycle = {
    probes: [
      { probe_kind: "ona", ok: true, skipped: false },
      { probe_kind: "gateway", ok: false, skipped: false },
      { probe_kind: "inox", ok: true, skipped: false },
    ],
    probed_at: new Date().toISOString(),
  };
  assert.equal(computeHealthScore(failedCycle.probes, catalogue), 2);
  assert.equal(computeHealthScore(cycleAllOk(), catalogue), 4);

  const { db } = openNodeMemoryDb({
    dbPath,
    nodeId: "resource://test-thinkpad",
    hostname: "test-thinkpad",
  });

  const summary = applyProbeCycle(db, cycle, {
    catalogue,
    nodeId: "resource://test-thinkpad",
    hostname: "test-thinkpad",
  });
  assert.ok(summary.health_score >= 3);
  assert.equal(summary.probe_count, 5);

  const probeRows = db.prepare("SELECT COUNT(*) AS count FROM probe_history").get();
  assert.equal(Number(probeRows.count), 5);

  const config = loadOnaConfig({
    ONA_COP_DELIVERY: "0",
    ONA_BIND: "127.0.0.1",
    ONA_PORT: String(onaPort),
    ONA_HOSTNAME: "test-thinkpad",
    ONA_NODE_ID: "resource://test-thinkpad",
    ONA_READ_TOKEN: "read-test-token",
  });

  const status = buildNodeStatus({
    config,
    db,
    startedAt: new Date().toISOString(),
    nodeId: "resource://test-thinkpad",
  });
  assert.equal(status.schema, "operium.node.status.v1");
  assert.equal(status.node_id, "resource://test-thinkpad");
  assert.equal(status.hostname, "test-thinkpad");
  assert.ok(status.probes.applicable_count >= 1);
  assert.ok(status.sqlite_stats.probe_history >= 4);

  const worker = createProbeWorker({
    db,
    config: {
      ...config,
      port: onaPort,
      registryPath: path.join(tmpDir, "missing-registry.yaml"),
      env: {
        ...config.env,
        COGENTIA_BLACKBOARD_URL: `http://127.0.0.1:${aggregatorPort}/ops/blackboard`,
      },
    },
  });

  const workerResult = await worker.runCycle({
    probe: false,
  });
  assert.equal(workerResult.ok, true);
  assert.equal(workerResult.cycle.probes.filter(probe => probe.skipped).length, 6);

  const sourceAtStartup={operium:{branch:"main",revision:"a".repeat(40),dirty:false}};
  const httpServer = createOnaHttpServer({
    config,
    db,
    startedAt: new Date().toISOString(),
    sourceAtStartup,
    getNodeId: () => "resource://test-thinkpad",
  });
  const apiPort = await listenEphemeral(httpServer);
  const apiHealth = await fetchJson(`http://127.0.0.1:${apiPort}/health`, {
    headers: { Authorization: "Bearer read-test-token" },
  });
  assert.deepEqual(apiHealth.source_at_startup,sourceAtStartup);
  assert.deepEqual(apiHealth.configuration_at_startup,{jobs_enabled:true});
  assert.deepEqual(status.configuration_at_startup,{jobs_enabled:true});
  // A disabled value is evidence too; neither env nor tokens are projected.
  const disabledConfig=loadOnaConfig({...config.env,ONA_JOBS:"0"});
  const disabledServer=createOnaHttpServer({config:disabledConfig,db});
  const disabledPort=await listenEphemeral(disabledServer);
  const disabledHealth=await fetchJson(`http://127.0.0.1:${disabledPort}/health`);
  assert.deepEqual(disabledHealth.configuration_at_startup,{jobs_enabled:false});
  assert.equal(JSON.stringify(disabledHealth).includes("read-test-token"),false);

  const apiStatus = await fetchJson(`http://127.0.0.1:${apiPort}/node/status`, {
    headers: { Authorization: "Bearer read-test-token" },
  });
  assert.equal(apiStatus.schema, "operium.node.status.v1");
  assert.deepEqual(apiStatus.configuration_at_startup,apiHealth.configuration_at_startup);
  assert.equal(apiStatus.node_id, "resource://test-thinkpad");
  assert.ok(Array.isArray(apiStatus.probes.items));
  assert.equal(typeof apiStatus.resources.storage.available, "boolean");
  assert.ok(apiStatus.resources.storage_trend.state);
  assert.ok(apiStatus.resources.homeostasis.state);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM event_log WHERE kind = 'ona.homeostasis_transition'").get().count, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM event_log WHERE kind = 'ona.storage_sample'").get().count,
    apiStatus.resources.storage.available ? 1 : 0);

  db.close();
  console.log(JSON.stringify({
    ok: true,
    tests: [
      "probeOnaServices",
      "computeHealthScore",
      "applyProbeCycle",
      "buildNodeStatus",
      "probeWorker",
      "node_status_http",
    ],
  }, null, 2));
} finally {
  for (const server of servers) {
    await new Promise((resolve) => server.close(resolve));
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

function cycleAllOk() {
  return [
    { probe_kind: "ona", ok: true, skipped: false },
    { probe_kind: "gateway", ok: true, skipped: false },
    { probe_kind: "inox", ok: true, skipped: false },
    { probe_kind: "aggregator", ok: true, skipped: false },
  ];
}

function startMockService(body, expectedAuth) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const authorized = !expectedAuth || req.headers.authorization === expectedAuth;
      const payload = JSON.stringify(authorized ? body : {ok:false,error:"unauthorized"});
      res.writeHead(authorized ? 200 : 401, { "Content-Type": "application/json" });
      res.end(payload);
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      servers.push(server);
      resolve(address.port);
    });
  });
}

function listenEphemeral(server) {
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("invalid_listen_address"));
        return;
      }
      servers.push(server);
      resolve(address.port);
    });
    server.on("error", reject);
  });
}

function fetchJson(url, options = {}) {
  return new Promise((resolve, reject) => {
    const headers = options.headers || {};
    http.get(url, { headers }, (res) => {
      let body = "";
      res.on("data", chunk => { body += chunk; });
      res.on("end", () => {
        try {
          resolve(JSON.parse(body || "{}"));
        } catch (error) {
          reject(error);
        }
      });
    }).on("error", reject);
  });
}
