import { loadRegistry } from "../registry.js";
import { probeOnaServices } from "../probes.js";
import { resolvedIdentity } from "./catalogue.js";
import { applyProbeCycle } from "./local-state.js";
import { appendEventLog, readLocalStateByNodeId } from "./db.js";
import { syncPeersFromBlackboard } from "./peer-sync.js";
import { runTtlSweeper } from "./ttl-sweeper.js";
import { observeStorage, recordStorageSample } from "./storage-health.js";
import { observeHomeostasis, recordHomeostasisTransition } from "./homeostasis.js";
import { deliverCopOutbox } from "./cop-deliverer.js";
import { observeGuideEvidence } from "./guide-evidence-reader.js";

export function createProbeWorker(deps = {}) {
  const db = deps.db;
  const config = deps.config;
  const intervalMs = Number(deps.intervalMs || config.probeIntervalMs || 180_000);
  const probeServices=deps.probeServices||probeOnaServices;
  const readEvidence=deps.observeGuideEvidence||observeGuideEvidence;
  let timer = null;
  let running = false;
  let identity = deps.identity || {
    node_id: config.nodeId,
    hostname: config.hostname,
  };

  async function runCycle(options = {}) {
    if (running) return { ok: false, error: "probe_cycle_in_progress" };
    running = true;
    try {
      const catalogue = loadRegistry({
        registryPath: config.registryPath,
        env: config.env,
      });
      identity = resolvedIdentity(catalogue, config);

      const prior = readLocalStateByNodeId(db, identity.node_id);
      let previous = null;
      try { previous = JSON.parse(prior?.status_json || "{}").probes?.find(p=>p.probe_kind === "whatsapp")?.result || null; } catch { /* no prior evidence */ }
      const cycle = await probeServices(catalogue, {
        env: config.env,
        hostname: identity.hostname,
        onaPort: config.port,
        timeoutMs: config.probeTimeoutMs,
        probe: options.probe,
        observeWhatsapp: options.observeWhatsapp || undefined,
        whatsappExpected: Boolean(previous) || config.env?.ONA_WHATSAPP_EXPECTED === "1",
      });

      const summary = applyProbeCycle(db, cycle, {
        catalogue,
        nodeId: identity.node_id,
        hostname: identity.hostname,
      });

      let guideEvidence=null;
      // Only a local Guide journal belongs to this node. A remote health
      // endpoint is not authority to import remote evidence as local.
      const evidenceMode=config.env?.ONA_GUIDE_EVIDENCE_MODE||"preview";
      if(options.probe!==false && config.env?.ONA_GUIDE_HEALTH_URL==="http://127.0.0.1:8791/guide/health" && evidenceMode!=="off"){
        try{
          guideEvidence=await readEvidence(db,{node:identity.node_id,mode:evidenceMode});
        }catch(error){
          guideEvidence={ok:false,mode:evidenceMode,coverage:"unknown",error:/^[a-z_]{1,100}$/.test(error.message||"")?error.message:"guide_evidence_read_failed"};
        }
      }

      const current = cycle.probes.find(p=>p.probe_kind === "whatsapp")?.result;
      if (current && (current.state !== previous?.state || current.error !== previous?.error)) {
        appendEventLog(db, "health.whatsapp_transition", { previous_state: previous?.state || null, state: current.state, error: current.error, status_code: current.status_code ?? null, observed_at: cycle.probed_at, action: current.state === "pairing_required" ? "human_qr_pairing" : current.state === "connected" ? null : "inspect_transport" });
      }

      let peerSync = null;
      if (options.peerSync !== false && String(config.env?.COGENTIA_BLACKBOARD_URL || "").trim()) {
        peerSync = await syncPeersFromBlackboard(db, {
          env: config.env,
          nodeId: identity.node_id,
          selfAttractorId: config.env?.ONA_ATTRACTOR_ID
            || `attractor:${identity.hostname}:operium-node`,
          timeoutMs: config.probeTimeoutMs,
          fresh: options.freshPeers !== false,
        });
      }

      const storage = observeStorage({ env: config.env });
      if (options.log !== false) recordStorageSample(db, storage);
      const homeostasis = observeHomeostasis();
      if (options.log !== false) recordHomeostasisTransition(db, homeostasis);
      const ttlSweep = runTtlSweeper(db);

      let copDelivery = null;
      if (config.copDelivery && String(config.tokens?.peer || "").trim()) {
        copDelivery = await deliverCopOutbox(db, {
          token: config.tokens.peer,
          fetch: options.fetch,
          timeoutMs: config.probeTimeoutMs,
          enabled: options.copDelivery !== false,
        });
      }

      if (options.log !== false) {
        appendEventLog(db, "ona.probe_cycle", {
          health_score: summary.health_score,
          probe_count: summary.probe_count,
          failed_count: summary.failed_count,
          peer_sync: peerSync?.ok ? {
            peer_count: peerSync.peer_count,
            fresh_peer_count: peerSync.fresh_peer_count,
          } : { ok: false, error: peerSync?.error || "skipped" },
          ttl_removed: ttlSweep.total_removed,
          guide_evidence: guideEvidence,
          cop_delivery: copDelivery,
        });
      }

      return {
        ok: true,
        identity,
        cycle,
        summary,
        peer_sync: peerSync,
        storage,
        homeostasis,
        ttl_sweep: ttlSweep,
        guide_evidence: guideEvidence,
        cop_delivery: copDelivery,
      };
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => {
      runCycle().catch((error) => {
        appendEventLog(db, "ona.probe_cycle_failed", {
          message: error.message || null,
        });
      });
    }, intervalMs);
    if (typeof timer.unref === "function") timer.unref();
  }

  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  return {
    runCycle,
    start,
    stop,
    getIdentity: () => identity,
  };
}