import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openNodeMemoryDb} from "../lib/node-agent/db.js";
import {recordCiObservation,projectCiAnomalies} from "../lib/node-agent/ci-anomalies.js";
import {recordCapabilityEvidence} from "../lib/node-agent/capability-episode-memory.js";
import {runTtlSweeper} from "../lib/node-agent/ttl-sweeper.js";
import {createOnaHttpServer} from "../lib/node-agent/http-server.js";
import {syncScheduledJobs,createJobScheduler,listScheduledJobs} from "../lib/node-agent/job-scheduler.js";
import {loadOnaConfig} from "../lib/node-agent/config.js";
import {listCopEvents,COP_CALENDAR_KINDS,appendCopEvent} from "../lib/node-agent/cop-events.js";
const repo="JeanHuguesRobert/inseme",code="ONNX_CUDA_DOWNLOAD_404";
const anomalyId=createHash("sha256").update(JSON.stringify([repo,"CI",code])).digest("hex");
const stamp="2026-11-29T04:00:00Z";
const packet="https://github.com/"+repo+"/issues/199";
const obs=(runs,state="historically_corrected")=>({schema:"operium.ci-observation/v1",observed_at:stamp,ok:true,
 automatic_repair_authorized:false,reports:[{repository:repo,
 runs:runs.map(([id,created_at])=>({repository:repo,run_id:id,attempt:1,sha:"a".repeat(40),created_at,classification:code})),
 anomalies:runs.length?[{id:anomalyId,code,state,packet,runs:runs.map(r=>r[0]),verification_run:46209720648}]:[]}]});
test("durable evidence survives restart, TTL and empty windows; recurrence is not closed by old replay",()=>{
 const dir=mkdtempSync(join(tmpdir(),"ci-anomalies-"));const dbPath=join(dir,"node.sqlite");
 let {db}=openNodeMemoryDb({dbPath});
 try{
  const original=obs([[1,"2026-11-29T00:00:00Z"],[2,"2026-11-29T00:10:00Z"]]);
  recordCiObservation(db,original,repo);recordCiObservation(db,original,repo);
  assert.equal(listCopEvents(db,{kind:"fbf.ci.evidence.v1"}).length,2);
  assert.equal(projectCiAnomalies(db).corrected,1);
  assert.equal(projectCiAnomalies(db).scans[0].status,"observed");
  assert.equal(projectCiAnomalies(db).anomalies[0].occurrences,2);
  recordCiObservation(db,obs([]),repo);
  db.close();({db}=openNodeMemoryDb({dbPath}));
  runTtlSweeper(db,{now:new Date("2027-01-01T00:00:00Z")});
  assert.equal(projectCiAnomalies(db).corrected,1);
  recordCiObservation(db,obs([[3,"2026-11-29T03:00:00Z"]],"recurrence_needs_review"),repo);
  recordCiObservation(db,original,repo);
  const view=projectCiAnomalies(db);assert.equal(view.total,1);assert.equal(view.needs_review,1);
  assert.equal(view.anomalies[0].occurrences,3);assert.equal(view.anomalies[0].state,"recurrence_needs_review");
  assert.equal(view.commissioned,null);
  assert.throws(()=>recordCiObservation(db,{...original,automatic_repair_authorized:true},repo),/invalid_ci_observation/);
  const invalid=structuredClone(original);invalid.reports[0].anomalies[0].verification_run=0;
  assert.throws(()=>recordCiObservation(db,invalid,repo),/missing_correction_evidence/);
  appendCopEvent(db,{id:"calendar-fixture",packet_type:COP_CALENDAR_KINDS.WAKE,payload:{}});
  assert.equal(listCopEvents(db,{kinds:Object.values(COP_CALENDAR_KINDS),limit:1})[0].id,"calendar-fixture");
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
test("loopback read-only NASA route rejects browser Origin and writes",async()=>{
 const {db}=openNodeMemoryDb({dbPath:":memory:"});
 const server=createOnaHttpServer({db,config:loadOnaConfig({ONA_COP_DELIVERY:"0"})});
 await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
 const url="http://127.0.0.1:"+server.address().port+"/node/fbf";
 try{
  const response=await fetch(url);assert.equal(response.status,200);
  const empty=await response.json();
  assert.equal(empty.schema,"operium.fbf-ci-view/v1");
  assert.equal(empty.capabilities.state,"not_observed");
  assert.equal(empty.capabilities.coverage,"unknown");
  const scope={node:"resource://fracta2",service:"guide",profile:"fractavolta",capability:"synthesis",policy:"legacy-guide"};
  const evidence={schema:"operium.capability-evidence/v1",id:"fixture-failure",scope,at:stamp,result:"negative",expectation:"nominal",origin:"ordinary",evidence_ref:"fixture:failure",reason:"provider_unavailable"};
  recordCapabilityEvidence(db,[evidence],{now:stamp});
  const observed=(await (await fetch(url)).json()).capabilities;
  assert.equal(observed.observation_count,1);
  assert.equal(observed.open_count,1);
  assert.equal(observed.episodes[0].last_failure_at,new Date(stamp).toISOString());
  assert.equal(observed.episodes[0].cause_resolution,"not_attested");
  assert.equal(observed.scopes[0].operational_state,"open");
  assert.equal(JSON.stringify(observed).includes("fixture:failure"),false);
  assert.equal((await fetch(url,{headers:{Origin:"https://other.example"}})).status,403);
  assert.equal((await fetch(url,{method:"POST"})).status,405);
 }finally{await new Promise(ok=>server.close(ok));db.close();}
});

test("resident observer completion records evidence before successful job receipt",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"ci-resident-"));const {db}=openNodeMemoryDb({dbPath:":memory:"});
 try{
  const fixture=join(dir,"fixture.mjs");
  const observation=obs([[42,"2026-11-29T00:00:00Z"]]);
  writeFileSync(fixture,`export async function runScheduledHeartbeat(){return ${JSON.stringify({ok:true,event:"fbf.ci.observed.v1",detail:observation})}}`);
  syncScheduledJobs(db,[{job_id:"fbf:ci:inseme",kind:"script",interval_ms:900000,enabled:true,config:{script:fixture}}]);
  db.prepare("UPDATE scheduled_jobs SET next_run_at=? WHERE job_id=?").run("2020-01-01T00:00:00Z","fbf:ci:inseme");
  const scheduler=createJobScheduler({db,config:{env:{}}});
  assert.equal((await scheduler.runDueJobs()).ran,1);
  assert.equal(listScheduledJobs(db)[0].last_ok,true);
  assert.equal(projectCiAnomalies(db).corrected,1);
  assert.equal(projectCiAnomalies(db).scans[0].status,"observed");
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
