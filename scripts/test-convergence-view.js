import test from 'node:test';
import assert from 'node:assert/strict';
import {projectConvergence,projectPeerConvergence,latestReceipt,latestSystemdObservation,correlateWindowsReceipt,readNodeConvergence} from '../lib/node-agent/convergence-view.js';
const now=Date.parse('2026-12-11T10:40:00Z');
const detail={state:'current',converged:true,observed_at:new Date(now-3000).toISOString(),desired_version:'1.0.22',installed_version:'1.0.22',loaded_version:'1.0.22',desired_revision:'a'.repeat(40),installed_revision:'a'.repeat(40),secret:'do-not-project'};
const project=d=>projectConvergence(d,{component:'navigation-extension',source:'test',now});
test('fresh evidence requires all three versions and revision; stale is not convergence',()=>{
 assert.equal(project(detail).converged,true);
 assert.equal(project({...detail,loaded_version:'1.0.21'}).converged,false);
 assert.equal(project({...detail,state:'reload_requested'}).converged,false);
 assert.equal(project({...detail,observed_at:new Date(now-601000).toISOString()}).state,'stale');
 assert.equal(project({...detail,observed_at:new Date(now+1000).toISOString()}).converged,null);
 assert.equal(project(null).state,'unconfirmed');
 assert.equal(Object.hasOwn(project(detail),'secret'),false);
});
test('read only typed observations and retain last valid receipt',()=>{
 const line=JSON.stringify({event:'operium.convergence.observed.v1',detail});
 assert.deepEqual(latestReceipt('noise\n'+line+'\n{"event":"other"}'),detail);
});
test('local identity selects only its enrolled source',async()=>{
 const db={prepare:()=>({get:()=>undefined,all:()=>[]})};
 const reads=[];
 const result=await readNodeConvergence({hostname:'i7-thinkpad-jhr'},db,{now,readOwnerReceipt:async s=>{reads.push(s);return detail}});
 assert.deepEqual(reads,['windows-owner-receipt']);assert.equal(result.items[0].converged,true);
 assert.equal((await readNodeConvergence({hostname:'other'},db,{now})).items.length,0);
});

test('fleet rechecks freshness and never forwards arbitrary peer fields',()=>{
 const c={...projectConvergence(detail,{component:'navigation-extension',source:'windows-owner-receipt',now}),secret:'hidden'};
 const view={schema:'operium.node.convergence.v1',items:[c]};
 assert.equal(projectPeerConvergence(view,now).items[0].converged,true);
 assert.equal(projectPeerConvergence(view,now+700000).items[0].converged,null);
 assert.equal(Object.hasOwn(projectPeerConvergence(view,now).items[0],'secret'),false);
});

test('new invocation cannot inherit a prior success, even without a receipt',()=>{
 const unit='navigation-extension-convergence-jhn.service';
 const start='7d4958e842da4a758f6c1cdc7b36dcc5',finish='39f53479d3a045ac8e11786248231fbf';
 const rows=[];
 const add=(x,ms)=>rows.push(JSON.stringify({...x,__REALTIME_TIMESTAMP:String(ms*1000)}));
 add({UNIT:unit,MESSAGE_ID:start,INVOCATION_ID:'old'},now-5000);
 add({_SYSTEMD_INVOCATION_ID:'old',MESSAGE:JSON.stringify({event:'operium.convergence.observed.v1',detail})},now-3000);
 add({UNIT:unit,MESSAGE_ID:finish,INVOCATION_ID:'old',JOB_RESULT:'done'},now-2000);
 assert.equal(latestSystemdObservation(rows.join('\n')).state,'current');
 add({UNIT:unit,MESSAGE_ID:start,INVOCATION_ID:'new'},now-1000);
 assert.equal(latestSystemdObservation(rows.join('\n')).state,'run_in_progress');
 add({UNIT:unit,INVOCATION_ID:'new',JOB_RESULT:'failed'},now);
 assert.equal(latestSystemdObservation(rows.join('\n')).state,'failed');
 add({UNIT:unit,MESSAGE_ID:start,INVOCATION_ID:'third'},now+1000);
 add({UNIT:unit,MESSAGE_ID:finish,INVOCATION_ID:'third',JOB_RESULT:'done'},now+2000);
 assert.equal(latestSystemdObservation(rows.join('\n')).state,'receipt_missing');
});
test('Windows scheduler failure and missing receipt supersede previous success',()=>{
 const last_run_at=new Date(now-4000).toISOString();
 assert.equal(correlateWindowsReceipt(detail,{last_run_at,result:0,running:false}),detail);
 assert.equal(correlateWindowsReceipt(detail,{last_run_at,result:1,running:false}).state,'failed');
 assert.equal(correlateWindowsReceipt(detail,{last_run_at,result:0,running:true}).state,'run_in_progress');
 assert.equal(correlateWindowsReceipt(detail,{last_run_at:new Date(now).toISOString(),result:0}).state,'receipt_missing');
});

