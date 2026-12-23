import test from "node:test";
import assert from "node:assert/strict";
import { openNodeMemoryDb } from "../lib/node-agent/db.js";
import { loadOnaConfig } from "../lib/node-agent/config.js";
import { createOnaHttpServer } from "../lib/node-agent/http-server.js";
import { syncScheduledJobs, listScheduledJobs } from "../lib/node-agent/job-scheduler.js";
import { deriveGithubWakeToken, GITHUB_WAKE_PACKET } from "../lib/node-agent/github-wake.js";
import { handleGithubWithWake, relayGithubWake } from "../runtimes/serverless/jhn-github-wake-relay.js";

const guid="12345678-abcd-1234-abcd-123456789abc";
const token=deriveGithubWakeToken("fixture-peer");
const receipt={accepted:true,durable:"appended",allowlist:"allowed",delivery_id:guid,event:"workflow_run",repository:"example/repo"};
const payload={repository:{full_name:"example/repo"},action:"completed",workflow_run:{id:42,name:"CI",run_attempt:1,conclusion:"failure"}};
const hint={delivery_id:guid,repository:"example/repo",event:"workflow_run",action:"completed",workflow_run_id:42,workflow_name:"CI",run_attempt:1,conclusion:"failure"};
const request=()=>new Request("https://example.test/api/webhooks/github",{method:"POST",headers:{"x-github-event":"workflow_run"},body:JSON.stringify(payload)});
const ack=async req=>{await req.text();return Response.json(receipt,{status:202});};

test("authenticated relay wakes only locally bound jobs; duplicate/out of scope/disabled rejected or ignored",async()=>{
 const {db}=openNodeMemoryDb({dbPath:":memory:"});
 const config=loadOnaConfig({ONA_COP_DELIVERY:"0",ONA_PEER_TOKEN:"fixture-peer",ONA_GITHUB_WAKE_ENABLED:"1"});
 const server=createOnaHttpServer({db,config});
 await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
 const local="http://127.0.0.1:"+server.address().port+"/node/cop";
 const fetchImpl=(url,opts)=>{assert.equal(url,"http://127.0.0.1:8794/node/cop");return fetch(local,opts);};
 const send=(packet_type,payload,credential)=>fetch(local,{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+credential},body:JSON.stringify({id:"test",packet_type,payload})});
 try{
  const job={job_id:"ci-fixture",kind:"script",enabled:true,interval_ms:60000,
    config:{script:"fixture",github_wake:[{repository:"example/repo",event:"workflow_run",workflow_name:"CI",conclusions:["failure"]}]}};
  syncScheduledJobs(db,[job,{...job,job_id:"disabled",enabled:false},{...job,job_id:"other",config:{script:"other"}},
    {...job,job_id:"issue",config:{script:"fixture",github_wake:[{repository:"example/repo",event:"issues",issue:7}]}}]);
  const rows=()=>listScheduledJobs(db);
  const before=rows().find(j=>j.job_id==="ci-fixture").next_run_at;
  const response=await handleGithubWithWake(request(),{ingress:ack,token,fetchImpl});
  assert.equal(response.status,202);
  assert.deepEqual((await response.json()).wake,{status:"reconciled",matched:1,woken:1,duplicates:0});
  assert.ok(rows().find(j=>j.job_id==="ci-fixture").next_run_at<before);
  assert.deepEqual(await relayGithubWake(hint,{token,fetchImpl}),{status:"reconciled",matched:1,woken:0,duplicates:1});
  for(const h of [{...hint,repository:"outside/repo"},{...hint,conclusion:"success"},{...hint,workflow_name:"other"},
    {delivery_id:guid,repository:"example/repo",event:"issues",action:"edited",issue:8}]){
    assert.equal((await relayGithubWake(h,{token,fetchImpl})).matched,0);
  }
  const issueHint={delivery_id:"23456789-abcd-1234-abcd-123456789abc",repository:"example/repo",event:"issues",action:"edited",issue:7};
  assert.equal((await relayGithubWake(issueHint,{token,fetchImpl})).woken,1);
  assert.equal((await send(GITHUB_WAKE_PACKET,{...hint,job_id:"other"},token)).status,400);
  assert.equal((await send(GITHUB_WAKE_PACKET,hint,"invalid")).status,401);
  assert.equal((await send(GITHUB_WAKE_PACKET,hint,"fixture-peer")).status,401);
  assert.equal((await send("cop/node.status.v1",{},token)).status,401);
  assert.equal(db.prepare("SELECT count(*) AS n FROM cop_events WHERE kind='ona.job.wake.v1'").get().n,2);
  config.env.ONA_GITHUB_WAKE_ENABLED="0";
  assert.equal((await send(GITHUB_WAKE_PACKET,hint,token)).status,401);
 }finally{await new Promise(ok=>server.close(ok));db.close();}
});

