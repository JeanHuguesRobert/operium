import { createHash } from "node:crypto";
import { loadRegistry } from "../registry.js";
import { appendEventLog } from "./db.js";
import { resolvedIdentity } from "./catalogue.js";
import { runScheduledJob } from "./job-runner.js";
import { resolveNodeJobs } from "./job-registry.js";
import { runDueCalendarObligations } from "./calendar-runner.js";
import { reconcileCommissionedCalendarWakes } from "../calendar-capabilities.js";
import { recordCiObservation } from "./ci-anomalies.js";

export function syncScheduledJobs(db, jobs, options = {}) {
  const now = new Date().toISOString();
  const upsert = db.prepare(`
    INSERT INTO scheduled_jobs (
      job_id, kind, interval_ms, enabled, config_json, next_run_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(job_id) DO UPDATE SET
      kind = excluded.kind,
      interval_ms = excluded.interval_ms,
      enabled = excluded.enabled,
      next_run_at = CASE WHEN scheduled_jobs.config_json != excluded.config_json
        AND json_extract(excluded.config_json,'$.settle_wakes') = 1
        AND json_array_length(json_extract(excluded.config_json,'$.forward_to')) > 0
        THEN MIN(COALESCE(scheduled_jobs.next_run_at,excluded.updated_at),excluded.updated_at)
        ELSE scheduled_jobs.next_run_at END,
      config_json = excluded.config_json,
      updated_at = excluded.updated_at
  `);

  const existing = new Set(
    db.prepare("SELECT job_id FROM scheduled_jobs").all().map(row => row.job_id),
  );

  for (const job of jobs) {
    const nextRun = computeInitialNextRun(db, job.job_id, job.interval_ms);
    upsert.run(
      job.job_id,
      job.kind,
      job.interval_ms,
      job.enabled ? 1 : 0,
      JSON.stringify(job.config || {}),
      nextRun,
      now,
    );
    existing.delete(job.job_id);
  }

  if (options.prune !== false) {
    for (const staleId of existing) {
      db.prepare("DELETE FROM scheduled_jobs WHERE job_id = ?").run(staleId);
    }
  }

  return listScheduledJobs(db);
}

export function listScheduledJobs(db) {
  return db.prepare(`
    SELECT job_id, kind, interval_ms, enabled, config_json,
           last_run_at, last_ok, last_error, next_run_at, run_count, updated_at
    FROM scheduled_jobs
    ORDER BY job_id
  `).all().map(formatJobRow);
}

function formatJobRow(row) {
  let config = {};
  try {
    config = JSON.parse(row.config_json || "{}");
  } catch {
    config = {};
  }
  return {
    job_id: row.job_id,
    kind: row.kind,
    interval_ms: row.interval_ms,
    enabled: row.enabled === 1,
    config,
    last_run_at: row.last_run_at,
    last_ok: row.last_ok == null ? null : row.last_ok === 1,
    last_error: row.last_error,
    next_run_at: row.next_run_at,
    run_count: row.run_count,
    updated_at: row.updated_at,
  };
}

function computeInitialNextRun(db, jobId, intervalMs) {
  const row = db.prepare("SELECT next_run_at FROM scheduled_jobs WHERE job_id = ?").get(jobId);
  if (row?.next_run_at) return row.next_run_at;
  return new Date(Date.now() + Math.min(intervalMs, 30_000)).toISOString();
}

// A wake is a durable reconciliation hint, not a grant or a new job.
// Only trusted local composition code may select the existing job_id.
const JOB_WAKE_KIND = "ona.job.wake.v1";
const MCP_CONVERGENCE_JOB = "convergence:mcp-cogentia";
const WAKE_SETTLED_KIND = "ona.job.wake.settled.v1";
// The existing wake stream is the buffer. A verified observation covers
// only its admitted frontier; no separate queue or execution grant.
function managesConvergenceWakes(job) {
  return job.job_id===MCP_CONVERGENCE_JOB ||
    (job.job_id.startsWith("convergence:") && job.config?.settle_wakes===true);
}
function verifiedConvergence(result) {
  const d=result.detail;
  return result.ok===true && d?.ok===true && ["current","verified"].includes(d.state) &&
    /^[a-f0-9]{40}$/.test(d.desired||"") && d.active===d.desired;
}
function settleConvergenceWake(db, job, through, result, at) {
  if(!managesConvergenceWakes(job)||through<=0||!verifiedConvergence(result))return;
  const d=result.detail;
  const previous=settledWakeSequence(db,job.job_id);
  if(through<=previous)return;
  const id="ona:job-wake-settled:"+createHash("sha256")
    .update(JSON.stringify([job.job_id,through])).digest("hex");
  db.prepare("INSERT OR IGNORE INTO cop_events(id,kind,envelope_json,created_at) VALUES(?,?,?,?)")
    .run(id,WAKE_SETTLED_KIND,JSON.stringify({id,packet_type:WAKE_SETTLED_KIND,
      created_at:at,payload:{job_id:job.job_id,through_seq:through,
        observed_revision:d.active,observation_state:d.state,authorized:false}}),at);
}