import {summarizeCollection,projectCollection} from '../lib/node-agent/convergence-view.js';
test('collection completion separate from convergence, verified batch history retained after empty scan',()=>{
 const active='b'.repeat(40),at=new Date(now-3000).toISOString();
 const batch={event:'verified',removed:16,reclaimed_bytes:500,observed_at:at,health_after:{8765:true,8791:true,8794:true,8796:true}};
 const base={latest:{active,ok:true,complete:true,unqualified:22},history:[batch,{event:'remove_intent',secret:'private'}],remaining:42,jobAt:at,jobDetail:{active,state:'current',collection:{ok:true,state:'already_observed',complete:true}}};
 const p=summarizeCollection(base,now);
 assert.equal(p.complete,true);assert.equal(p.verified_removed,16);assert.equal(p.last_batch_removed,16);assert.equal(p.history_partial,true);
 assert.equal(p.remaining,42);assert.equal(p.unqualified,22);assert.equal(JSON.stringify(p).includes('private'),false);
 assert.equal(projectCollection(p,now+700000).complete,null);
 assert.equal(summarizeCollection({...base,jobDetail:{active:'c'.repeat(40),collection:{ok:true,state:'current',complete:true}}},now).complete,null);
 const busy=summarizeCollection({...base,jobDetail:{state:'deferred_busy'}},now);
 assert.equal(busy.state,'deferred_busy');assert.equal(busy.complete,null);assert.equal(busy.verified_removed,16);
 assert.equal(projectConvergence({state:'deferred_busy',ok:true},{component:'mcp-cogentia',source:'ona-job-journal',observedAt:at,now}).converged,null);
});

test('ONA retains a fresh Living Code blocker without reporting convergence',async()=>{
 const at=new Date(now-3000).toISOString();
 const blocked={runtime_mode:'living_code',state:'source_sync_blocked',ok:false,desired:'a'.repeat(40),installed_revision:'a'.repeat(40),observed_at:at};
 const db={prepare:sql=>({all:()=>[{job_id:'convergence:mcp-cogentia',last_run_at:at,last_ok:0}],get:()=>({logged_at:at,detail_json:JSON.stringify({ok:false,detail:blocked})})})};
 const r=await readNodeConvergence({hostname:'other'},db,{now});
 assert.equal(r.items[0].state,'source_sync_blocked');
 assert.equal(r.items[0].converged,false);
 assert.equal(r.items[0].runtime_mode,'living_code');
});

