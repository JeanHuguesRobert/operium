import test from 'node:test';
import assert from 'node:assert/strict';
import {runScheduledHeartbeat as run} from './reconcile-corpus-vectors.mjs';
const resources={observe:()=>({state:'normal',available_bytes:1024**3}),statfs:()=>({bavail:1024**3,bsize:4})};
test('idempotent builder evidence read back, changed generation deferred',async()=>{
 for(const changed of [false,true]){
  let count=0;
  const r=await run({...resources,exec:async(cmd,args)=>{
   assert.equal(cmd,'/usr/bin/nice');assert.equal(args.at(-1),'--json');
   count++;
   return {stdout:JSON.stringify(count===1?{ok:true,qualified_for_search:true,generation:1,rebuilt:[]}:
    {qualified_for_search:true,generation:changed?2:1,indexes:[]})};
  }});
  assert.equal(count,2);assert.equal(r.detail.state,changed?'deferred':'current');
 }
});
test('resource gate and failed projection do not claim convergence',async()=>{
 let called=false;
 const exec=async()=>{called=true;return {stdout:'{"ok":false,"error":"test"}'}};
 assert.equal((await run({...resources,observe:()=>({state:'urgent'}),exec})).detail.state,'deferred');
 assert.equal(called,false);
 assert.equal((await run({...resources,exec})).ok,false);
 assert.equal(called,true);
});