test("rejected, spooled and ignored ingress never wakes; relay failure preserves durable ack and fallback",async()=>{
 let calls=0;
 const never=async()=>{calls++;throw Error("offline")};
 for(const [status,body] of [[401,{error:"invalid_hmac_signature"}],[202,{...receipt,durable:"spooled"}],[202,{...receipt,allowlist:"ignored",durable:"ignored_allowlist"}]]){
  const res=await handleGithubWithWake(request(),{ingress:async()=>Response.json(body,{status}),token,fetchImpl:never});
  assert.equal(res.status,status);
 }
 assert.equal(calls,0);
 const res=await handleGithubWithWake(request(),{ingress:ack,token,fetchImpl:never});
 assert.equal(res.status,202);
 assert.deepEqual((await res.json()).wake,{status:"deferred",error:"ona_receipt_unobserved",admission:"unknown"});
 assert.equal(calls,2);
});

test("mainline push is a coalescible observation, not a deployment revision selector",async()=>{
 const {routeGithubWake,normalizeGithubWakeHint}=await import("../lib/node-agent/github-wake.js");
 const {githubWakeHint}=await import("../runtimes/serverless/jhn-github-wake-relay.js");
 const {db}=openNodeMemoryDb({dbPath:":memory:"});
 try{
  const job_id="convergence:mcp-cogentia";
  syncScheduledJobs(db,[{job_id,kind:"script",enabled:true,interval_ms:60000,
    config:{script:"fixture",github_wake:[{repository:"example/repo",event:"push",ref:"refs/heads/main"}]}}]);
  const pushReceipt={...receipt,event:"push"};
  const push={repository:{full_name:"example/repo"},deleted:false,ref:"refs/heads/main",after:"a".repeat(40)};
  const h=githubWakeHint(pushReceipt,push);
  assert.equal(h.action,"updated");
  assert.equal(routeGithubWake(db,h).woken,1);
  assert.equal(routeGithubWake(db,h).duplicates,1);
  assert.equal(routeGithubWake(db,{...h,ref:"refs/heads/other"}).matched,0);
  assert.equal(routeGithubWake(db,{...h,job_id:"arbitrary"}).ok,false);
  assert.equal(normalizeGithubWakeHint({...h,after:"0".repeat(40)}),null);
  assert.equal(githubWakeHint(pushReceipt,{...push,deleted:true}),null);
  assert.equal(githubWakeHint(pushReceipt,{...push,ref:"refs/tags/v1"}),null);
  const req=new Request("https://example.test/api/webhooks/github",{method:"POST",
    headers:{"x-github-event":"push"},body:JSON.stringify(push)});
  const res=await handleGithubWithWake(req,{ingress:async request=>{
    await request.text();return Response.json(pushReceipt,{status:202});
  },token,fetchImpl:async(url,options)=>{
    const envelope=JSON.parse(options.body);
    assert.equal(envelope.packet_type,GITHUB_WAKE_PACKET);
    assert.equal(options.headers.authorization,"Bearer "+token);
    return Response.json(routeGithubWake(db,envelope.payload));
  }});
  assert.equal((await res.json()).wake.duplicates,1);
  const wakes=db.prepare("SELECT envelope_json FROM cop_events WHERE kind='ona.job.wake.v1'").all();
  assert.equal(wakes.length,1);
  assert.equal(JSON.stringify(wakes).includes(push.after),false);
  assert.equal(listScheduledJobs(db)[0].config.script,"fixture");
 }finally{db.close();}
});

