import test from 'node:test';
import assert from 'node:assert/strict';
import {convergenceDecision} from './ops/mainline-convergence.js';
import {resolveNodeJobs} from '../lib/node-agent/job-registry.js';
const a='a'.repeat(40),b='b'.repeat(40);
test('current, changed and invalid revisions',()=>{
  assert.equal(convergenceDecision(a,a),'current');assert.equal(convergenceDecision(a,b),'deploy');
  assert.throws(()=>convergenceDecision('main',a),/invalid_revision/);
});
test('pilot is explicitly enabled on the owning node only',()=>{
  const node={resource_id:'resource://fracta2',mainline_convergence:{enabled:true,services:['mcp-cogentia.service']}};
  const jobs=(catalogueNode,hostname,env={})=>resolveNodeJobs({catalogueNode,hostname,env});
  assert.equal(jobs(node,'fracta2').find(j=>j.job_id==='convergence:mcp-cogentia').interval_ms,180000);
  assert.equal(jobs(node,'other').length,0);
  assert.ok(!jobs({...node,mainline_convergence:{enabled:false}},'fracta2').some(j=>j.job_id.startsWith('convergence:')));
  assert.equal(jobs(node,'fracta2').find(j=>j.job_id==='health:public-web').interval_ms,86_400_000);
  assert.equal(jobs(node,'fracta2',{ONA_JOBS:'0'}).length,0);
});

import {loadRegistry} from '../lib/registry.js';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
test('catalogue file survives normalization into scheduled job',()=>{
 const d=mkdtempSync(join(tmpdir(),'ona-convergence-'));
 try {
  const p=join(d,'resources.yaml');
  writeFileSync(p,JSON.stringify({nodes:[{hostname:'fracta2',resource_id:'resource://fracta2',mainline_convergence:{enabled:true,services:['mcp-cogentia.service']}}]}));
  const catalogue=loadRegistry({registryPath:p});
  assert.ok(catalogue.ok);
  assert.ok(resolveNodeJobs({catalogue,hostname:'fracta2',env:{}}).some(j=>j.job_id==='convergence:mcp-cogentia'));
 } finally {rmSync(d,{recursive:true,force:true});}
});

import {parseMcpDependencyLock,dependencyDifferences} from './ops/mainline-convergence.js';
test('exact app-owned sibling lock identifies all dependency changes',()=>{
 const lock={schema:'operium.mcp-release-dependencies/v1',revisions:{Inox:a,inseme:b,operium:a},inseme_runtime_lock_sha256:'c'.repeat(64)};
 assert.deepEqual(parseMcpDependencyLock(JSON.stringify(lock)),lock);
 assert.deepEqual(dependencyDifferences(lock,lock.revisions),[]);
 for(const n of Object.keys(lock.revisions))
  assert.deepEqual(dependencyDifferences(lock,{...lock.revisions,[n]:null}),[n]);
 for(const x of [{...lock,revisions:{Inox:a,inseme:b}},{...lock,revisions:{...lock.revisions,inseme:'main'}},
  {...lock,revisions:{...lock.revisions,other:a}},{...lock,inseme_runtime_lock_sha256:'x'},{...lock,extra:true}])
  assert.throws(()=>parseMcpDependencyLock(x),/invalid_mcp_dependency_lock/);
});

test('declared convergence targets are platform-neutral and node-local',()=>{
 const targets=[
  {id:'navigation-extension:local',enabled:true,script:'cogentia/scripts/ops/reconcile-navigation-extension.mjs',args:['C:/fixture/extension','C:/fixture/release/manifest.json'],interval_ms:60000},
  {id:'website:fixture',enabled:true,script:'operium/scripts/ops/fixture-deploy.js'},
  {id:'disabled',enabled:false,script:'not-used'},
 ];
 const node={hostname:'thinkpad',resource_id:'resource://thinkpad',mainline_convergence:{enabled:true,targets}};
 const jobs=resolveNodeJobs({catalogueNode:node,hostname:'thinkpad',env:{}});
 assert.deepEqual(jobs.map(j=>j.job_id),['convergence:navigation-extension:local','convergence:website:fixture']);
 assert.deepEqual(jobs[0].config.args,targets[0].args);
 assert.equal(jobs[0].interval_ms,60000);
 assert.equal(resolveNodeJobs({catalogueNode:node,hostname:'other',env:{}}).length,0);
 assert.equal(resolveNodeJobs({catalogueNode:node,hostname:'thinkpad',env:{ONA_JOBS:'convergence:website:fixture'}}).length,1);
 for(const target of [{...targets[0],script:'../arbitrary.js'},{...targets[0],interval_ms:0},{...targets[0],args:[{}]}]){
  assert.throws(()=>resolveNodeJobs({catalogueNode:{...node,mainline_convergence:{enabled:true,targets:[target]}},hostname:'thinkpad',env:{}}),/invalid_mainline_convergence_target/);
 }
 assert.throws(()=>resolveNodeJobs({catalogueNode:{...node,mainline_convergence:{enabled:true,targets:[targets[0],targets[0]]}},hostname:'thinkpad',env:{}}),/duplicate_mainline_convergence_target/);
});

import {withReleaseLifecycleLock} from './ops/mainline-convergence.js';
import {spawnSync} from 'node:child_process';
test('lifecycle lock is exclusive across processes and released after return or error', {skip:process.platform!=='linux'},()=>{
 const d=mkdtempSync(join(tmpdir(),'ona-lifecycle-')),file=join(d,'lifecycle.lock');
 try{
  const probe=()=>spawnSync('/usr/bin/flock',['-n',file,'/bin/true']).status;
  assert.equal(probe(),0);
  withReleaseLifecycleLock(()=>assert.equal(probe(),1),{file});
  assert.equal(probe(),0);
  assert.throws(()=>withReleaseLifecycleLock(()=>{throw Error('fixture')},{file}),/fixture/);
  assert.equal(probe(),0);
 }finally{rmSync(d,{recursive:true,force:true});}
});

import {convergenceException} from './ops/mainline-convergence.js';
test('local lock contention is a deferred observation, not successful convergence or failure',()=>{
 const result=convergenceException(Error('release_lifecycle_busy'));
 assert.equal(result.ok,true);assert.equal(result.detail.state,'deferred_busy');assert.equal(result.detail.active,undefined);
 assert.equal(convergenceException(Error('deployment_busy_or_reconciliation_required')).ok,false);
 assert.equal(convergenceException(Error('unexpected_release_lifecycle_lock')).ok,false);
});

import {collectionCacheCurrent} from './ops/mainline-convergence.js';
test('collector code changes, age and retirement of ONA dependencies reopen a completed scan',()=>{
 const cached={active:a,ok:true,complete:true,collector_sha256:'digest'};
 const input={active:a,collectorSha:'digest',ageMs:10};
 assert.equal(collectionCacheCurrent(cached,input),true);
 assert.equal(collectionCacheCurrent(cached,{...input,collectorSha:'new'}),false);
 assert.equal(collectionCacheCurrent(cached,{...input,ageMs:600001}),false);
 assert.equal(collectionCacheCurrent(cached,{...input,otherScanNewer:true}),false);
 assert.equal(collectionCacheCurrent(cached,{...input,pendingRetirement:true}),false);
 assert.equal(collectionCacheCurrent({...cached,collector_sha256:undefined},input),false);
});
