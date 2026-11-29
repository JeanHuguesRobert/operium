import test from "node:test";
import assert from "node:assert/strict";
import {observeCi,receiptState,failureCode,runScheduledHeartbeat} from "./ops/ona-ci-observer.js";
const repo="JeanHuguesRobert/inseme", other="JeanHuguesRobert/operium";
const good={schema:"inseme.ci-suite-result.v1",phase:"test-suite",status:"completed",errors:[]};
const bad={...good,status:"failed",errors:[{code:"TEST_COMMAND_FAILED"}]};
const logs="onnxruntime-node postinstall: Error: Failed to download the binaries: 404 Not Found.\nonnxruntime-node postinstall: --onnxruntime-node-install-cuda=skip";
const run=(id,conclusion,date,sha="a".repeat(40))=>({id,run_attempt:1,repository:{full_name:repo},name:"CI",head_branch:"main",head_sha:sha,created_at:date,status:"completed",conclusion});
const fix=run(46209720648,"success","2026-11-29T01:08:00Z","345a5895a8dfa75c34a7d1e8c5de04c02b6b9d2b");
const old=run(1,"failure","2026-11-29T00:00:00Z"), old2=run(2,"failure","2026-11-29T00:01:00Z");
function api(runs,options={}){
 return {list:async()=>runs,run:async()=>fix,logs:async()=>logs,receipt:async(r,v)=>v.conclusion==="success"?good:null,
 issue:async()=>({number:199,html_url:"https://github.com/"+repo+"/issues/199"}),...options};
}
test("two equivalent evidenced failures correlate to one existing packet with verified historical repair",async()=>{
 const x=await observeCi({repositories:[repo],api:api([fix,old,old2])});
 assert.equal(x.ok,true);
 assert.equal(x.reports[0].anomalies.length,1);
 const a=x.reports[0].anomalies[0];
 assert.equal(a.state,"historically_corrected");assert.deepEqual(a.runs,[1,2]);assert.equal(a.verification_run,fix.id);
 assert.equal(x.automatic_repair_authorized,false);
});
test("recurrence after repair does not inherit a historical success",async()=>{
 const x=await observeCi({repositories:[repo],api:api([run(3,"failure","2026-11-29T02:00:00Z"),fix])});
 assert.equal(x.reports[0].anomalies[0].state,"recurrence_needs_review");
});
test("green workflow with failed or missing semantic receipt is not verified success",async()=>{
 const x=await observeCi({repositories:[repo],api:api([fix,run(4,"success","2026-11-29T02:00:00Z")],{
 receipt:async(r,v)=>v.id===fix.id?bad:null})});
 assert.deepEqual(x.reports[0].runs.map(r=>r.classification),["semantic_ci_failure","receipt_unverified"]);
 assert.equal(x.reports[0].anomalies.length,2);
 assert.equal(receiptState(other,{schema:"fbf.supervised-result/v1",phase:"complete",passed:true,status:"completed"}),"passed");
 assert.equal(receiptState(other,{schema:"fbf.supervised-result/v1",phase:"tests",passed:false}),"failed");
});
test("unknown causes not merged, failed GitHub read stays incomplete, scope is bounded",async()=>{
 const x=await observeCi({repositories:[repo],api:api([old,old2],{logs:async()=>"unrelated failure"})});
 assert.equal(x.reports[0].anomalies.length,2);
 assert.notEqual(x.reports[0].anomalies[0].id,x.reports[0].anomalies[1].id);
 assert.equal(failureCode(repo,"404 Not Found"),null);
 const y=await observeCi({repositories:[repo],api:api([],{list:async()=>{throw Error("offline")}})});
 assert.equal(y.ok,false);
 await assert.rejects(observeCi({repositories:["outside/repo"]}),/invalid_ci_scope/);
 assert.equal((await runScheduledHeartbeat({env:{}})).skipped,"ci_observer_disabled");
});
