import { observeWhatsappHealth } from "./node-agent/whatsapp-health.js";
import { gatewayEnvFiles, loadEnvFiles } from "./node-agent/job-env.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { defaultAggregatorUrl, tailscaleExecutable } from "./paths.js";

const execFileAsync = promisify(execFile);

export async function fetchJson(url, options = {}) {
  const timeoutMs = Number(options.timeoutMs || 25000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      method: options.method || "GET",
      headers: { Accept: "application/json", ...(options.headers || {}) },
      body: options.body,
    });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { ok: false, error: "invalid_json", raw: text.slice(0, 200) };
    }
    return {
      ok: response.ok,
      status: response.status,
      url,
      body,
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      url,
      body: { ok: false, error: error?.name === "AbortError" ? "timeout" : error.message },
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeTailscale(options = {}) {
  const executable = options.executable || tailscaleExecutable();
  try {
    const { stdout } = await execFileAsync(executable, ["status", "--json"], {
      timeout: Number(options.timeoutMs || 5000),
      windowsHide: true,
    });
    const parsed = JSON.parse(stdout);
    const selfNode = parsed.Self || {};
    const peers = Object.values(parsed.Peer || {}).map(peer => ({
      hostname: peer.HostName || peer.DNSName || null,
      tailscale_ip: Array.isArray(peer.TailscaleIPs) ? peer.TailscaleIPs[0] : null,
      online: Boolean(peer.Online),
      active: peer.Active || null,
      exit_node: Boolean(peer.ExitNode),
      last_seen: peer.LastSeen || null,
    }));
    return {
      ok: true,
      available: true,
      tailnet: selfNode.TailscaleUUID ? parsed.CurrentTailnet?.Name || null : null,
      hostname: selfNode.HostName || null,
      tailscale_ip: Array.isArray(selfNode.TailscaleIPs) ? selfNode.TailscaleIPs[0] : null,
      peers,
    };
  } catch (error) {
    return {
      ok: false,
      available: false,
      error: error.code === "ENOENT" ? "tailscale_not_installed" : error.message,
      peers: [],
    };
  }
}

export async function probeHttpHealth(url, options = {}) {
  const started = Date.now();
  const result = await fetchJson(url, options);
  const latencyMs = Date.now() - started;
  const healthy = result.ok && result.body?.ok !== false;
  return {
    ok: healthy,
    url,
    status: result.status,
    body: result.body,
    latency_ms: latencyMs,
    error: healthy ? null : result.body?.error || `http_${result.status}`,
  };
}

function skippedProbe(probeKind, reason) {
  return {
    probe_kind: probeKind,
    target: null,
    ok: null,
    skipped: true,
    skip_reason: reason,
    latency_ms: null,
    result: null,
  };
}

/**
 * ONA v1 self-probe matrix — gateway, aggregator, inox, ona self.
 * See operium/docs/operium-node-agent.md § v1 self-probe matrix.
 */
export async function probeOnaServices(catalogue, options = {}) {
  const env = options.env || process.env;
  const timeoutMs = Number(options.timeoutMs || 5000);
  const onaPort = Number(options.onaPort || env.ONA_PORT || 8794);
  const hostname = String(
    options.hostname
    || env.ONA_HOSTNAME
    || env.COMPUTERNAME
    || env.HOSTNAME
    || "",
  ).trim().toLowerCase();

  const node = resolveCatalogueNodeForProbe(catalogue, {
    hostname,
    tailscaleIp: options.tailscaleIp || null,
  });

  const probes = [];

  probes.push(await runOnaProbe("ona", `http://127.0.0.1:${onaPort}/health`, timeoutMs, options));

  if (node?.agent_gateway || node?.capabilities?.includes("agent.cli.gateway")) {
    const gatewayUrl = gatewayProbeUrl(node);
    // Gateway requires Bearer (COGENTIA_API_KEY / AGENT_GATEWAY_TOKEN). Unauthenticated
    // probes always 401 → false "degraded" (OP-BUG-001). See agent-gateway.js.
    // Only the colocated gateway probe receives the gateway-scoped header.
    // Use the same enrolled file references as its heartbeat job.
    let gatewayEnv;
    try { gatewayEnv = loadEnvFiles(gatewayEnvFiles(node.agent_gateway, env), env); }
    catch { gatewayEnv = null; }
    if (!gatewayEnv) {
      probes.push({probe_kind:"gateway",target:gatewayUrl,ok:false,skipped:false,latency_ms:null,
        result:{status:0,error:"gateway_configuration_unavailable",service:null}});
    } else probes.push(await runOnaProbe(
      "gateway",
      gatewayUrl,
      timeoutMs,
      { ...options, headers: { ...gatewayAuthHeaders(gatewayEnv), ...(options.headers || {}) } },
    ));
  } else {
    probes.push(skippedProbe("gateway", "no_agent_gateway_in_catalogue"));
  }

  const inoxBase = String(node?.transport?.local_url || "").trim()
    || (node?.transport?.inox_serve_port
      ? `http://127.0.0.1:${node.transport.inox_serve_port}`
      : (node?.capabilities?.includes("inox-serve") ? "http://127.0.0.1:8792" : ""));
  if (inoxBase) {
    probes.push(await runOnaProbe("inox", `${inoxBase.replace(/\/$/, "")}/health`, timeoutMs, options));
  } else {
    probes.push(skippedProbe("inox", "no_inox_in_catalogue"));
  }

  const guideHealthUrl = String(env.ONA_GUIDE_HEALTH_URL || "").trim();
  if (guideHealthUrl) {
    probes.push(...await runGuideProbes(guideHealthUrl, timeoutMs, options));
  } else {
    probes.push(skippedProbe("guide_semantic", "no_guide_health_url"));
    probes.push(skippedProbe("guide_effectiveness", "no_guide_health_url"));
  }

  // Discover local instances without contacting a remote WhatsApp account.
  if (options.probe !== false && (options.observeWhatsapp || (options.hostname === undefined || hostname === String(env.ONA_HOSTNAME || process.env.HOSTNAME || "").toLowerCase()))) {
    const observation = await (options.observeWhatsapp || observeWhatsappHealth)({ timeoutMs, expected: options.whatsappExpected === true });
    if (!observation.skipped) probes.push({ probe_kind:"whatsapp", target:"systemd:agent-john-whatsapp.service", ok:observation.state === "connected", skipped:false, latency_ms:observation.round_trip_ms ?? null, result:observation });
  }

  const blackboardUrl = String(env.COGENTIA_BLACKBOARD_URL || "").trim();
  const aggregatorUrl = String(env.OPERIUM_AGGREGATOR_URL || defaultAggregatorUrl(env)).replace(/\/$/, "");
  let aggregatorTarget = null;
  if (blackboardUrl) {
    try {
      aggregatorTarget = `${new URL(blackboardUrl).origin}/ops/status`;
    } catch {
      aggregatorTarget = null;
    }
  }
  if (!aggregatorTarget && aggregatorUrl) {
    aggregatorTarget = `${aggregatorUrl}/ops/status`;
  }
  if (aggregatorTarget) {
    probes.push(await runOnaProbe("aggregator", aggregatorTarget, timeoutMs, options));
  } else {
    probes.push(skippedProbe("aggregator", "no_aggregator_url"));
  }

  return {
    hostname,
    catalogue_node: node?.hostname || null,
    resource_id: node?.resource_id || null,
    probes,
    probed_at: new Date().toISOString(),
  };
}

/**
 * Return the address an ONA should use to reach its colocated Agent Gateway.
 * A `tailscale` bind deliberately does not listen on loopback, so probing
 * 127.0.0.1 would report a healthy gateway as down on the ThinkPad.
 */
export function gatewayProbeUrl(node) {
  const port = Number(node?.agent_gateway?.port || 8793);
  const bind = String(node?.agent_gateway?.bind || "loopback").trim().toLowerCase();
  const tailscaleIp = String(node?.transport?.tailscale_ip || "").trim();
  const host = bind === "tailscale" && tailscaleIp ? tailscaleIp : "127.0.0.1";
  return `http://${host}:${port}/health?quick=1`;
}

/**
 * Auth for agent-cli-gateway health probes (OP-BUG-001).
 * Prefer scoped ONA_GATEWAY_TOKEN, then AGENT_GATEWAY_TOKEN as used by the heartbeat.
 * Lab fallback: hard sesame "sesame" (observed live on fracta gateway 2026-07;
 * distinct from desk sesame42 used by ONA mesh-open admin POST).
 */
export function gatewayAuthHeaders(env = process.env) {
  const token = String(
    env.ONA_GATEWAY_TOKEN
    || env.AGENT_GATEWAY_TOKEN
    || env.COGENTIA_API_KEY
    || "sesame",
  ).trim();
  if (!token) return {};
  return { Authorization: `Bearer ${token}` };
}

async function runOnaProbe(probeKind, target, timeoutMs, options = {}) {
  if (options.probe === false) {
    return skippedProbe(probeKind, "probe_disabled");
  }
  const result = await probeHttpHealth(target, { timeoutMs, ...options });
  return {
    probe_kind: probeKind,
    target,
    ok: result.ok === true,
    skipped: false,
    latency_ms: result.latency_ms,
    result: {
      status: result.status,
      error: result.error,
      service: result.body?.service || null,
    },
  };
}

async function runGuideProbes(target, timeoutMs, options = {}) {
  if (options.probe === false) return ["guide_semantic","guide_effectiveness"].map(k=>skippedProbe(k,"probe_disabled"));
  const started = Date.now();
  const result = await fetchJson(target, { timeoutMs, ...options });
  const semantic = result.body?.context?.semantic_retrieval || {};
  const state = ["nominal","degraded"].includes(semantic.state)?semantic.state:"unknown";
  const semanticUnknown=result.ok&&state==="unknown";
  const ok = semanticUnknown?null:result.ok&&state==="nominal";
  const semanticProbe={
    probe_kind:"guide_semantic",target,ok,skipped:semanticUnknown,
    skip_reason:semanticUnknown?"no_semantic_observation":null,latency_ms:Date.now()-started,
    result:{status:result.status,error:ok||semanticUnknown?null:(state==="degraded"?"guide_semantic_retrieval_degraded":result.body?.error||`http_${result.status}`),
      service:result.body?.service||null,semantic_retrieval:state}
  };
  const e=result.body?.effectiveness;
  const valid=e?.schema==="cogentia.guide-effectiveness/v1";
  const states=["degraded_observed","attention_required","synthesis_observed","unknown"];
  const historyState=valid&&states.includes(e.state)?e.state:"unknown";
  const assessment=valid&&[...states,"expected_test_only"].includes(e.assessment)?e.assessment:historyState;
  const eState=assessment==="expected_test_only"&&!(e.qualification?.matched_expected_tests>0&&e.qualification?.unqualified===0&&e.qualification.matched_expected_tests===e.completed)?historyState:assessment;
  const n=x=>Number.isSafeInteger(x)&&x>=0?x:null;
  const code=x=>typeof x==="string"&&/^[a-z][a-z0-9_.-]{0,95}$/.test(x)?x:null;
  const neutral=result.ok&&["unknown","expected_test_only"].includes(eState);
  const completed=valid?n(e.completed):null;
  const outcomeCount=k=>completed>0&&e.outcomes&&typeof e.outcomes==="object"
    ?(Object.hasOwn(e.outcomes,k)?n(e.outcomes[k]):0):null;
  const effectProbe={probe_kind:"guide_effectiveness",target,ok:neutral?null:result.ok&&eState==="synthesis_observed",
    skipped:neutral,skip_reason:neutral?(eState==="expected_test_only"?"expected_degradation_test_only":"no_effectiveness_observation"):null,latency_ms:Date.now()-started,
    result:{state:eState,history_state:historyState,completed,synthesis_candidates:outcomeCount("synthesis_candidate"),
      documentary_leads:outcomeCount("documentary_leads"),documentary_orientation:outcomeCount("documentary_orientation"),
      interrupted:outcomeCount("interrupted"),matched_expected_tests:valid?n(e.qualification?.matched_expected_tests):null,
      unqualified:valid?n(e.qualification?.unqualified):null,
      measured_native_receipts:n(e?.measured_native_receipts),
      measured_native_neurons:typeof e?.measured_native_neurons==="number"&&Number.isFinite(e.measured_native_neurons)&&e.measured_native_neurons>=0?e.measured_native_neurons:null,
      observed_at:typeof e?.observed_at==="string"?e.observed_at.slice(0,40):null,
      coverage:code(e?.coverage),latest_at:typeof e?.latest?.at==="string"?e.latest.at.slice(0,40):null,
      latest_reason:code(e?.latest?.reason),error:!result.ok?"guide_health_unreachable":null}};
  return [semanticProbe,effectProbe];
}

function resolveCatalogueNodeForProbe(catalogue, options = {}) {
  const nodes = Array.isArray(catalogue?.nodes) ? catalogue.nodes : [];
  const hostname = String(options.hostname || "").trim().toLowerCase();
  if (hostname) {
    const exact = nodes.find(node => String(node.hostname || "").toLowerCase() === hostname);
    if (exact) return exact;
  }
  if (options.tailscaleIp) {
    const byIp = nodes.find(node => node.transport?.tailscale_ip === options.tailscaleIp);
    if (byIp) return byIp;
  }
  return null;
}

export async function probeLocalServices(catalogue, options = {}) {
  const localHostname = options.hostname || process.env.COMPUTERNAME || process.env.HOSTNAME || null;
  const localNode = catalogue.nodes.find(node => node.hostname === localHostname)
    || catalogue.nodes.find(node => node.role === "capable-retrieval-host")
    || null;

  const services = {};
  const localUrl = localNode?.transport?.local_url;
  if (localUrl && options.probe !== false) {
    services.inox_serve = await probeHttpHealth(`${String(localUrl).replace(/\/$/, "")}/health`, options);
  }

  return {
    hostname: localHostname,
    local_node: localNode?.hostname || null,
    services,
  };
}
