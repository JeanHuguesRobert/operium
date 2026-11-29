// Local durable COP evidence, not an execution grant or an incident closure.
import {createHash} from "node:crypto";
import {appendCopEvent} from "./cop-events.js";
const KIND="fbf.ci.evidence.v1";
const SCAN="fbf.ci.scan.v1";
const repos=new Set(["JeanHuguesRobert/inseme","JeanHuguesRobert/operium"]);
const states=new Set(["needs_review","historically_corrected","recurrence_needs_review"]);
const codes=new Set(["ONNX_CUDA_DOWNLOAD_404","workflow_failure_needs_diagnosis","semantic_ci_failure","receipt_unverified","workflow_non_success_needs_review"]);
const hex=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
const id=x=>Number.isSafeInteger(x)&&x>0;
const date=x=>typeof x==="string"&&Number.isFinite(Date.parse(x));
const digest=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");

// One immutable fact per anomaly/run/attempt/evidence state, not per poll.
export function recordCiObservation(db, observation, repository) {
  if(observation?.schema!=="operium.ci-observation/v1"||
     observation.automatic_repair_authorized!==false||!repos.has(repository)||
     !date(observation.observed_at)||!Array.isArray(observation.reports)||
     observation.reports.length!==1||observation.reports[0]?.repository!==repository)
    throw Error("invalid_ci_observation");
  const report=observation.reports[0];
  if(!Array.isArray(report.runs)||report.runs.length>6||!Array.isArray(report.anomalies)||report.anomalies.length>6)
    throw Error("invalid_ci_report");
  const facts=[];
  for(const a of report.anomalies){
    if(!hex(a.id)||!codes.has(a.code)||!states.has(a.state)||!Array.isArray(a.runs)||!a.runs.length||a.runs.length>6)
      throw Error("invalid_ci_anomaly");
    if(a.id !== digest(a.code==="ONNX_CUDA_DOWNLOAD_404"
      ? [repository,"CI",a.code]
      : [repository,a.runs[0],report.runs.find(r=>r.run_id===a.runs[0])?.attempt,a.code]) ||
      (a.code!=="ONNX_CUDA_DOWNLOAD_404" && a.runs.length!==1))
      throw Error("invalid_ci_anomaly_identity");
    const packet=a.packet===`https://github.com/${repository}/issues/199`&&repository==="JeanHuguesRobert/inseme"&&a.code==="ONNX_CUDA_DOWNLOAD_404"?a.packet:null;
    if(a.state==="historically_corrected"&&(!packet||a.verification_run!==46209720648))
      throw Error("missing_correction_evidence");
    for(const runId of a.runs){
      const r=report.runs.find(r=>r.run_id===runId&&r.repository===repository&&r.classification===a.code);
      if(!r||!id(runId)||!id(r.attempt)||!date(r.created_at)||!/^[a-f0-9]{40}$/.test(r.sha||""))
        throw Error("invalid_ci_run_evidence");
      facts.push({anomaly_id:a.id,repository,code:a.code,run_id:runId,attempt:r.attempt,
        run_created_at:r.created_at,sha:r.sha,state:a.state,packet,
        verification_run:a.state==="historically_corrected"?a.verification_run:null});
    }
  }
  const scan={repository,ok:observation.ok===true,
    runs:report.runs.map(r=>{
      if(!id(r.run_id)||!id(r.attempt)||r.repository!==repository||
         ![...codes,"pending","verified_success"].includes(r.classification))throw Error("invalid_ci_scan");
      return {run_id:r.run_id,attempt:r.attempt,classification:r.classification};
    }),anomaly_ids:[...new Set(facts.map(f=>f.anomaly_id))].sort()};
  db.exec("BEGIN IMMEDIATE");
  try{
    for(const f of facts){
      appendCopEvent(db,{id:"fbf:ci:"+digest(f),packet_type:KIND,created_at:observation.observed_at,payload:f});
    }
    // Retain changed scan outcomes, including recovery after incomplete scans.
    const previous=db.prepare("SELECT envelope_json FROM cop_events WHERE kind=? AND json_extract(envelope_json,'$.payload.repository')=? ORDER BY seq DESC LIMIT 1").get(SCAN,repository);
    if(!previous||JSON.stringify(JSON.parse(previous.envelope_json).payload)!==JSON.stringify(scan)){
      appendCopEvent(db,{id:"fbf:scan:"+digest([scan,observation.observed_at]),packet_type:SCAN,created_at:observation.observed_at,payload:scan});
    }
    db.exec("COMMIT");
  }catch(e){db.exec("ROLLBACK");throw e;}
  return {facts:facts.length};
}

// No disappearance-based closure; the newest failed execution wins over old
// historical repairs. Same-run positive proof can supersede uncertainty.
export function projectCiAnomalies(db) {
  const rows=db.prepare(`SELECT envelope_json,created_at FROM cop_events WHERE kind=? ORDER BY seq`).all(KIND);
  const groups=new Map();
  for(const row of rows){
    const f=JSON.parse(row.envelope_json).payload;
    let a=groups.get(f.anomaly_id);
    if(!a){a={first_observed_at:row.created_at,last_evidence_at:row.created_at,runs:new Set(),latest:f};groups.set(f.anomaly_id,a);}
    a.runs.add(f.run_id+":"+f.attempt);
    if(Date.parse(row.created_at)>Date.parse(a.last_evidence_at))a.last_evidence_at=row.created_at;
    const old=a.latest;
    const cmp=Date.parse(f.run_created_at)-Date.parse(old.run_created_at)||f.run_id-old.run_id||f.attempt-old.attempt;
    if(cmp>0||(cmp===0&&old.state!=="historically_corrected"))a.latest=f;
  }
  const anomalies=[...groups.values()].map(a=>({...a.latest,first_observed_at:a.first_observed_at,
    last_evidence_at:a.last_evidence_at,occurrences:a.runs.size,commissioned_work:null}));
  anomalies.sort((a,b)=>Number(a.state==="historically_corrected")-Number(b.state==="historically_corrected")||
    Date.parse(b.run_created_at)-Date.parse(a.run_created_at));
  const jobs=db.prepare("SELECT job_id,enabled,last_ok,last_run_at,next_run_at FROM scheduled_jobs WHERE job_id IN ('fbf:ci:inseme','fbf:ci:operium') ORDER BY job_id").all().map(j=>({
    job_id:j.job_id,enabled:j.enabled===1,last_ok:j.last_ok===null?null:j.last_ok===1,last_run_at:j.last_run_at,next_run_at:j.next_run_at}));
  const scans=[...repos].map(repository=>{
    const row=db.prepare("SELECT envelope_json,created_at FROM cop_events WHERE kind=? AND json_extract(envelope_json,'$.payload.repository')=? ORDER BY seq DESC LIMIT 1").get(SCAN,repository);
    if(!row)return {repository,status:"not_observed"};
    const p=JSON.parse(row.envelope_json).payload;
    return {repository,status:p.ok?"observed":"incomplete",changed_at:row.created_at,
      run_count:p.runs.length,verified_count:p.runs.filter(r=>r.classification==="verified_success").length,
      pending_count:p.runs.filter(r=>r.classification==="pending").length};
  });
  return {schema:"operium.fbf-ci-view/v1",generated_at:new Date().toISOString(),jobs,scans,
    total:anomalies.length,needs_review:anomalies.filter(a=>a.state!=="historically_corrected").length,
    corrected:anomalies.filter(a=>a.state==="historically_corrected").length,commissioned:null,
    anomalies:anomalies.slice(0,50)};
}
