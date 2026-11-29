// Bounded, read-only GitHub reconciliation. No issue writes, reruns or grants.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const exec = promisify(execFile);
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const targets = {
  "JeanHuguesRobert/inseme": {
    artifact: "inseme-fbf-cop-test-result", file: "cop-test-suite.json",
    schema: "inseme.ci-suite-result.v1",
  },
  "JeanHuguesRobert/operium": {
    artifact: "operium-ci-result", file: "result.json",
    schema: "fbf.supervised-result/v1",
  },
};
const known = {
  repository: "JeanHuguesRobert/inseme", code: "ONNX_CUDA_DOWNLOAD_404",
  issue: 199, verification_run: 46209720648,
  verification_sha: "345a5895a8dfa75c34a7d1e8c5de04c02b6b9d2b",
};
const failures = new Set(["failure","timed_out","startup_failure","action_required"]);
const validId = id => Number.isSafeInteger(id) && id > 0;
async function gh(args) {
  const {stdout} = await exec("gh", args, {timeout:15000,maxBuffer:8*1024*1024,
    env:{...process.env,GH_PROMPT_DISABLED:"1"}});
  return stdout;
}
export const githubApi = {
  async list(repository) {
    return JSON.parse(await gh(["api", "repos/"+repository+"/actions/workflows/ci.yml/runs?branch=main&per_page=4"])).workflow_runs;
  },
  async run(repository,id) {
    return JSON.parse(await gh(["api","repos/"+repository+"/actions/runs/"+id]));
  },
  async logs(repository,run) {
    return gh(["run","view",String(run.id),"--repo",repository,"--attempt",String(run.run_attempt),"--log-failed"]);
  },
  async receipt(repository,run) {
    const spec=targets[repository];
    // Current artifact naming is not attempt-qualified; refuse ambiguous attempts.
    if(run.run_attempt!==1)return null;
    const dir=await mkdtemp(join(tmpdir(),"ona-ci-receipt-"));
    try {
      await gh(["run","download",String(run.id),"--repo",repository,"--name",spec.artifact,"--dir",dir]);
      const file=join(dir,spec.file);
      if((await stat(file)).size>65536)return null;
      return JSON.parse(await readFile(file,"utf8"));
    }finally{await rm(dir,{recursive:true,force:true});}
  },
  async issue(repository,number) {
    return JSON.parse(await gh(["api","repos/"+repository+"/issues/"+number]));
  },
};
export function receiptState(repository,value) {
  if(value?.schema!==targets[repository]?.schema)return "unknown";
  if(repository===known.repository){
    if(value.phase!=="test-suite"||!Array.isArray(value.errors))return "unknown";
    if(value.status==="completed"&&value.errors.length===0)return "passed";
    if(value.status==="failed"&&value.errors.length>0)return "failed";
  }else{
    if(value.passed===true&&value.phase==="complete"&&value.status==="completed")return "passed";
    if(value.passed===false&&typeof value.phase==="string")return "failed";
  }
  return "unknown";
}
export function failureCode(repository,logs) {
  if(repository===known.repository&&typeof logs==="string"&&
    /onnxruntime-node postinstall:.*Failed to download the binaries: 404 Not Found/i.test(logs)&&
    /onnxruntime-node-install-cuda=skip/i.test(logs))return known.code;
  return null;
}
function validRun(repository,r) {
  return r?.repository?.full_name===repository&&r.name==="CI"&&r.head_branch==="main"&&
    validId(r.id)&&validId(r.run_attempt)&&/^[a-f0-9]{40}$/.test(r.head_sha||"")&&
    Number.isFinite(Date.parse(r.created_at));
}
async function inspectRun(repository,run,api) {
  if(!validRun(repository,run))throw Error("invalid_run_identity");
  const result={repository,run_id:run.id,attempt:run.run_attempt,sha:run.head_sha,created_at:run.created_at,
    workflow_status:run.status,workflow_conclusion:run.conclusion,receipt:"not_applicable",classification:"pending"};
  if(run.status!=="completed")return result;
  try{result.receipt=receiptState(repository,await api.receipt(repository,run));}
  catch{result.receipt="unavailable";}
  if(failures.has(run.conclusion)){
    let code=null;
    try{code=failureCode(repository,await api.logs(repository,run));}catch{/* no raw logs or secrets in receipt */}
    result.classification=code||"workflow_failure_needs_diagnosis";
  }else if(result.receipt==="failed"){
    result.classification="semantic_ci_failure";
  }else if(run.conclusion==="success"){
    result.classification=result.receipt==="passed"?"verified_success":"receipt_unverified";
  }else{result.classification="workflow_non_success_needs_review";}
  return result;
}
export async function observeCi({api=githubApi,repositories=Object.keys(targets),historical=false}={}){
  if(!Array.isArray(repositories)||!repositories.length||repositories.length>2||
     new Set(repositories).size!==repositories.length||repositories.some(r=>!Object.hasOwn(targets,r)))throw Error("invalid_ci_scope");
  const reports=[];
  for(const repository of repositories){
    const report={repository,runs:[],anomalies:[],errors:[]};
    try{
      const runs=await api.list(repository);
      if(!Array.isArray(runs)||!runs.length||runs.length>4)throw Error("invalid_run_window");
      for(const run of runs)report.runs.push(await inspectRun(repository,run,api));
      // Historical replay is explicit and bounded, never automatic execution.
      if(historical&&repository===known.repository){
        for(const id of [46208790250,46207918551]){
          if(!report.runs.some(r=>r.run_id===id))report.runs.push(await inspectRun(repository,await api.run(repository,id),api));
        }
      }
      const groups=new Map();
      for(const r of report.runs){
        if(r.classification===known.code){
          if(!groups.has(known.code))groups.set(known.code,[]);
          groups.get(known.code).push(r);
        }else if(!["pending","verified_success"].includes(r.classification)){
          // Unknown causes must not be merged merely because their step/status matches.
          report.anomalies.push({id:hash([repository,r.run_id,r.attempt,r.classification]),code:r.classification,
            runs:[r.run_id],state:"needs_review",packet:null});
        }
      }
      for(const [code,items] of groups){
        const anomaly={id:hash([repository,"CI",code]),code,runs:items.map(r=>r.run_id),packet:null,state:"needs_review"};
        try{
          const issue=await api.issue(repository,known.issue);
          if(issue.number===known.issue&&issue.html_url==="https://github.com/"+repository+"/issues/"+known.issue){
            anomaly.packet=issue.html_url;
            const fix=report.runs.find(r=>r.run_id===known.verification_run)||
              await inspectRun(repository,await api.run(repository,known.verification_run),api);
            if(fix.sha===known.verification_sha&&fix.classification==="verified_success"&&
              items.every(r=>Date.parse(r.created_at)<Date.parse(fix.created_at))){
              anomaly.state="historically_corrected";anomaly.verification_run=fix.run_id;
            }else if(items.some(r=>Date.parse(r.created_at)>Date.parse(fix.created_at))){
              anomaly.state="recurrence_needs_review";
            }
          }
        }catch{/* keep unresolved; no guessed correction */}
        report.anomalies.push(anomaly);
      }
    }catch{report.errors.push("github_reconciliation_incomplete");}
    reports.push(report);
  }
  return {schema:"operium.ci-observation/v1",ok:reports.every(r=>r.errors.length===0),
    observed_at:new Date().toISOString(),reports,automatic_repair_authorized:false};
}
export async function runScheduledHeartbeat({env=process.env,args=[]}={}){
  if(env.ONA_CI_OBSERVER_ENABLED!=="1")return {ok:true,skipped:"ci_observer_disabled"};
  const result=await observeCi({repositories:args.length?args:undefined});
  // ONA already records job detail and event; no extra timer or store.
  return {ok:result.ok,event:"fbf.ci.observed.v1",detail:result};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const args=process.argv.slice(2);
  if(args.some(a=>a!=="--historical"&&!Object.hasOwn(targets,a)))throw Error("invalid_ci_scope");
  const repos=args.filter(a=>a!=="--historical");
  const result=await observeCi({repositories:repos.length?repos:undefined,historical:args.includes("--historical")});
  console.log(JSON.stringify(result,null,2));if(!result.ok)process.exitCode=1;
}