const wakeSequenceSql = `SELECT COALESCE(MAX(seq), 0) AS seq
  FROM cop_events WHERE kind = ? AND json_extract(envelope_json, '$.payload.job_id') = ?`;

function settledWakeSequence(db,jobId){
  return db.prepare(`SELECT COALESCE(MAX(CAST(json_extract(envelope_json,'$.payload.through_seq') AS INTEGER)),0) AS seq
    FROM cop_events WHERE kind=? AND json_extract(envelope_json,'$.payload.job_id')=?`)
    .get(WAKE_SETTLED_KIND,jobId).seq;
}

// Called inside the caller's existing transaction, never a nested transaction.
function appendJobWake(db,jobId,observationRef,now){
  const job=db.prepare("SELECT enabled FROM scheduled_jobs WHERE job_id = ?").get(jobId);
  if(!job||job.enabled!==1)return {ok:false,error:"job_not_enabled"};
  const id="ona:job-wake:"+createHash("sha256").update(JSON.stringify([jobId,observationRef])).digest("hex");
  const inserted=db.prepare(`INSERT OR IGNORE INTO cop_events
    (id,kind,envelope_json,created_at) VALUES (?,?,?,?)`).run(id,JOB_WAKE_KIND,JSON.stringify({
      id,packet_type:JOB_WAKE_KIND,created_at:now,
      payload:{job_id:jobId,observation_ref:observationRef,authorized:false},
    }),now);
  if(inserted.changes===1)db.prepare(`UPDATE scheduled_jobs SET
    next_run_at=CASE WHEN next_run_at IS NULL OR next_run_at>? THEN ? ELSE next_run_at END,
    updated_at=? WHERE job_id=? AND enabled=1`).run(now,now,now,jobId);
  return {ok:true,duplicate:inserted.changes===0,wake_id:id,authorized:false};
}

// A result can only wake edges from the local catalogue, never from the
// result payload. Revision plus optional verified output digest identifies
// a new obligation; "current" after recovery can forward the same result.
function forwardConvergenceResult(db,job,result,at){
  if(!managesConvergenceWakes(job)||!verifiedConvergence(result))return;
  const d=result.detail;
  const digest=/^[a-f0-9]{64}$/.test(d.tree_sha256||"")?d.tree_sha256:"";
  const ref="ona:convergence-result:"+JSON.stringify([job.job_id,d.active,digest]);
  for(const id of job.config?.forward_to??[]){
    if(typeof id!=="string"||!id.startsWith("convergence:")||id===job.job_id)continue;
    appendJobWake(db,id,ref,at);
  }
}

