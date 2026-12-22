import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadRegistry } from '../lib/registry.js';
import { resolveNodeJobs } from '../lib/node-agent/job-registry.js';
import { runScheduledHeartbeat } from './ops/cognitive-backup.js';

test('catalogue explicitly enrolls only same-node ONA backups; owner-task remains separate',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'ona-backup-'));
 try{
  const f=path.join(root,'registry.yaml');
  const node={resource_id:'resource://fixture',hostname:'fixture',cognitive_backup:{enabled:true,scheduler:'ona',repo_root:root,receipt_path:path.join(root,'receipt.json')}};
  await fs.writeFile(f,JSON.stringify({nodes:[node]}));
  const n=loadRegistry({registryPath:f}).nodes[0];
  assert.deepEqual(n.cognitive_backup,node.cognitive_backup);
  const resolve=(catalogueNode,hostname='fixture',env={})=>resolveNodeJobs({catalogueNode,hostname,env});
  const j=resolve(n).find(j=>j.job_id==='backup:cognitive-git');
  assert.equal(j.interval_ms,86400000);assert.deepEqual(j.config.args,[root,node.cognitive_backup.receipt_path]);
  assert.equal(resolve(n,'other').length,0);
  assert.equal(resolve({...n,cognitive_backup:{...n.cognitive_backup,scheduler:'owner-task'}}).length,0);
  assert.equal(resolve(n,'fixture',{ONA_JOBS:'false'}).length,0);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('adapter returns only aggregate fresh receipt; fails stale or partial evidence',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'ona-backup-'));
 const runner=path.join(root,'cogentia','scripts','ops','git-sync-clean-repos.js');const receipt=path.join(root,'receipt.json');
 try{
  await fs.mkdir(path.dirname(runner),{recursive:true});
  await fs.writeFile(runner,`const fs=require('node:fs');const a=process.argv.slice(2);const blocked=Number(process.env.FIXTURE_BLOCKED||0);if(process.env.FIXTURE_STALE)process.exit(1);fs.writeFileSync(a[a.indexOf('--receipt')+1],JSON.stringify({schema:'cogentia.repo_sync_receipt.v1',root:a[a.indexOf('--root')+1],checked_at:new Date().toISOString(),apply:true,fetch_only:true,health:{blocked_count:blocked},replication:{inspected:2,fetched:2-blocked,repos:[{repo:'private-example'}]}}));process.exit(blocked?1:0);`);
  const good=await runScheduledHeartbeat({args:[root,receipt]});
  assert.equal(good.ok,true);assert.equal(good.detail.fetched,2);assert.doesNotMatch(JSON.stringify(good),/private-example/);
  const bad=await runScheduledHeartbeat({args:[root,receipt],env:{...process.env,FIXTURE_BLOCKED:'1'}});
  assert.equal(bad.ok,false);assert.equal(bad.detail.blocked,1);
  const stale=await runScheduledHeartbeat({args:[root,receipt],env:{...process.env,FIXTURE_STALE:'1'}});
  assert.equal(stale.ok,false);assert.equal(stale.error,'backup_receipt_not_fresh');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
