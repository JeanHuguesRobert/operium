// Only hints, never commands, job identifiers or execution grants from GitHub.
import { createHmac } from "node:crypto";
import { wakeScheduledJob } from "./job-scheduler.js";

export const GITHUB_WAKE_PACKET = "cop/node.github-observation.v1";
// Domain-separated credential: the Deno relay cannot use the general peer token.
export function deriveGithubWakeToken(peerToken) {
  return peerToken ? createHmac("sha256", peerToken).update("operium:jhn:github-wake:v1").digest("hex") : null;
}

const repoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const guidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const issueActions = {
  issues: new Set(["opened", "edited", "reopened", "closed", "labeled", "unlabeled"]),
  issue_comment: new Set(["created", "edited", "deleted"]),
};

export function normalizeGithubWakeHint(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const { delivery_id, repository, event, action, issue, workflow_run_id, workflow_name, run_attempt, conclusion } = input;
  if (typeof delivery_id !== "string" || !guidPattern.test(delivery_id) ||
      typeof repository !== "string" || repository.length > 256 || !repoPattern.test(repository)) return null;
  const common = { delivery_id: delivery_id.toLowerCase(), repository: repository.toLowerCase(), event, action };
  if (Object.hasOwn(issueActions, event) && issueActions[event].has(action) &&
      Number.isSafeInteger(issue) && issue > 0 &&
      Object.keys(input).every(k => ["delivery_id","repository","event","action","issue"].includes(k))) {
    return {...common, issue};
  }
  if (event === "push" && action === "updated" &&
      typeof input.ref==="string" && /^refs\/heads\/[A-Za-z0-9._/-]{1,200}$/.test(input.ref) &&
      typeof input.after==="string" && /^[a-f0-9]{40}$/.test(input.after) && !/^0+$/.test(input.after) &&
      Object.keys(input).every(k=>["delivery_id","repository","event","action","ref","after"].includes(k))) {
    return {...common,ref:input.ref,after:input.after};
  }
  if (event === "workflow_run" && action === "completed" &&
      Number.isSafeInteger(workflow_run_id) && workflow_run_id > 0 &&
      Number.isSafeInteger(run_attempt) && run_attempt > 0 &&
      typeof workflow_name === "string" && workflow_name.length > 0 && workflow_name.length <= 256 &&
      typeof conclusion === "string" && ["success","failure","cancelled","timed_out","action_required","neutral","skipped","stale","startup_failure"].includes(conclusion) &&
      Object.keys(input).every(k => ["delivery_id","repository","event","action","workflow_run_id","workflow_name","run_attempt","conclusion"].includes(k))) {
    return {...common, workflow_run_id, workflow_name, run_attempt, conclusion};
  }
  return null;
}

function matches(binding, hint) {
  if (!binding || typeof binding.repository !== "string" ||
      binding.repository.toLowerCase() !== hint.repository || binding.event !== hint.event) return false;
  if (hint.event === "push") return binding.ref===hint.ref;
  if (hint.event === "workflow_run") {
    return binding.workflow_name === hint.workflow_name &&
      Array.isArray(binding.conclusions) && binding.conclusions.includes(hint.conclusion);
  }
  return binding.issue === hint.issue;
}

export function routeGithubWake(db, input) {
  const hint = normalizeGithubWakeHint(input);
  if (!hint) return {ok:false,error:"invalid_github_observation"};
  // Local catalogue config only. No remote job selection, job creation or enablement.
  const jobs = db.prepare("SELECT job_id, config_json FROM scheduled_jobs WHERE enabled = 1 AND kind = 'script'").all();
  const outcomes = [];
  for (const job of jobs) {
    let config;
    try { config = JSON.parse(job.config_json); } catch { continue; }
    if (!Array.isArray(config?.github_wake) || !config.github_wake.some(b => matches(b,hint))) continue;
    const observationRef = "github:delivery:" + hint.delivery_id;
    const result = wakeScheduledJob(db,{jobId:job.job_id,observationRef});
    if (!result.ok) return {ok:false,error:result.error};
    outcomes.push(result);
  }
  return {ok:true,matched:outcomes.length,woken:outcomes.filter(r=>!r.duplicate).length,
    duplicates:outcomes.filter(r=>r.duplicate).length,authorized:false};
}