import {openNodeMemoryDb} from '../lib/node-agent/db.js';
import {syncScheduledJobs,wakeScheduledJob} from '../lib/node-agent/job-scheduler.js';
import {readMaintenanceWakeBuffer} from '../lib/node-agent/convergence-view.js';
test('maintenance buffer is a projection of unacknowledged wakes and prevents stale green',async()=>{
 const {db}=openNodeMemoryDb({dbPath:':memory:'});
 try{
  const jobId='convergence:mcp-cogentia';
  syncScheduledJobs(db,[{job_id:jobId,kind:'script',enabled:true,interval_ms:60000,config:{script:'fixture'}}]);
  const at=new Date().toISOString();
  const prior={ok:true,state:'verified',desired:'a'.repeat(40),active:'a'.repeat(40),observed_at:at};
  db.prepare('UPDATE scheduled_jobs SET last_run_at=?,last_ok=1 WHERE job_id=?').run(at,jobId);
  db.prepare('INSERT INTO event_log(kind,detail_json,logged_at,expires_at) VALUES(?,?,?,?)').run('ona.job.completed',JSON.stringify({job_id:jobId,ok:true,detail:prior}),at,at);
  const read=async()=> (await readNodeConvergence({hostname:'fixture'},db)).items[0];
  assert.deepEqual(readMaintenanceWakeBuffer(db,jobId),{pending:0,oldest_pending_at:null});
  assert.equal((await read()).converged,true);
  wakeScheduledJob(db,{jobId,observationRef:'private-fixture-locator'});
  wakeScheduledJob(db,{jobId,observationRef:'fixture-second'});
  const pending=await read();
  assert.equal(pending.wake_buffer.pending,2);
  assert.equal(pending.converged,null);
  assert.equal(pending.state,'pending_wake');
  assert.equal(pending.last_state,'verified');
  const peer=projectPeerConvergence({schema:'operium.node.convergence.v1',items:[pending]});
  assert.equal(peer.items[0].state,'pending_wake');
  assert.equal(peer.items[0].converged,null);
  assert.ok(pending.wake_buffer.oldest_pending_at);
  assert.ok(!JSON.stringify(pending).includes('private-fixture-locator'));
  const frontier=db.prepare("SELECT MAX(seq) AS seq FROM cop_events WHERE kind='ona.job.wake.v1'").get().seq;
  db.prepare('INSERT INTO cop_events(id,kind,envelope_json,created_at) VALUES(?,?,?,?)').run('fixture-settlement','ona.job.wake.settled.v1',JSON.stringify({payload:{job_id:jobId,through_seq:frontier}}),at);
  assert.equal((await read()).wake_buffer.pending,0);
  assert.equal((await read()).converged,true);
  wakeScheduledJob(db,{jobId,observationRef:'fixture-third'});
  assert.equal((await read()).wake_buffer.pending,1);
  assert.equal((await read()).converged,null);
 }finally{db.close();}
});

test('JHN convergence needs public bytes, current source or proven equivalent input, and fresh job evidence',async()=>{
 const {db}=openNodeMemoryDb({dbPath:':memory:'});
 try{
  const id='convergence:jhn-frontend',a='a'.repeat(40),b='b'.repeat(40),at=new Date(now).toISOString();
  syncScheduledJobs(db,[{job_id:id,kind:'script',enabled:true,interval_ms:180000,config:{script:'fixture'}}]);
  const d={ok:true,state:'verified',desired:b,active:b,installed_revision:b,public_verified:true,observed_at:at};
  function record(detail,ok=true){
   db.prepare('UPDATE scheduled_jobs SET last_run_at=?,last_ok=? WHERE job_id=?').run(at,Number(ok),id);
   db.prepare('INSERT INTO event_log(kind,detail_json,logged_at,expires_at) VALUES(?,?,?,?)').run('ona.job.completed',JSON.stringify({job_id:id,ok,detail}),at,at);
  }
  const read=async()=> (await readNodeConvergence({hostname:'fracta2'},db,{now,readOwnerReceipt:async()=>null})).items.find(x=>x.component==='jhn-frontend');
  record(d);const p=await read();assert.equal(p.converged,true);
  assert.equal(projectPeerConvergence({schema:'operium.node.convergence.v1',items:[p]},now).items[0].converged,true);
  record({...d,active:a,installed_revision:a,source_compatible:true,state:'current'});assert.equal((await read()).converged,true);
  record({...d,public_verified:false});assert.equal((await read()).converged,false);
  record({...d,state:'awaiting_build',active:a,installed_revision:a});assert.equal((await read()).converged,false);
  record({...d,state:'publication_unverified',ok:false},false);assert.equal((await read()).state,'publication_unverified');
  db.prepare('INSERT INTO event_log(kind,detail_json,logged_at,expires_at) VALUES(?,?,?,?)').run('ona.job.started',JSON.stringify({job_id:id}),at,at);
  assert.equal((await read()).state,'receipt_missing');
 }finally{db.close();}
});