test("catalogue push binding wakes only the root of a dependent convergence chain",async()=>{
 const {resolveNodeJobs}=await import("../lib/node-agent/job-registry.js");
 const {routeGithubWake}=await import("../lib/node-agent/github-wake.js");
 const binding={repository:"example/books",event:"push",ref:"refs/heads/main"};
 const target=(id,extra={})=>({id,enabled:true,script:"operium/scripts/ops/fixture.mjs",...extra});
 const targets=[target("previews",{github_wake:[binding],forward_to:["build"]}),target("build",{forward_to:["publish"]}),target("publish")];
 const resolve=targets=>resolveNodeJobs({catalogueNode:{hostname:"fixture",mainline_convergence:{enabled:true,targets}},hostname:"fixture",env:{}});
 const jobs=resolve(targets);
 assert.deepEqual(jobs[0].config.github_wake,[binding]);
 assert.equal(jobs[0].config.settle_wakes,true);
 assert.equal(jobs[1].config.github_wake,undefined);
 for(const invalid of [{...binding,ref:"refs/tags/main"},{...binding,command:"run"},{...binding,event:"issues"}])
  assert.throws(()=>resolve([target("previews",{github_wake:[invalid]})]),/invalid_convergence_github_wake/);
 const {db}=openNodeMemoryDb({dbPath:":memory:"});
 try{
  syncScheduledJobs(db,jobs);
  const h={delivery_id:guid,repository:"example/books",event:"push",action:"updated",ref:"refs/heads/main",after:"a".repeat(40)};
  assert.equal(routeGithubWake(db,h).woken,1);
  assert.equal(routeGithubWake(db,h).duplicates,1);
  assert.equal(routeGithubWake(db,{...h,ref:"refs/heads/other"}).matched,0);
  assert.equal(routeGithubWake(db,{...h,repository:"example/other"}).matched,0);
  const wake=db.prepare("SELECT envelope_json FROM cop_events WHERE kind='ona.job.wake.v1'").all();
  assert.equal(wake.length,1);
  assert.equal(JSON.parse(wake[0].envelope_json).payload.job_id,"convergence:previews");
 }finally{db.close();}
});

test("lost response after durable admission reconciles same observation without another wake",async()=>{
 const {routeGithubWake}=await import("../lib/node-agent/github-wake.js");
 const {db}=openNodeMemoryDb({dbPath:":memory:"});
 try{
  syncScheduledJobs(db,[{job_id:"fixture",kind:"script",enabled:true,interval_ms:60000,
    config:{script:"fixture",github_wake:[{repository:"example/repo",event:"workflow_run",workflow_name:"CI",conclusions:["failure"]}]}}]);
  let body,calls=0;
  const result=await relayGithubWake(hint,{token,fetchImpl:async(_url,opts)=>{
    calls++;
    if(body)assert.equal(opts.body,body);
    body=opts.body;
    const r=routeGithubWake(db,JSON.parse(body).payload);
    if(calls===1){assert.equal(r.woken,1);throw Error("lost receipt after commit");}
    return Response.json(r);
  }});
  assert.equal(calls,2);
  assert.deepEqual(result,{status:"reconciled",matched:1,woken:0,duplicates:1});
  assert.equal(db.prepare("SELECT count(*) n FROM cop_events WHERE kind='ona.job.wake.v1'").get().n,1);
  calls=0;
  assert.deepEqual(await relayGithubWake(hint,{token,fetchImpl:async()=>{calls++;return new Response(null,{status:401});}}),{status:"deferred",error:"ona_http_401"});
  assert.equal(calls,1);
 }finally{db.close();}
});
