import test from 'node:test';
import assert from 'node:assert/strict';
import {documentReceipt,runScheduledHeartbeat as run} from './reconcile-corpus-index.mjs';
const resources={observe:()=>({state:'normal',available_bytes:1024**3}),statfs:()=>({bavail:1024**3,bsize:4})};
const update={ok:true,mode:'update',source_scope:'local_worktrees',source_observation_hash:'a'.repeat(64),index_hash:'b'.repeat(64),
 updated_at:'2026-12-24T00:00:00Z',documents:3,chunks:8,searchable_public:7,source_repo_count:2,source_cached_drift:1,source_cached_unknown:0};
test('receipt proves local revision and reports remote cache drift without claiming remote freshness',()=>{
 const r=documentReceipt(update,{...update,built:true,partial:true});
 assert.equal(r.detail.state,'local_verified');assert.equal(r.detail.cached_drift,1);assert.equal(r.detail.partial,true);
 for(const changed of [{index_hash:'c'.repeat(64)},{source_observation_hash:'c'.repeat(64)},{updated_at:'later'},{chunks:0},{source_scope:'remote'}])
  assert.equal(documentReceipt(update,{...update,built:true,...changed}).ok,false);
});
test('existing CLI update followed by independent readback',async()=>{
 const calls=[];const r=await run({...resources,exec:async(cmd,args)=>{
  calls.push(args);
  return {stdout:JSON.stringify(calls.length===1?update:calls.length===2?{...update,built:true}:{ok:true,state:'requested'})};
 }});
 assert.equal(r.detail.state,'local_verified');assert.equal(calls.length,3);assert.equal(r.detail.embedding_wake.state,'requested');
 assert.deepEqual(calls[0].slice(-4),['index','update','--reconcile','--json']);
 assert.deepEqual(calls[1].slice(-3),['index','status','--json']);
 assert.match(calls[2][0],/embedding-wake\.mjs$/);
});
test('dirty source and resource deferral never report verified index',async()=>{
 const r=await run({...resources,exec:async()=>({stdout:'{"ok":false,"code":"index_source_deferred","source":{"reason":"documentary_checkout_dirty"}}'})});
 assert.equal(r.detail.state,'deferred');
 assert.equal((await run({...resources,observe:()=>({state:'urgent'}),exec:async()=>{throw Error('must not execute')}})).detail.reason,'resources');
});

test('signal failure is recorded separately from documentary verification',async()=>{
 let n=0;
 const r=await run({...resources,exec:async()=>{
  if(++n===3)throw Error('path unavailable');
  return {stdout:JSON.stringify(n===1?update:{...update,built:true})};
 }});
 assert.equal(r.ok,true);assert.equal(r.detail.state,'local_verified');
 assert.deepEqual(r.detail.embedding_wake,{ok:false,state:'deferred'});
});

test('published Git snapshot receipt preserves exact scope and witness checks',()=>{
 const published={...update,source_scope:'published_git',source_cached_drift:0,source_cached_unknown:0};
 assert.equal(documentReceipt(published,{...published,built:true}).detail.state,'published_verified');
 for(const changed of [{source_scope:'local_worktrees'},{source_observation_hash:'c'.repeat(64)},{source_repo_count:3},{index_hash:'c'.repeat(64)}])
  assert.equal(documentReceipt(published,{...published,built:true,...changed}).ok,false);
 assert.equal(documentReceipt({...published,source_scope:'unknown'},{...published,built:true,source_scope:'unknown'}).ok,false);
});
test('published verification reaches the enrolled wake',async()=>{
 const published={...update,source_scope:'published_git',source_cached_drift:0,source_cached_unknown:0};
 let n=0;
 const r=await run({...resources,exec:async()=>({stdout:JSON.stringify(++n===1?published:n===2?{...published,built:true}:{ok:true,state:'requested'})})});
 assert.equal(r.detail.state,'published_verified');assert.equal(r.detail.embedding_wake.state,'requested');assert.equal(n,3);
});