import {createJobScheduler} from '../lib/node-agent/job-scheduler.js';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
test('all enrolled convergence targets expose durable starts and bounded repair receipts',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'ona-convergence-view-'));
 const {db}=openNodeMemoryDb({dbPath:':memory:'});
 try{
  const script=join(dir,'fixture.mjs');writeFileSync(script,'export async function runScheduledHeartbeat({fetch}) {return fetch();}');
  const id='convergence:living-books:previews',a='a'.repeat(40);
  syncScheduledJobs(db,[{job_id:id,kind:'script',enabled:true,interval_ms:60000,config:{script,settle_wakes:true}}]);
  const scheduler=createJobScheduler({db,config:{env:{}}});
  const wake=ref=>wakeScheduledJob(db,{jobId:id,observationRef:ref});
  const read=async()=> (await readNodeConvergence({hostname:'fixture'},db)).items[0];
  wake('source:1');
  await scheduler.runDueJobs({fetch:async()=>{
   assert.equal((await read()).state,'receipt_missing');assert.notEqual((await read()).converged,true);
   return {ok:false,detail:{ok:false,state:'build_failed',desired:a,recovery_exhausted:true}};
  }});
  const failure=await read();assert.equal(failure.state,'build_failed');assert.equal(failure.recovery_exhausted,true);assert.notEqual(failure.converged,true);
  assert.equal(projectPeerConvergence({schema:'operium.node.convergence.v1',items:[failure]}).items[0].recovery_exhausted,true);
  wake('source:2');
  await scheduler.runDueJobs({fetch:async()=>({ok:true,detail:{ok:true,state:'verified',desired:a,active:a}})});
  const good=await read();assert.equal(good.converged,true);assert.equal(good.wake_buffer.pending,0);
  assert.equal(projectPeerConvergence({schema:'operium.node.convergence.v1',items:[good]}).items[0].converged,true);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});


test('Consent has independent convergence evidence within the MCP invocation',async()=>{
 const {db}=openNodeMemoryDb({dbPath:':memory:'});
 try{
  const id='convergence:mcp-cogentia',a='a'.repeat(40),b='b'.repeat(40),at=new Date(now).toISOString();
  syncScheduledJobs(db,[{job_id:id,kind:'script',enabled:true,interval_ms:180000,config:{script:'fixture'}}]);
  const parent={ok:true,state:'current',desired:b,active:b,observed_at:at,runtime_mode:'living_code'};
  const consent={...parent,active:a,state:'dependency_preparation_required',ok:false};
  function record(detail,ok=true){
   db.prepare('UPDATE scheduled_jobs SET last_run_at=?,last_ok=? WHERE job_id=?').run(at,Number(ok),id);
   db.prepare('INSERT INTO event_log(kind,detail_json,logged_at,expires_at) VALUES(?,?,?,?)').run('ona.job.completed',JSON.stringify({job_id:id,ok,detail}),at,at);
  }
  const read=async()=>Object.fromEntries((await readNodeConvergence({hostname:'fracta2'},db,{now,readOwnerReceipt:async()=>null,readCollection:async()=>({latest:null,history:[],remaining:null})})).items.map(x=>[x.component,x]));
  record({...parent,consent});let r=await read();
  assert.equal(r['mcp-cogentia'].converged,true);assert.equal(r['cogentia-jhn-consent'].converged,false);
  assert.equal(r['cogentia-jhn-consent'].state,'dependency_preparation_required');
  record({...parent,consent:parent});r=await read();assert.equal(r['cogentia-jhn-consent'].converged,true);
  assert.equal(projectPeerConvergence({schema:'operium.node.convergence.v1',items:[r['cogentia-jhn-consent']]},now).items[0].converged,true);
  record({...parent,consent:{...parent,observed_at:undefined}});assert.equal((await read())['cogentia-jhn-consent'].state,'receipt_missing');
  record(parent);assert.notEqual((await read())['cogentia-jhn-consent'].converged,true);
  record({ok:true,state:'deferred_busy',observed_at:at});
  r=await read();assert.equal(r['cogentia-jhn-consent'].state,'deferred_busy');
  assert.equal(r['cogentia-jhn-consent'].converged,null);

  record({...parent,consent:parent});
  db.prepare('INSERT INTO event_log(kind,detail_json,logged_at,expires_at) VALUES(?,?,?,?)').run('ona.job.started',JSON.stringify({job_id:id}),at,at);
  assert.equal((await read())['cogentia-jhn-consent'].state,'receipt_missing');
 }finally{db.close();}
});


test('a live divergence requiring restart is projected, not reported as convergence',()=>{
 const p=projectConvergence({state:'restart_required',ok:false,desired:'a'.repeat(40),installed_revision:'a'.repeat(40),active:'b'.repeat(40),observed_at:new Date(now-3000).toISOString()},{component:'corpus-file-browser',source:'ona-job-journal',now});
 assert.equal(p.state,'restart_required');assert.equal(p.converged,false);
});
