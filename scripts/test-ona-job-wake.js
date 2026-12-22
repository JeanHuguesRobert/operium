import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { readNodeConvergence } from "../lib/node-agent/convergence-view.js";
import { openNodeMemoryDb } from "../lib/node-agent/db.js";
import { createJobScheduler, listScheduledJobs, syncScheduledJobs, wakeScheduledJob } from "../lib/node-agent/job-scheduler.js";

test("durable job wake is deduplicated and survives completion of a running job", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ona-wake-"));
  const dbPath = join(dir, "test.sqlite");
  const script = join(dir, "fixture.mjs");
  writeFileSync(script, "export async function runScheduledHeartbeat({fetch}) {return fetch();}");
  const {db} = openNodeMemoryDb({dbPath});
  const {db:peer} = openNodeMemoryDb({dbPath});
  try {
    const job = {job_id:"test-consumer",kind:"script",interval_ms:60000,enabled:true,config:{script}};
    syncScheduledJobs(db,[job,{...job,job_id:"disabled",enabled:false}]);
    assert.equal(wakeScheduledJob(db,{jobId:"missing",observationRef:"test:1"}).error,"job_not_enabled");
    assert.equal(wakeScheduledJob(db,{jobId:"disabled",observationRef:"test:1"}).error,"job_not_enabled");
    const wake = ref => wakeScheduledJob(peer,{jobId:job.job_id,observationRef:ref});
    assert.equal(wake("test:1").duplicate,false);
    assert.equal(wake("test:1").duplicate,true);
    const scheduler = createJobScheduler({db,config:{env:{}}});
    let enter, release;
    const entered = new Promise(resolve=>enter=resolve);
    const held = new Promise(resolve=>release=resolve);
    const first = scheduler.runDueJobs({fetch:async()=>{enter();await held;return {ok:true};}});
    await entered;
    assert.equal((await scheduler.runDueJobs({force:true})).skipped,"job_in_progress");
    assert.equal(wake("test:2").duplicate,false);
    assert.equal(wake("test:2").duplicate,true);
    release();
    assert.equal((await first).ran,1);
    const row = ()=>listScheduledJobs(db).find(x=>x.job_id===job.job_id);
    assert.ok(Date.parse(row().next_run_at)<=Date.now());
    assert.equal((await scheduler.runDueJobs({fetch:async()=>({ok:true})})).ran,1);
    const next=row().next_run_at;
    assert.ok(Date.parse(next)>Date.now());
    assert.equal(wake("test:1").duplicate,true);
    assert.equal(row().next_run_at,next);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM cop_events WHERE kind='ona.job.wake.v1'").get().n,2);
    assert.equal(row().run_count,2);
  } finally {peer.close();db.close();rmSync(dir,{recursive:true,force:true});}
});