export function wakeScheduledJob(db, { jobId, observationRef } = {}) {
  if (typeof jobId !== "string" || !jobId || jobId.length > 256 ||
      typeof observationRef !== "string" || !observationRef || observationRef.length > 1024) {
    return { ok: false, error: "invalid_job_wake" };
  }
  const now=new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result=appendJobWake(db,jobId,observationRef,now);
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function createJobScheduler(deps = {}) {
  const db = deps.db;
  const config = deps.config;
  const tickMs = Number(deps.tickMs || config?.jobTickMs || 15_000);
  let timer = null;
  let syncing = false;
  let runningJob = false;

  function loadCatalogueJobs() {
    const catalogue = loadRegistry({
      registryPath: config.registryPath,
      env: config.env,
    });
    const identity = resolvedIdentity(catalogue, config);
    return resolveNodeJobs({
      config,
      catalogue,
      catalogueNode: identity.catalogue_node,
      hostname: identity.hostname,
    });
  }

  function refreshRegistry() {
    const jobs = loadCatalogueJobs();
    return syncScheduledJobs(db, jobs);
  }

  async function runDueJobs(options = {}) {
    if (runningJob) {
      return { ok: true, skipped: "job_in_progress" };
    }
    runningJob = true;

    const nowIso = new Date().toISOString();
    const results = [];
    try {
    const due = db.prepare(`
      SELECT job_id, kind, interval_ms, enabled, config_json
      FROM scheduled_jobs
      WHERE enabled = 1
        AND (next_run_at IS NULL OR next_run_at <= ?)
      ORDER BY next_run_at ASC
    `).all(nowIso);

    for (const row of due) {
      const current = db.prepare(`SELECT * FROM scheduled_jobs
        WHERE job_id = ? AND enabled = 1 AND (next_run_at IS NULL OR next_run_at <= ?)`)
        .get(row.job_id, nowIso);
      if (!current) continue;
      const job = formatJobRow(current);
      const observedWake = db.prepare(wakeSequenceSql).get(JOB_WAKE_KIND, job.job_id).seq;
      const started = Date.now();
      if(job.job_id.startsWith("convergence:") && options.log!==false)
        appendEventLog(db,"ona.job.started",{job_id:job.job_id,wake_through_seq:observedWake});
      let result;
      try {
        result = await runScheduledJob(job, {
          db,
          config,
          env: config.env,
          fetch: options.fetch,
          spawnImpl: options.spawnImpl,
        });
      } catch (error) {
        result = {
          ok: false,
          exitCode: 1,
          error: error.message || "job_failed",
        };
      }

      if (result.event === "fbf.ci.observed.v1" &&
          ["fbf:ci:inseme","fbf:ci:operium"].includes(job.job_id)) {
        try {
          recordCiObservation(db, result.detail, "JeanHuguesRobert/" + job.job_id.split(":").at(-1));
        } catch {
          result = {...result, ok:false, error:"ci_evidence_persistence_failed"};
        }
      }
      const finishedAt = new Date().toISOString();
      // Pending work retains a bounded retry cadence rather than waiting
      // for the slower fallback scan. A newer wake still wins below.
      const unsettled=managesConvergenceWakes(job)&&observedWake>settledWakeSequence(db,job.job_id);
      const delay=unsettled&&!verifiedConvergence(result)?Math.min(job.interval_ms,60000):job.interval_ms;
      const nextRun = new Date(Date.now() + delay).toISOString();
      // A crash cannot advance the schedule while losing the corresponding
      // receipt. External effects still require their existing reconciliation.
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare(`
          UPDATE scheduled_jobs
          SET last_run_at = ?,
              last_ok = ?,
              last_error = ?,
              next_run_at = CASE WHEN EXISTS (
                SELECT 1 FROM cop_events WHERE kind = ? AND seq > ?
                  AND json_extract(envelope_json, '$.payload.job_id') = ?
              ) THEN next_run_at ELSE ? END,
              run_count = run_count + 1,
              updated_at = ?
          WHERE job_id = ?
        `).run(
          finishedAt,
          result.ok ? 1 : 0,
          result.ok ? null : summarizeJobFailure(result),
          JOB_WAKE_KIND,
          observedWake,
          job.job_id,
          nextRun,
          finishedAt,
          job.job_id,
        );

        if (options.log !== false) {
          appendEventLog(db, "ona.job.completed", {
            job_id: job.job_id,
            kind: job.kind,
            ok: result.ok,
            duration_ms: Date.now() - started,
            error: result.error || null,
            detail: result.detail || null,
            attractor_id: result.attractor_id || null,
            event: result.event || null,
          });
        }

        settleConvergenceWake(db,job,observedWake,result,finishedAt);
        forwardConvergenceResult(db,job,result,finishedAt);
        db.exec("COMMIT");
      } catch(error) {
        db.exec("ROLLBACK");
        throw error;
      }

      results.push({ job_id: job.job_id, ...result });
    }
    } finally {
      runningJob = false;
    }

    // Only the composition root selects the commissioned-work handler.
    // Neither a tick caller nor a calendar payload can install one.
    let commissioned_wakes=null;
    if(typeof deps.listCommissionedWakes==='function'){
      try{
        commissioned_wakes=reconcileCommissionedCalendarWakes({db,config,nodeId:config.nodeId},
          await deps.listCommissionedWakes());
      }catch{commissioned_wakes={ok:false,error:'commissioned_wake_projection_failed'};}
      if(!commissioned_wakes.ok&&options.log!==false)
        appendEventLog(db,'ona.commissioned_wake_projection_failed',commissioned_wakes);
    }
    const calendar = await runDueCalendarObligations(db, {
      ...options, runCommissionedWake: deps.runCommissionedWake,
    });
    return {
      ok: true,
      ran: results.length,
      results,
      calendar,
      ...(commissioned_wakes?{commissioned_wakes}:{}),
    };
  }

  async function tick(options = {}) {
    if (syncing) return { ok: false, error: "sync_in_progress" };
    syncing = true;
    try {
      if (options.refresh !== false) {
        refreshRegistry();
      }
      return await runDueJobs(options);
    } finally {
      syncing = false;
    }
  }

  function start() {
    if (timer) return;
    refreshRegistry();
    timer = setInterval(() => {
      tick().catch((error) => {
        appendEventLog(db, "ona.job_tick_failed", {
          message: error.message || null,
        });
      });
    }, tickMs);
    if (typeof timer.unref === "function") timer.unref();
  }

  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  return {
    refreshRegistry,
    runDueJobs,
    tick,
    start,
    stop,
    listJobs: () => listScheduledJobs(db),
  };
}

export function summarizeJobFailure(result = {}) {
  const error = String(result.error || "").trim();
  // Project structured convergence evidence instead of "[object Object]".
  // Only short diagnostic identifiers, not arbitrary objects or payloads.
  const identifier = value => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,120}$/.test(value) ? value : null;
  const d = result.detail;
  const detail = d && typeof d === "object"
    ? [identifier(d.state), identifier(d.reason), identifier(d.sync_status),
       Array.isArray(d.blocked) ? d.blocked.map(identifier).filter(Boolean).join(",") : null,
       identifier(d.error)].filter(Boolean).join(": ")
    : String(d || "").trim();
  if (error && detail && detail !== error) {
    return `${error}: ${detail}`.slice(0, 500);
  }
  return (error || detail || "failed").slice(0, 500);
}
