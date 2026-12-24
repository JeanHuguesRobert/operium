import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {bindings,inventory,missing,makePack,importPack,forwardPeer,forward,replicaFailure} from './ops/artifact-replica.mjs';
import {resolveNodeJobs} from '../lib/node-agent/job-registry.js';
const h=b=>createHash('sha256').update(b).digest('hex');
const peer={host:'fixture',platform:'unix',root:'/fixture/archive',repo_root:'/fixture/repos'};
async function fixture(fn){const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'artifact-replica-'));try{const roots=[path.join(tmp,'a'),path.join(tmp,'b')];for(const r of roots){await fs.mkdir(r,{mode:0o700});for(const k of ['objects','refs'])await fs.mkdir(path.join(r,k),{mode:0o700});}await fn(roots,await Promise.all(roots.map(r=>bindings(r))));}finally{await fs.rm(tmp,{recursive:true,force:true});}}
test('offline, lost ack and rejoin: inventory is authoritative, no duplicate writes',async()=>fixture(async([a,b],[s,t])=>{
 s.objects.put('old');s.refs.put('old manifest');t.objects.put('old');t.refs.put('old manifest');s.objects.put('new');s.refs.put('new manifest');
 const local=inventory(a,s);let pack,online=false,lost=true,sends=0;
 const remoteCall=async(_p,op,d)=>{if(!online)throw Error('offline');if(op==='inventory')return inventory(b,t);const ack=importPack(t,pack,d);if(lost){lost=false;throw Error('lost ack');}return ack;};
 const args={root:a,stores:s,local,peer,remoteCall,send:async x=>{pack=x;sends++;}};
 await assert.rejects(forwardPeer(args),/offline/);assert.equal(sends,0);online=true;
 await assert.rejects(forwardPeer(args),/lost ack/);assert.equal(sends,1);assert.deepEqual(inventory(b,t),local);
 const r=await forwardPeer(args);assert.equal(r.transferred,0);assert.equal(sends,1);
 s.objects.put('another');const next=await forwardPeer({...args,local:inventory(a,s)});assert.equal(next.transferred,1);assert.equal(sends,2);
}));
test('corrupt transport refuses all writes; receiver retains independent extra history',async()=>fixture(async([a,b],[s,t])=>{
 s.objects.put('one');s.refs.put('manifest');t.objects.put('independent history');const i=inventory(a,s),m=missing(i,inventory(b,t)),p=makePack(s,m);assert.throws(()=>importPack(t,p,'0'.repeat(64)),/digest_mismatch/);assert.equal(inventory(b,t).objects.length,1);assert.equal(importPack(t,p,h(p)).objects,1);assert.equal(inventory(b,t).objects.length,2);assert.equal(missing(i,inventory(b,t)).length,0);
}));
test('explicit ONA producer has independent capture and forward cadences',()=>{
 const n={hostname:'fixture',resource_id:'resource://fixture',cognitive_backup:{enabled:true,scheduler:'ona',repo_root:'/repos',receipt_path:'/receipt',artifacts:{enabled:true,root:'/archive',peers:[peer]}}};
 const jobs=resolveNodeJobs({catalogueNode:n,hostname:'fixture',env:{}});assert.equal(jobs.find(j=>j.job_id==='backup:cognitive-artifacts-capture').interval_ms,86400000);assert.equal(jobs.find(j=>j.job_id==='backup:cognitive-artifacts-forward').interval_ms,3600000);assert.equal(resolveNodeJobs({catalogueNode:n,hostname:'other',env:{}}).length,0);
});
test('per-replica failures retain phase and safe reason, never raw private transport text',async()=>fixture(async([a,b],[s,t])=>{
 s.objects.put('artifact');t.objects.put('artifact');
 const peers=[peer,{...peer,host:'private-fixture'}];
 const result=await forward(a,undefined,peers,{remoteCall:async(p,op)=>{
  if(p===peers[1])throw Object.assign(Error('private path and sensitive diagnostic'),{code:255});
  assert.equal(op,'inventory');return inventory(b,t);
 }});
 assert.equal(result.verified,1);assert.equal(result.failed,1);
 assert.deepEqual(result.failures,[{peer_index:1,phase:'initial_inventory',reason:'ssh_failed'}]);
 assert.ok(!JSON.stringify(result).includes('private'));
 assert.equal(replicaFailure(Object.assign(Error('private'),{killed:true})),'timeout');
 assert.equal(replicaFailure(Error('invalid_peer_ack')),'invalid_peer_ack');
 assert.equal(replicaFailure(Error('private message')),'unclassified_failure');
}));