test("SPF convergence survives actual process death after effect, coalesces wakes and observes latest state", {skip:process.platform==="win32"}, async()=>{
 const dir=mkdtempSync(join(tmpdir(),"ona-spf-")),dbPath=join(dir,"test.sqlite");
 const script=join(dir,"fixture.mjs"),effect=join(dir,"effect.json"),desired=join(dir,"desired.txt");
 const jobId="convergence:mcp-cogentia";
 const a="a".repeat(40),b="b".repeat(40),c="c".repeat(40);
 const {db}=openNodeMemoryDb({dbPath});
 try{
  writeFileSync(effect,JSON.stringify({active:a,effects:0}));
  writeFileSync(desired,b);
  writeFileSync(script,`import {readFileSync,writeFileSync} from "node:fs";
export async function runScheduledHeartbeat(){
 const target=readFileSync(${JSON.stringify(desired)},"utf8");
 let state=JSON.parse(readFileSync(${JSON.stringify(effect)},"utf8"));
 const changed=target!==state.active;
 if(changed){
  state={active:target,effects:state.effects+1};
  writeFileSync(${JSON.stringify(effect)},JSON.stringify(state));
  if(process.env.SPF_FIXTURE_CRASH==="1")process.kill(process.pid,"SIGKILL");
 }
 return {ok:true,detail:{ok:true,state:changed?"verified":"current",desired:target,active:state.active}};
}`);
  syncScheduledJobs(db,[{job_id:jobId,kind:"script",enabled:true,interval_ms:60000,config:{script}}]);
  const wake=ref=>wakeScheduledJob(db,{jobId,observationRef:ref});
  wake("push:1");wake("push:2");wake("push:3");
  const child=spawnSync(process.execPath,["--input-type=module","-e",
    `import {openNodeMemoryDb} from ${JSON.stringify(new URL("../lib/node-agent/db.js",import.meta.url).href)};
     import {createJobScheduler} from ${JSON.stringify(new URL("../lib/node-agent/job-scheduler.js",import.meta.url).href)};
     const {db}=openNodeMemoryDb({dbPath:${JSON.stringify(dbPath)}});
     await createJobScheduler({db,config:{env:{}}}).runDueJobs();
     db.close();`],
    {env:{...process.env,SPF_FIXTURE_CRASH:"1"},timeout:15000,encoding:"utf8"});
  assert.equal(child.signal,"SIGKILL",child.stderr);
  assert.deepEqual(JSON.parse(readFileSync(effect,"utf8")),{active:b,effects:1});
  assert.equal(listScheduledJobs(db)[0].run_count,0);
  assert.ok(Date.parse(listScheduledJobs(db)[0].next_run_at)<=Date.now());
  const settled=()=>db.prepare("SELECT envelope_json FROM cop_events WHERE kind='ona.job.wake.settled.v1' ORDER BY seq").all().map(r=>JSON.parse(r.envelope_json).payload);
  assert.equal(settled().length,0);
  const projection=await readNodeConvergence({hostname:"fixture"},db);
  assert.equal(projection.items[0].state,"receipt_missing");
  assert.notEqual(projection.items[0].converged,true);
  // A new scheduler has no memory of the vanished client or worker.
  const resumed=createJobScheduler({db,config:{env:{}}});
  assert.equal((await resumed.runDueJobs()).ran,1);
  assert.deepEqual(JSON.parse(readFileSync(effect,"utf8")),{active:b,effects:1});
  assert.equal(settled().length,1);
  assert.equal(settled()[0].observed_revision,b);
  assert.equal(settled()[0].through_seq,3);
  assert.equal((await resumed.runDueJobs()).ran,0);
  // Later observations coalesce towards the latest desired state, not SHA replay.
  wake("push:4");wake("push:5");writeFileSync(desired,c);
  assert.equal((await resumed.runDueJobs()).ran,1);
  assert.deepEqual(JSON.parse(readFileSync(effect,"utf8")),{active:c,effects:2});
  assert.equal(settled().length,2);
  assert.equal(settled()[1].observed_revision,c);
  assert.equal(wake("push:5").duplicate,true);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test("SPF completion transaction retains pending work on receipt failure and does not settle deferred observations",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"ona-spf-atomic-")),script=join(dir,"fixture.mjs");
 const {db}=openNodeMemoryDb({dbPath:join(dir,"test.sqlite")});
 try{
  writeFileSync(script,"export async function runScheduledHeartbeat({fetch}) {return fetch();}");
  const jobId="convergence:mcp-cogentia";
  syncScheduledJobs(db,[{job_id:jobId,kind:"script",enabled:true,interval_ms:60000,config:{script}}]);
  wakeScheduledJob(db,{jobId,observationRef:"push:1"});
  const scheduler=createJobScheduler({db,config:{env:{}}});
  const result={ok:true,detail:{ok:true,state:"current",desired:"a".repeat(40),active:"a".repeat(40)}};
  db.exec("CREATE TRIGGER fixture_fail_receipt BEFORE INSERT ON event_log WHEN NEW.kind='ona.job.completed' BEGIN SELECT RAISE(ABORT,'fixture receipt failure'); END");
  await assert.rejects(scheduler.runDueJobs({fetch:async()=>result}),/fixture receipt failure/);
  assert.equal(listScheduledJobs(db)[0].run_count,0);
  assert.ok(Date.parse(listScheduledJobs(db)[0].next_run_at)<=Date.now());
  db.exec("DROP TRIGGER fixture_fail_receipt");
  const count=()=>db.prepare("SELECT count(*) n FROM cop_events WHERE kind='ona.job.wake.settled.v1'").get().n;
  assert.equal(count(),0);
  await scheduler.runDueJobs({fetch:async()=>({ok:true,detail:{ok:true,state:"deferred_busy"}})});
  assert.equal(count(),0);
  wakeScheduledJob(db,{jobId,observationRef:"push:2"});
  await scheduler.runDueJobs({fetch:async()=>result});
  assert.equal(count(),1);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test("a wake arriving during convergence is not settled by the older observation",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"ona-spf-frontier-")),script=join(dir,"fixture.mjs");
 const {db}=openNodeMemoryDb({dbPath:join(dir,"test.sqlite")});
 try{
  writeFileSync(script,"export async function runScheduledHeartbeat({fetch}) {return fetch();}");
  const jobId="convergence:mcp-cogentia";
  syncScheduledJobs(db,[{job_id:jobId,kind:"script",enabled:true,interval_ms:60000,config:{script}}]);
  wakeScheduledJob(db,{jobId,observationRef:"push:1"});
  const scheduler=createJobScheduler({db,config:{env:{}}});
  const result={ok:true,detail:{ok:true,state:"current",desired:"a".repeat(40),active:"a".repeat(40)}};
  await scheduler.runDueJobs({fetch:async()=>{
    wakeScheduledJob(db,{jobId,observationRef:"push:2"});
    return result;
  }});
  const settled=()=>db.prepare("SELECT envelope_json FROM cop_events WHERE kind='ona.job.wake.settled.v1' ORDER BY seq").all().map(r=>JSON.parse(r.envelope_json).payload);
  assert.equal(settled().length,1);assert.equal(settled()[0].through_seq,1);
  assert.ok(Date.parse(listScheduledJobs(db)[0].next_run_at)<=Date.now());
  await scheduler.runDueJobs({fetch:async()=>result});
  assert.equal(settled().length,2);assert.equal(settled()[1].through_seq,2);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test("verified convergence forwards atomically, deduplicates results and retries pending work",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"ona-chain-")),script=join(dir,"fixture.mjs");
 const {db}=openNodeMemoryDb({dbPath:join(dir,"test.sqlite")});
 try{
  writeFileSync(script,"export async function runScheduledHeartbeat({fetch}) {return fetch();}");
  const ids=["convergence:preview","convergence:build","convergence:publication"];
  const jobs=ids.map((job_id,i)=>({job_id,kind:"script",interval_ms:3600000,enabled:true,
    config:{script,settle_wakes:true,forward_to:i<2?[ids[i+1]]:[]}}));
  syncScheduledJobs(db,jobs);
  db.prepare("UPDATE scheduled_jobs SET next_run_at=?").run(new Date(Date.now()+3600000).toISOString());
  const scheduler=createJobScheduler({db,config:{env:{}}});
  const wake=(jobId,ref)=>wakeScheduledJob(db,{jobId,observationRef:ref});
  const row=id=>listScheduledJobs(db).find(r=>r.job_id===id);
  const a="a".repeat(40),b="b".repeat(40);
  const success=rev=>({ok:true,detail:{ok:true,state:"current",desired:rev,active:rev}});
  const pending=id=>db.prepare(`SELECT count(*) n FROM cop_events
    WHERE kind='ona.job.wake.v1' AND json_extract(envelope_json,'$.payload.job_id')=?`).get(id).n;
  wake(ids[0],"source:1");
  db.exec(`CREATE TRIGGER fixture_fail_forward BEFORE INSERT ON cop_events
    WHEN NEW.kind='ona.job.wake.v1' AND json_extract(NEW.envelope_json,'$.payload.job_id')='convergence:build'
    BEGIN SELECT RAISE(ABORT,'fixture forward failure'); END`);
  await assert.rejects(scheduler.runDueJobs({fetch:async()=>success(a)}),/fixture forward failure/);
  assert.equal(row(ids[0]).run_count,0);
  assert.equal(pending(ids[1]),0);
  assert.equal(db.prepare("SELECT count(*) n FROM cop_events WHERE kind='ona.job.wake.settled.v1'").get().n,0);
  db.exec("DROP TRIGGER fixture_fail_forward");
  await scheduler.runDueJobs({fetch:async()=>success(a)});
  assert.equal(pending(ids[1]),1);
  await scheduler.runDueJobs({fetch:async()=>({ok:true,detail:{ok:true,state:"deferred_resources"}})});
  assert.equal(pending(ids[2]),0);
  assert.ok(Date.parse(row(ids[1]).next_run_at)<=Date.now()+61000);
  db.prepare("UPDATE scheduled_jobs SET next_run_at=? WHERE job_id=?").run(new Date(Date.now()-1000).toISOString(),ids[1]);
  await scheduler.runDueJobs({fetch:async()=>success(a)});
  assert.equal(pending(ids[2]),1);
  await scheduler.runDueJobs({fetch:async()=>success(a)});
  assert.equal(db.prepare("SELECT count(*) n FROM cop_events WHERE kind='ona.job.wake.settled.v1'").get().n,3);
  wake(ids[0],"source:duplicate-observation");
  await scheduler.runDueJobs({fetch:async()=>success(a)});
  assert.equal(pending(ids[1]),1);
  wake(ids[0],"source:new-revision");
  await scheduler.runDueJobs({fetch:async()=>success(b)});
  assert.equal(pending(ids[1]),2);
  await scheduler.runDueJobs({fetch:async()=>success(b)});
  assert.equal(pending(ids[2]),2);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
