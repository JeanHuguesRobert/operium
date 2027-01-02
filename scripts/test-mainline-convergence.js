import test from 'node:test';
import assert from 'node:assert/strict';
import {convergenceDecision,fingerprintBuildFiles} from './ops/mainline-convergence.js';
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
  assert.deepEqual(jobs(node,'fracta2').find(j=>j.job_id==='convergence:mcp-cogentia').config.github_wake,
    [{repository:'JeanHuguesRobert/cogentia',event:'push',ref:'refs/heads/main'}]);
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

import {livingSourcePlan,livingMcpDecision,livingPreparationRequired,reconcileLivingMcp} from './ops/mainline-convergence.js';
const sourceBranches={cogentia:'main',Inox:'master',inseme:'main',operium:'main'};
const vector=rev=>Object.fromEntries(Object.keys(sourceBranches).map(k=>[k,rev]));
const sources=rev=>Object.fromEntries(Object.entries(sourceBranches).map(([k,branch])=>[k,{branch,revision:rev,dirty:false}]));
test('Living Code observes all siblings, retains historical Inox branch and refuses dirty or unknown input',()=>{
 const local=sources(a),desired=vector(a);
 assert.equal(livingMcpDecision({local,desired,startup:sources(a),healthy:true}).state,'current');
 assert.equal(livingMcpDecision({local,desired,startup:null,healthy:true}).state,'startup_observation_required');
 assert.equal(livingMcpDecision({local,desired:vector(b),startup:sources(a),healthy:true}).state,'source_advanced');
 local.inseme.dirty=true;
 assert.deepEqual(livingSourcePlan(local,desired).blocked,['inseme']);
 assert.equal(livingMcpDecision({local,desired,startup:sources(a),healthy:true}).state,'source_sync_blocked');
});
test('Living Code does not classify dependency/build changes as source-only',()=>{
 for(const p of ['pnpm-lock.yaml','packages/foo/package.json','deploy/mcp-events-runtime/package-lock.json','packages/cop-core/src/index.ts','deno.lock','tsconfig.build.json','scripts/build-foo.js'])
  assert.equal(livingPreparationRequired([p]),true,p);
 assert.equal(livingPreparationRequired(['scripts/cogentia.js']),false);
});
function livingFixture({dirty=false,dep=false,advance=false,unknown=false,already=false,badReceipt=false}={}){
 let local=sources(already?b:a),desired=vector(b),startup=unknown?null:sources(already?b:a),pid='10';
 if(dirty)local.cogentia.dirty=true;
 const calls=[];
 const adapter={
  observe:()=>structuredClone(local),desired:()=>structuredClone(desired),
  health:()=>({ok:true,mcp:'cogentia-mcp',source_at_startup:structuredClone(startup)}),
  inspect:()=>({WorkingDirectory:'/srv/cogentia/repos/cogentia',ActiveState:'active',MainPID:pid}),
  needsPreparation:()=>dep,
  sync:(name,expected)=>{assert.equal(expected,desired[name]);calls.push('sync:'+name);local[name].revision=expected;return {status:'FAST_FORWARDED'};},
  preflight:()=>{calls.push('preflight');if(advance)desired.cogentia='c'.repeat(40);},
  restart:(...args)=>{assert.equal(args.length,0);calls.push('restart');pid='11';startup=sources(b);return {ok:true,state:'verified',new_pid:badReceipt?'12':pid,request_id:'fixture'};}
 };
 return {adapter,calls};
}
test('Living Code synchronizes the real repositories and restarts without a SHA selector',()=>{
 const f=livingFixture(),r=reconcileLivingMcp(f.adapter);
 assert.equal(r.ok,true);assert.equal(r.state,'verified');assert.equal(r.active,b);
 assert.deepEqual(f.calls,['sync:cogentia','sync:Inox','sync:inseme','sync:operium','preflight','restart']);
});
test('Living Code keeps current processes and preserves WIP or unqualified dependencies',()=>{
 for(const [options,state,ok] of [
  [{already:true},'current',true],[{dirty:true},'source_sync_blocked',false],
  [{dep:true},'dependency_preparation_required',false],[{unknown:true},'startup_observation_required',false]
 ]){
  const f=livingFixture(options),r=reconcileLivingMcp(f.adapter);
  assert.equal(r.state,state);assert.equal(r.ok,ok);assert.deepEqual(f.calls,[]);
 }
});
test('Living Code observes concurrent advance and rejects mismatched restart receipts',()=>{
 const f=livingFixture({advance:true}),r=reconcileLivingMcp(f.adapter);
 assert.equal(r.state,'source_advanced');assert.equal(r.ok,false);assert.ok(!f.calls.includes('restart'));
 const g=livingFixture({badReceipt:true}),bad=reconcileLivingMcp(g.adapter);
 assert.equal(bad.ok,false);assert.equal(bad.state,'observation_failed');
});

test('Consent and independent ONA use the same canonical convergence contract',()=>{
 for(const [key,root,health] of [
  ['daemon','/var/lib/cogentia',{ok:true,service:'cogentia-local'}],
  ['consent','/srv/cogentia/repos/cogentia',{ok:true,service:'cogentia-jhn-consent'}],
  ['ona','/srv/cogentia/repos/operium',{ok:true,service:'operium-node-agent',node_id:'resource://fracta2'}]
 ]){
  const f=livingFixture(),h=f.adapter.health,inspect=f.adapter.inspect;
  f.adapter.inspect=()=>({...inspect(),WorkingDirectory:root});
  f.adapter.health=()=>({...health,source_at_startup:h().source_at_startup});
  const result=reconcileLivingMcp(f.adapter,key);
  assert.equal(result.ok,true,key);assert.equal(result.runtime_mode,'living_code');
  assert.equal(result.active,b);
  assert.deepEqual(f.calls,['sync:cogentia','sync:Inox','sync:inseme','sync:operium','preflight','restart']);
 }
});

test('independent WIP does not block current execution inputs, but still prevents dirty fast-forward',()=>{
 const local=sources(a),desired=vector(a);
 local.inseme.dirty=true;local.inseme.execution_dirty=false;
 const startup=structuredClone(local);
 assert.equal(livingMcpDecision({local,desired,startup,healthy:true}).state,'current');
 assert.deepEqual(livingSourcePlan(local,{...desired,inseme:b},startup).blocked,['inseme']);
 local.inseme.execution_dirty=true;
 assert.deepEqual(livingSourcePlan(local,desired,startup).blocked,['inseme']);
});

import {livingPreparationKind,verifyPreparedPnpmLock} from './ops/mainline-convergence.js';
test('COP source changes use existing build; changed dependency locks remain blocked',()=>{
 assert.equal(livingPreparationKind('inseme',['packages/cop-core/src/cop-event-artifacts.js','packages/cop-core/bin/artifact-store.js']),'cop_core_build');
 assert.equal(livingPreparationKind('inseme',['packages/cop-core/src/index.ts','pnpm-lock.yaml']),'unsupported');
 assert.equal(livingPreparationKind('inseme',['packages/cop-core/package.json']),'unsupported');
 assert.equal(livingPreparationKind('inseme',['packages/cop-core/tsconfig.build.json']),'unsupported');
 assert.equal(livingPreparationKind('operium',['packages/cop-core/src/index.ts']),'unsupported');
 assert.equal(livingPreparationKind('inseme',['docs/cop-persistence-source-vs-projection.md']),'none');
 assert.equal(livingPreparationKind('inseme',['packages/cop-core/ImplementationProfiles.md']),'none');
 assert.equal(livingPreparationKind('inseme',['packages/cop-core/Architecture.md','packages/cop-core/src/index.ts']),'cop_core_build');
 assert.equal(livingPreparationKind('inseme',['packages/cop-core/ImplementationProfiles.md','packages/cop-core/package.json']),'unsupported');
 assert.equal(livingPreparationKind('inseme',['packages/cop-core/resources/fixture.md']),'unsupported');
});
test('standalone console manifests do not require service dependency preparation',()=>{
 const consolePaths=['apps/console/package.json','apps/console/package-lock.json'];
 assert.equal(livingPreparationKind('operium',consolePaths),'none');
 assert.equal(livingPreparationKind('operium',[...consolePaths,'package-lock.json']),'unsupported');
 assert.equal(livingPreparationKind('operium',['apps/other/package.json']),'unsupported');
 assert.equal(livingPreparationKind('cogentia',consolePaths),'unsupported');
});
test('independent Olé Olé build addition does not manufacture shared dependency preparation',async()=>{
 const {appBuildScriptAdditionsOnlyManifestChange}=await import('./ops/mainline-convergence.js');
 const m={name:'@inseme/app-oleole',scripts:{build:'vite build','build:fracta-preview':'node scripts/build-fracta-preview.js'},dependencies:{vite:'1'}};
 const a={...m,scripts:{...m.scripts,'build:fracta-public':'VITE_BASE_PATH=/ VITE_OUT_DIR=dist-fracta-public node scripts/build-fracta-preview.js'}};
 const compare=x=>appBuildScriptAdditionsOnlyManifestChange(JSON.stringify(m),JSON.stringify(x));
 assert.equal(compare(a),true);
 for(const x of [m,{...a,dependencies:{vite:'2'}},{...a,scripts:{...a.scripts,postinstall:'node changed.js'}},
   {...a,scripts:{...a.scripts,build:'other'}},{...a,scripts:{...a.scripts,'build:fracta-preview':'other'}},
   {...a,scripts:{...a.scripts,'build:fracta-public':null}}])assert.equal(compare(x),false);
 const p=['apps/oleole/package.json','apps/oleole/scripts/build-fracta-preview.js'];
 assert.equal(livingPreparationKind('inseme',p),'unsupported');
 const opt={oleoleBuildOnly:true};
 assert.equal(livingPreparationKind('inseme',p,opt),'none');
 assert.equal(livingPreparationKind('inseme',[...p,'pnpm-lock.yaml'],opt),'unsupported');
 assert.equal(livingPreparationKind('inseme',[...p,'packages/cop-core/src/index.ts'],opt),'cop_core_build');
 assert.equal(livingPreparationKind('inseme',[...p,'apps/platform/package.json'],opt),'unsupported');
 assert.equal(livingPreparationKind('cogentia',p,opt),'unsupported');
});
test('root pnpm lock-only update requires proof of a prepared installation',()=>{
 assert.equal(livingPreparationKind('cogentia',['pnpm-lock.yaml']),'pnpm_prepared');
 assert.equal(livingPreparationKind('cogentia',['pnpm-lock.yaml','package.json']),'unsupported');
 assert.equal(livingPreparationKind('cogentia',['apps/other/pnpm-lock.yaml']),'unsupported');
 const graph='importers: {".": {}}\npackages: {"semver@7.8.6": {}}\nsnapshots: {"semver@7.8.6": {}}\n';
 const manager='importers: {".": {packageManagerDependencies: {pnpm: {version: "12.26.0", specifier: "12.26.0"}}}}\n';
 const source=manager+'---\n'+graph;
 assert.equal(verifyPreparedPnpmLock(source,graph,'12.26.0'),1);
 assert.throws(()=>verifyPreparedPnpmLock(source,graph.replaceAll('7.8.6','7.8.5'),'12.26.0'),/not_qualified/);
 assert.throws(()=>verifyPreparedPnpmLock(source,graph,'12.26.1'),/not_qualified/);
 assert.throws(()=>verifyPreparedPnpmLock(source,source,'12.26.0'),/not_qualified/);
 const f=livingFixture();
 f.adapter.preparationKind=name=>name==='cogentia'?'pnpm_prepared':'none';
 const blocked=reconcileLivingMcp(f.adapter);
 assert.equal(blocked.state,'dependency_preparation_required');
 assert.deepEqual(f.calls,[]);
 const g=livingFixture(),observe=g.adapter.observe;
 g.adapter.observe=()=>({...observe(),cogentia:{...observe().cogentia,revision:b}});
 g.adapter.preparationKind=name=>name==='cogentia'?'pnpm_prepared':'none';
 g.adapter.prepare=(name,source,kind)=>{assert.equal(name,'cogentia');g.calls.push('prepare');return {ok:true,source,kind}};
 const done=reconcileLivingMcp(g.adapter);
 assert.equal(done.ok,true);
 assert.ok(g.calls.indexOf('prepare')<g.calls.indexOf('restart'));
});
test('rebuild qualified derived resource after synchronization and before restart',()=>{
 const f=livingFixture();
 f.adapter.preparationKind=name=>name==='inseme'?'cop_core_build':'none';
 f.adapter.prepare=(name,source,kind)=>{
  assert.equal(name,'inseme');assert.equal(source,b);assert.equal(kind,'cop_core_build');
  assert.equal(f.adapter.observe().inseme.revision,b);
  f.calls.push('prepare');
  return {ok:true,source,kind};
 };
 const r=reconcileLivingMcp(f.adapter);
 assert.equal(r.ok,true);
 assert.deepEqual(f.calls,['sync:cogentia','sync:Inox','sync:inseme','sync:operium','prepare','preflight','restart']);
 assert.equal(r.preparation[0].source,b);
});
test('failed or stale derived resource proof cannot cause restart',()=>{
 for(const proof of [null,{ok:true,source:a,kind:'cop_core_build'}]){
  const f=livingFixture();
  f.adapter.preparationKind=name=>name==='inseme'?'cop_core_build':'none';
  f.adapter.prepare=()=>proof;
  const r=reconcileLivingMcp(f.adapter);
  assert.equal(r.ok,false);assert.equal(r.state,'dependency_preparation_required');
  assert.ok(!f.calls.includes('restart'));assert.ok(!f.calls.includes('preflight'));
 }
});

// The unprivileged static publication adapter uses the existing ONA script target.
test('JHN frontend target is enrolled only on its declared node',()=>{
 const target={id:'jhn-frontend',enabled:true,script:'operium/scripts/ops/reconcile-jhn-frontend.mjs',interval_ms:180000};
 const catalogueNode={hostname:'fracta2',resource_id:'resource://fracta2',mainline_convergence:{enabled:true,targets:[target]}};
 const job=resolveNodeJobs({catalogueNode,hostname:'fracta2',env:{}}).find(j=>j.job_id==='convergence:jhn-frontend');
 assert.equal(job.config.script,target.script);assert.equal(job.interval_ms,180000);
 assert.equal(resolveNodeJobs({catalogueNode,hostname:'other',env:{}}).some(j=>j.job_id===job.job_id),false);
});
test('JHN publication Python contract and interruption recovery', {skip:process.platform!=='linux'},()=>{
 const r=spawnSync('/usr/bin/python3',['-B',new URL('./ops/test-publish-jhn-frontend.py',import.meta.url).pathname],{encoding:'utf8'});
 assert.equal(r.status,0,r.stdout+r.stderr);
});

test("catalogue declares an acyclic, node-local convergence forwarding graph",()=>{
 const target=(id,forward_to=[])=>({id,enabled:true,script:"operium/scripts/ops/fixture.mjs",forward_to});
 const jobs=targets=>resolveNodeJobs({catalogueNode:{hostname:"fixture",mainline_convergence:{enabled:true,targets}},hostname:"fixture",env:{}});
 const out=jobs([target("preview",["build"]),target("build",["publish"]),target("publish"),target("independent")]);
 assert.deepEqual(out[0].config.forward_to,["convergence:build"]);
 assert.deepEqual(out[1].config.forward_to,["convergence:publish"]);
 assert.equal(out[2].config.settle_wakes,true);
 assert.equal(out[3].config.settle_wakes,undefined);
 assert.throws(()=>jobs([target("preview",["missing"])]),/invalid_convergence_forward_target/);
 assert.throws(()=>jobs([target("preview",["build"]),target("build",["preview"])]),/cyclic_convergence_forward_targets/);
});

test('unknown startup: one explicit baseline recovery establishes a new observed identity',()=>{
 const f=livingFixture({unknown:true,already:true});
 f.adapter.qualifyBaseline=revisions=>{f.calls.push('baseline');return {ok:true,revisions,kind:'current_baseline'}};
 assert.equal(reconcileLivingMcp(f.adapter).state,'startup_observation_required');
 assert.deepEqual(f.calls,[]);
 const result=reconcileLivingMcp(f.adapter,'mcp',{recoverUnknownStartup:true});
 assert.equal(result.ok,true);assert.equal(result.previous_startup,'unknown');assert.equal(result.active,b);
 assert.deepEqual(f.calls,['baseline','preflight','restart']);
 assert.equal(reconcileLivingMcp(f.adapter,'mcp',{recoverUnknownStartup:true}).state,'current');
 assert.deepEqual(f.calls,['baseline','preflight','restart']);
});
test('unknown startup refuses unsynchronized, unqualified, concurrent or unobserved recovery',()=>{
 const recovery={recoverUnknownStartup:true};
 for(const [options,qualify,state] of [
  [{unknown:true},()=>{throw Error('must not qualify')},'startup_recovery_source_not_ready'],
  [{unknown:true,already:true},()=>({ok:true,revisions:vector(a)}),'dependency_preparation_required'],
  [{unknown:true,already:true,advance:true},revisions=>({ok:true,revisions}),'source_advanced'],
  [{unknown:true,already:true,badReceipt:true},revisions=>({ok:true,revisions}),'observation_failed']
 ]){const f=livingFixture(options);f.adapter.qualifyBaseline=qualify;
  const r=reconcileLivingMcp(f.adapter,'mcp',recovery);assert.equal(r.state,state);assert.equal(r.ok,false);
  if(state!=='observation_failed')assert(!f.calls.includes('restart'));
 }
});
import {verifyPreparedNpmLock} from './ops/mainline-convergence.js';
test('npm baseline compares installed lock and actual package version with published manifest',()=>{
 const manifest={dependencies:{fixture:'1.0.0'}};
 const entry={version:'1.0.0',integrity:'fixture',resolved:'https://example.invalid/fixture.tgz'};
 const source={packages:{'':manifest,'node_modules/fixture':entry}};
 const installed={packages:{'node_modules/fixture':entry}};
 assert.equal(verifyPreparedNpmLock(manifest,source,installed,()=>entry.version),1);
 assert.throws(()=>verifyPreparedNpmLock(manifest,source,installed,()=>'2.0.0'),/not_qualified/);
 assert.throws(()=>verifyPreparedNpmLock({dependencies:{}},source,installed,()=>entry.version),/manifest_lock_mismatch/);
 assert.throws(()=>verifyPreparedNpmLock(manifest,source,{packages:{'node_modules/fixture':{...entry,integrity:'wrong'}}},()=>entry.version),/not_qualified/);
});

test('test-only COP Core manifest edit does not manufacture a dependency change',async()=>{
 const {copCoreTestOnlyManifestChange,livingPreparationKind}=await import('./ops/mainline-convergence.js');
 const manifest={name:'core',scripts:{build:'tsc',test:'node --test a.js'},dependencies:{x:'1'}};
 const a=JSON.stringify(manifest),b=JSON.stringify({...manifest,scripts:{...manifest.scripts,test:'node --test a.js b.js'}});
 assert.equal(copCoreTestOnlyManifestChange(a,b),true);
 assert.equal(copCoreTestOnlyManifestChange(a,JSON.stringify({...manifest,dependencies:{x:'2'}})),false);
 assert.equal(copCoreTestOnlyManifestChange(a,JSON.stringify({...manifest,scripts:{...manifest.scripts,build:'other'}})),false);
 const p=['packages/cop-core/package.json','packages/cop-core/src/index.js'];
 assert.equal(livingPreparationKind('inseme',p),'unsupported');
 assert.equal(livingPreparationKind('inseme',p,{copCoreTestOnly:true}),'cop_core_build');
 assert.equal(livingPreparationKind('inseme',[p[0]],{copCoreTestOnly:true}),'none');
});

test('Cogentia routing-test-only manifest delta does not require dependency preparation (#87)',async()=>{
 const {cogentiaRoutingTestOnlyManifestChange,livingPreparationKind}=await import('./ops/mainline-convergence.js');
 const key='test:continuation-routing-core';
 const baseline={name:'cogentia',scripts:{[key]:'node routing.js',test:'pnpm '+key,postinstall:'node prepare.js',build:'tsc'},dependencies:{x:'1'}};
 const changed={...baseline,scripts:{...baseline.scripts,[key]:'node routing.js && node diagnostic.js'}};
 const classify=x=>cogentiaRoutingTestOnlyManifestChange(JSON.stringify(baseline),JSON.stringify(x));
 assert.equal(classify(changed),true);
 for(const x of [{...changed,dependencies:{x:'2'}},{...changed,scripts:{...changed.scripts,postinstall:'other'}},
  {...changed,scripts:{...changed.scripts,build:'other'}},{...changed,scripts:{...changed.scripts,test:'other'}},
  {...changed,scripts:{...changed.scripts,'test:other':'other'}},{...changed,scripts:{...changed.scripts,[key]:null}},
  {...changed,scripts:{}},null])assert.equal(classify(x),false);
 assert.equal(cogentiaRoutingTestOnlyManifestChange('{}','{}'),false);
 assert.equal(cogentiaRoutingTestOnlyManifestChange('invalid',JSON.stringify(changed)),false);
 const opt={cogentiaRoutingTestOnly:true};
 assert.equal(livingPreparationKind('cogentia',['package.json','scripts/check-continuation-acp-capability.js']), 'unsupported');
 assert.equal(livingPreparationKind('cogentia',['package.json','scripts/check-continuation-acp-capability.js'],opt), 'none');
 assert.equal(livingPreparationKind('cogentia',['package.json','pnpm-lock.yaml'],opt), 'pnpm_prepared');
 assert.equal(livingPreparationKind('cogentia',['package.json','.npmrc'],opt), 'unsupported');
 assert.equal(livingPreparationKind('cogentia',['package.json','scripts/build-extra.js'],opt), 'unsupported');
 assert.equal(livingPreparationKind('operium',['package.json'],opt),'unsupported');
 assert.equal(livingPreparationKind('inseme',['package.json'],opt),'unsupported');
});

// M3 consumer lock evidence: part of the existing convergence suite.
import './test-pnpm-consumer-closure.js';

// Keep the native parser experiment in its own Node process; no flag
// or dependency is required by the production convergence worker.
test('M3 static source evidence and explicit unresolved boundaries',()=>{
 const result=spawnSync(process.execPath,['--experimental-vm-modules','--test','scripts/test-source-input-closure.js'],
  {cwd:new URL('..',import.meta.url),encoding:'utf8',timeout:30000});
 assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
});

for(const key of ['ona','consent'])test(`explicit ${key} baseline requalification uses current installed proof, never a historical delta or source sync`,()=>{
 const fixture=({dirty=false,unsynced=false,unknown=false,advance=false,badReceipt=false}={})=>{
  const f=livingFixture({already:true,dep:true,advance,badReceipt});
  const h=f.adapter.health,inspect=f.adapter.inspect,observe=f.adapter.observe;
  let restarted=false;
  f.adapter.inspect=()=>({...inspect(),WorkingDirectory:key==='ona'?'/srv/cogentia/repos/operium':'/srv/cogentia/repos/cogentia'});
  f.adapter.health=()=>({...h(),service:key==='ona'?'operium-node-agent':'cogentia-jhn-consent',node_id:'resource://fracta2',
    source_at_startup:unknown?null:sources(restarted?b:a)});
  f.adapter.observe=()=>{const v=observe();if(dirty)v.Inox.dirty=true;if(unsynced)v.inseme.revision=a;return v;};
  const restart=f.adapter.restart;
  f.adapter.restart=()=>{restarted=true;return restart();};
  f.adapter.qualifyBaseline=revisions=>{f.calls.push('baseline');return {ok:true,kind:'current_baseline',revisions};};
  return f;
 };
 const opt={requalifyInstalledBaseline:true};
 const f=fixture();
 assert.equal(reconcileLivingMcp(f.adapter,key).state,'dependency_preparation_required');
 assert.deepEqual(f.calls,[]);
 const r=reconcileLivingMcp(f.adapter,key,opt);
 assert.equal(r.ok,true);
 assert.equal(r.baseline_requalified,true);
 assert.deepEqual(r.previous_startup,sources(a));
 assert.deepEqual(f.calls,['baseline','preflight','restart']);
 assert.equal(reconcileLivingMcp(f.adapter,key,opt).state,'current');
 assert.deepEqual(f.calls,['baseline','preflight','restart']);
 for(const [args,state] of [[{dirty:true},'source_sync_blocked'],
  [{unsynced:true},'baseline_requalification_source_not_ready'],
  [{unknown:true},'baseline_requalification_not_admissible'],
  [{advance:true},'source_advanced']]){
  const g=fixture(args);
  assert.equal(reconcileLivingMcp(g.adapter,key,opt).state,state);
  assert.ok(!g.calls.includes('restart'),state);
  assert.ok(!g.calls.some(x=>x.startsWith('sync:')),state);
 }
 const g=fixture();
 g.adapter.qualifyBaseline=()=>({ok:true,kind:'current_baseline',revisions:vector(a)});
 assert.equal(reconcileLivingMcp(g.adapter,key,opt).state,'dependency_preparation_required');
 assert.deepEqual(g.calls,[]);
 const m=livingFixture();
 assert.equal(reconcileLivingMcp(m.adapter,'mcp',opt).state,'baseline_requalification_not_admissible');
});


test('historical Inox build delta requires positive experimental preparation, not a manifest exemption',async()=>{
 const {inoxHistoricalBuildOnlyManifestChange,livingPreparationKind}=await import('./ops/mainline-convergence.js');
 const m={type:'module',main:'builds/inox.js',scripts:{build:'tsc',test:'node test.js'},devDependencies:{typescript:'7.0.2'}};
 const after={...m,scripts:{...m.scripts,build:'tsc && node scripts/build-instrumentation.mjs','build:instrumented':'tsc --outDir builds/instrumented'}};
 const compare=x=>inoxHistoricalBuildOnlyManifestChange(JSON.stringify(m),JSON.stringify(x));
 assert.equal(compare(after),true);
 for(const x of [{...after,type:'commonjs'},{...after,devDependencies:{typescript:'8.0.0'}},
  {...after,scripts:{...after.scripts,prebuild:'other'}},{...after,scripts:{...after.scripts,test:'changed'}}])
  assert.equal(compare(x),false);
 const p=['package.json','scripts/build-instrumentation.mjs','lib/inox.ts'];
 assert.equal(livingPreparationKind('Inox',p),'unsupported');
 assert.equal(livingPreparationKind('Inox',p,{inoxHistoricalBuildOnly:true}),'inox_experimental_prepared');
 assert.equal(livingPreparationKind('Inox',[...p,'package-lock.json'],{inoxHistoricalBuildOnly:true}),'unsupported');
 const blocked=livingFixture();
 blocked.adapter.preparationKind=n=>n==='Inox'?'inox_experimental_prepared':'none';
 assert.equal(reconcileLivingMcp(blocked.adapter).state,'dependency_preparation_required');
 assert.deepEqual(blocked.calls,[]);
 for(const valid of [false,true]){
  const f=livingFixture(),observe=f.adapter.observe;
  f.adapter.observe=()=>({...observe(),Inox:{...observe().Inox,revision:b}});
  f.adapter.preparationKind=n=>n==='Inox'?'inox_experimental_prepared':'none';
  f.adapter.prepare=(name,source,kind)=>{assert.equal(name,'Inox');f.calls.push('prepare');
   return {ok:valid,source,kind};};
  const r=reconcileLivingMcp(f.adapter);
  assert.equal(r.ok,valid);
  assert.equal(f.calls.includes('restart'),valid);
  if(valid)assert.ok(f.calls.indexOf('prepare')<f.calls.indexOf('preflight'));
 }
});


test('a healthy current target needs one observation, not a second remote round trip',()=>{
 for(const [key,root,health] of [
  ['mcp','/srv/cogentia/repos/cogentia',{ok:true,mcp:'cogentia-mcp'}],
  ['daemon','/var/lib/cogentia',{ok:true,service:'cogentia-local'}],
  ['consent','/srv/cogentia/repos/cogentia',{ok:true,service:'cogentia-jhn-consent'}],
  ['ona','/srv/cogentia/repos/operium',{ok:true,service:'operium-node-agent',node_id:'resource://fracta2'}]
 ]){
  const f=livingFixture({already:true}),counts={observe:0,desired:0,health:0,inspect:0};
  const inspect=f.adapter.inspect,h=f.adapter.health;
  f.adapter.inspect=()=>({...inspect(),WorkingDirectory:root});
  f.adapter.health=()=>({...health,source_at_startup:h().source_at_startup});
  for(const name of Object.keys(counts)){
   const fn=f.adapter[name];f.adapter[name]=()=>{counts[name]++;return fn();};
  }
  assert.equal(reconcileLivingMcp(f.adapter,key).state,'current');
  assert.deepEqual(counts,{observe:1,desired:1,health:1,inspect:1});
  assert.deepEqual(f.calls,[]);
 }
 const f=livingFixture({already:true}),h=f.adapter.health;
 let healthReads=0;
 f.adapter.health=()=>({...h(),ok:++healthReads>1});
 assert.equal(reconcileLivingMcp(f.adapter).state,'current');
 assert.equal(healthReads,2);assert.deepEqual(f.calls,[]);
 const g=livingFixture({already:true});
 g.adapter.desired=()=>({...vector(b),Inox:a});
 g.adapter.sync=()=>{g.calls.push('sync');return {status:'BLOCKED'};};
 assert.equal(reconcileLivingMcp(g.adapter).state,'source_sync_blocked');
 assert.deepEqual(g.calls,['sync']);
});

test('native Inox test additions require the same positive experimental qualification',async()=>{
 const {inoxNativeTestAdditionsOnlyManifestChange:eligible}=await import('./ops/mainline-convergence.js');
 const m={scripts:{build:'tsc',test:'node test.js'},dependencies:{fixture:'1'}};
 const a={...m,scripts:{...m.scripts,'test:native-malloc-boundary':'node scripts/test-native-malloc-boundary.js','test:native-arena-checks':'node scripts/test-native-arena-checks.js'}};
 const check=x=>eligible(JSON.stringify(m),JSON.stringify(x));
 assert.equal(check(a),true);
 const logical={...a,scripts:{...a.scripts,'test:prolog':'node scripts/test-inox-prolog.js','test:free-symbol':'node scripts/test-free-symbol.js'}};
 assert.equal(check(logical),true);
 assert.equal(check({...logical,scripts:{...logical.scripts,'test:prolog':'node scripts/other.js'}}),false);
 assert.equal(check({...logical,scripts:{...logical.scripts,'test:other':'node scripts/test-other.js'}}),true);
 const current={...m,scripts:{...m.scripts,'test:fast-mode':'node scripts/test-fast-mode.js',
   'test:feature-introspection':'node scripts/test-feature-introspection.js',
   'test:native-experimental-features':'node scripts/test-native-experimental-features.js'}};
 assert.equal(check(current),true);
 for(const command of ['npm run build','node scripts/test-other.js && npm install','node scripts/../test-other.js','node scripts/test-other.js --flag'])
  assert.equal(check({...current,scripts:{...current.scripts,'test:other':command}}),false);
 assert.equal(eligible(JSON.stringify(current),JSON.stringify({...current,scripts:{...current.scripts,'test:fast-mode':'node scripts/test-replacement.js'}})),false);
 assert.equal(check(m),false);
 for(const x of [{...a,dependencies:{fixture:'2'}},{...a,scripts:{...a.scripts,preinstall:'other'}},
  {...a,scripts:{...a.scripts,test:'changed'}},{...a,scripts:{...a.scripts,'test:native-arena-checks':'other'}}])
  assert.equal(check(x),false);
});


import {singleSourceConvergence} from './ops/mainline-convergence.js';
test('single source observation separates publication, installation, startup and health without dispatch',()=>{
 const target={repo:'cogentia',branch:'main',root:'/fixture',healthy:h=>h?.ok===true&&h.service==='fixture'};
 const unit={WorkingDirectory:'/fixture',ActiveState:'active',MainPID:'123'};
 const local={revision:a,branch:'main',dirty:false};
 const health={ok:true,service:'fixture',source_at_startup:{cogentia:{branch:'main',revision:a}}};
 const input={desired:a,local,unit,health,target};
 const observe=patch=>singleSourceConvergence({...input,...patch});
 assert.equal(observe({}).state,'current');assert.equal(observe({}).ok,true);
 assert.equal(observe({desired:b}).state,'source_advanced');
 assert.equal(observe({desired:b,local:{...local,revision:b}}).state,'restart_required');
 assert.equal(observe({health:{ok:true,service:'fixture'}}).state,'startup_observation_required');
 assert.equal(observe({local:{...local,dirty:true}}).state,'source_sync_blocked');
 assert.equal(observe({unit:{...unit,MainPID:'0'}}).state,'observation_failed');
 assert.equal(observe({health:{ok:false}}).ok,false);
});

test('ONA convergence observes only allowlisted effective startup configuration',()=>{
 for(const [reported,expected] of [
  [{jobs_enabled:true,secret:'never copy'},{jobs_enabled:true}],
  [{jobs_enabled:false},{jobs_enabled:false}],
  [{jobs_enabled:'false'},null],[undefined,null]
 ]){
  const f=livingFixture({already:true}),h=f.adapter.health,inspect=f.adapter.inspect;
  f.adapter.inspect=()=>({...inspect(),WorkingDirectory:'/srv/cogentia/repos/operium'});
  f.adapter.health=()=>({ok:true,service:'operium-node-agent',node_id:'resource://fracta2',
    source_at_startup:h().source_at_startup,configuration_at_startup:reported});
  const r=reconcileLivingMcp(f.adapter,'ona');
  assert.equal(r.state,'current');
  assert.deepEqual(r.configuration_at_startup,expected);
  assert.deepEqual(f.calls,[]);
 }
});
test('ONA receipt observes configuration after restart, not before',()=>{
 const f=livingFixture(),h=f.adapter.health,inspect=f.adapter.inspect,restart=f.adapter.restart;
 let jobs=false;
 f.adapter.inspect=()=>({...inspect(),WorkingDirectory:'/srv/cogentia/repos/operium'});
 f.adapter.health=()=>({ok:true,service:'operium-node-agent',node_id:'resource://fracta2',
   source_at_startup:h().source_at_startup,configuration_at_startup:{jobs_enabled:jobs}});
 f.adapter.restart=()=>{jobs=true;return restart();};
 const r=reconcileLivingMcp(f.adapter,'ona');
 assert.equal(r.state,'verified');assert.deepEqual(r.configuration_at_startup,{jobs_enabled:true});
});

test('Consent uses the same positive qualification before restarting for an independent Inox test addition',()=>{
 for(const valid of [false,true]){
  const f=livingFixture(),observe=f.adapter.observe,h=f.adapter.health,inspect=f.adapter.inspect;
  f.adapter.observe=()=>({...observe(),Inox:{...observe().Inox,revision:b}});
  f.adapter.inspect=()=>({...inspect(),WorkingDirectory:'/srv/cogentia/repos/cogentia'});
  f.adapter.health=()=>({ok:true,service:'cogentia-jhn-consent',source_at_startup:h().source_at_startup});
  f.adapter.preparationKind=n=>n==='Inox'?'inox_experimental_prepared':'none';
  f.adapter.prepare=(name,source,kind)=>{assert.equal(name,'Inox');f.calls.push('prepare');return {ok:valid,source,kind};};
  const r=reconcileLivingMcp(f.adapter,'consent');
  assert.equal(r.ok,valid);
  assert.equal(f.calls.includes('restart'),valid);
  if(valid)assert.ok(f.calls.indexOf('prepare')<f.calls.indexOf('preflight'));
 }
});

test('Consent explicitly recovers incomplete historical startup with current baseline qualification',()=>{
 const f=livingFixture({already:true}),h=f.adapter.health;
 f.adapter.health=()=>{
  const current=h().source_at_startup;
  if(!f.calls.includes('restart'))current.Inox=null;
  return {ok:true,service:'cogentia-jhn-consent',source_at_startup:current};
 };
 f.adapter.qualifyBaseline=revisions=>{f.calls.push('baseline');return {ok:true,kind:'current_baseline',revisions};};
 assert.equal(reconcileLivingMcp(f.adapter,'consent').state,'startup_observation_required');
 assert.deepEqual(f.calls,[]);
 const r=reconcileLivingMcp(f.adapter,'consent',{recoverUnknownStartup:true});
 assert.equal(r.ok,true);assert.equal(r.previous_startup,'unknown');
 assert.equal(r.active,b);assert.deepEqual(f.calls,['baseline','preflight','restart']);
 assert.equal(reconcileLivingMcp(f.adapter,'consent',{recoverUnknownStartup:true}).state,'current');
 assert.deepEqual(f.calls,['baseline','preflight','restart']);
});

test('installed npm development-only delta requires positive preparation, never a runtime dependency exemption',async()=>{
 const {npmDevelopmentOnlyChange,livingPreparationKind}=await import('./ops/mainline-convergence.js');
 const m={name:'fixture',scripts:{build:'tsc'},devDependencies:{typescript:'1'}};
 const a={...m,devDependencies:{typescript:'2'}};
 const l=(manifest,version)=>({name:'fixture',lockfileVersion:3,packages:{
  '':{name:'fixture',devDependencies:manifest.devDependencies},
  'node_modules/typescript':{version,dev:true}
 }});
 const eligible=(next=a,lock=l(next,'2'))=>npmDevelopmentOnlyChange(...[m,next,l(m,'1'),lock].map(JSON.stringify));
 assert.equal(eligible(),true);
 const legacy=(manifest,version)=>({...l(manifest,version),lockfileVersion:2,
  dependencies:{typescript:{version,dev:true}}});
 const compareLegacy=(next)=>npmDevelopmentOnlyChange(...[m,a,legacy(m,'1'),next].map(JSON.stringify));
 assert.equal(compareLegacy(legacy(a,'2')),true);
 assert.equal(compareLegacy({...legacy(a,'2'),dependencies:{typescript:{version:'2',dev:true},runtime:{version:'1'}}}),false);
 assert.equal(eligible({...a,scripts:{build:'other'}}),false);
 assert.equal(eligible({...a,dependencies:{fixture:'1'}}),false);
 assert.equal(eligible(a,{...l(a,'2'),packages:{...l(a,'2').packages,'node_modules/runtime':{version:'1'}}}),false);
 assert.equal(eligible(a,l(m,'1')),false);
 const p=['package.json','package-lock.json'];
 assert.equal(livingPreparationKind('Inox',p),'unsupported');
 assert.equal(livingPreparationKind('Inox',p,{inoxDevelopmentOnly:true}),'inox_dev_prepared');
 assert.equal(livingPreparationKind('Inox',[...p,'other.js'],{inoxDevelopmentOnly:true}),'unsupported');
 const blocked=livingFixture();
 blocked.adapter.preparationKind=n=>n==='Inox'?'inox_dev_prepared':'none';
 assert.equal(reconcileLivingMcp(blocked.adapter).state,'dependency_preparation_required');
 assert.deepEqual(blocked.calls,[]);
 for(const valid of [false,true]){
  const f=livingFixture(),observe=f.adapter.observe;
  f.adapter.observe=()=>({...observe(),Inox:{...observe().Inox,revision:b}});
  f.adapter.preparationKind=n=>n==='Inox'?'inox_dev_prepared':'none';
  f.adapter.prepare=(name,source,kind)=>{assert.equal(name,'Inox');f.calls.push('prepare');
   return {ok:valid,source,kind};};
  const r=reconcileLivingMcp(f.adapter);
  assert.equal(r.ok,valid);assert.equal(f.calls.includes('restart'),valid);
 }
});


test('a newly named direct Operium test script leaves dependency preparation unchanged',async()=>{
 const {operiumNativeTestAdditionsOnlyManifestChange,livingPreparationKind}=await import('./ops/mainline-convergence.js');
 const m={type:'module',dependencies:{x:'1'},scripts:{start:'node server.js',test:'node --test'}};
 const a={...m,scripts:{...m.scripts,'test:capability-episode-memory':'node --test scripts/test-capability-episode-memory.js'}};
 const check=x=>operiumNativeTestAdditionsOnlyManifestChange(JSON.stringify(m),JSON.stringify(x));
 assert.equal(check(a),true);
 for(const x of [{...a,dependencies:{x:'2'}},{...a,scripts:{...a.scripts,start:'other'}},
  {...a,scripts:{...a.scripts,postinstall:'node script.js'}},
  {...a,scripts:{...a.scripts,'test:capability-episode-memory':'node --test scripts/test-other.js'}},
  {...a,scripts:{...a.scripts,'test:capability-episode-memory':'node --test scripts/test-capability-episode-memory.js && other'}}])
  assert.equal(check(x),false);
 const p=['package.json','lib/node-agent/capability-episode-memory.js','scripts/test-capability-episode-memory.js'];
 assert.equal(livingPreparationKind('operium',p),'unsupported');
 assert.equal(livingPreparationKind('operium',p,{operiumTestOnly:true}),'none');
 assert.equal(livingPreparationKind('operium',[...p,'package-lock.json'],{operiumTestOnly:true}),'unsupported');
 assert.equal(livingPreparationKind('cogentia',p,{operiumTestOnly:true}),'unsupported');
});

import {civicHealthPair,reconcileCivicAdapter} from './ops/mainline-convergence.js';
test('civic convergence reuses single-source lifecycle and restarts only a qualified advance',()=>{
 const source=revision=>({inseme:{branch:'main',revision,dirty:false}});
 const healthy=revision=>civicHealthPair({ok:true,identity_ready:true,service:'pertitellu-corte',source_at_startup:source(revision)},
  {ok:true,identity_ready:true,service:'lepp-national',source_at_startup:source(revision)});
 assert.equal(civicHealthPair({ok:true,identity_ready:true,service:'pertitellu-corte',source_at_startup:source(a)},
  {ok:true,identity_ready:true,service:'lepp-national',source_at_startup:source(b)}),null);
 for(const mode of ['current','dirty','advance','unknown','recover','dependency','raced','public-failed']){
  let local={revision:b,branch:'main',dirty:mode==='dirty'},pid='123',h=mode==='current'?healthy(b):['unknown','recover'].includes(mode)?{ok:true,source_at_startup:null}:healthy(a);let desired=b;const calls=[];
  const adapter={observe:()=>({...local}),desired:()=>desired,inspect:()=>({WorkingDirectory:'/srv/cogentia/repos/inseme/apps/platform/fracta',MainPID:pid,ActiveState:'active'}),health:()=>h,
   sync:()=>{throw Error('unexpected sync');},preflight:()=>{calls.push('preflight');if(mode==='dependency')throw Error('missing lock');if(mode==='raced')desired=a;},
   restart:()=>{calls.push('restart');pid='124';h=healthy(b);return {ok:true,new_pid:pid,request_id:'fixture'};},publicVerified:()=>mode!=='public-failed'};
  const r=reconcileCivicAdapter(adapter,{recoverUnknownStartup:mode==='recover'});
  assert.equal(r.state,({current:'current',dirty:'source_sync_blocked',advance:'verified',unknown:'startup_observation_required',recover:'verified',dependency:'dependency_preparation_required',raced:'source_advanced','public-failed':'observation_failed'})[mode],mode);
  assert.deepEqual(calls, ['advance','recover','public-failed'].includes(mode)?['preflight','restart']:['dependency','raced'].includes(mode)?['preflight']:[],mode);
 }
});

test('existing Cogentia test command changes select installed graph qualification, not an exemption',async()=>{
 const {cogentiaTestCommandsOnlyManifestChange,livingPreparationKind}=await import('./ops/mainline-convergence.js');
 const baseline={scripts:{test:"node old.js","test:host-dc":"node old-host.js","test:effect-grant":"node old-effect.js",postinstall:"node install.js",start:"node app.js"},dependencies:{foo:"1.0.0"}};
 const updated={...baseline,scripts:{...baseline.scripts,test:"node new.js","test:host-dc":"node new-host.js","test:effect-grant":"node new-effect.js"}};
 const classify=x=>cogentiaTestCommandsOnlyManifestChange(JSON.stringify(baseline),JSON.stringify(x));
 assert.equal(classify(updated),true);
 assert.equal(classify(baseline),false);
 assert.equal(classify({...updated,dependencies:{foo:"2.0.0"}}),false);
 assert.equal(classify({...updated,scripts:{...updated.scripts,postinstall:"node different.js"}}),false);
 assert.equal(classify({...updated,scripts:{...updated.scripts,start:"node other.js"}}),false);
 assert.equal(classify({...updated,scripts:{...updated.scripts,"test:new":"node new.js"}}),false);
 const opt={cogentiaTestCommandsOnly:true};
 assert.equal(livingPreparationKind("cogentia",["package.json"],opt),"pnpm_prepared");
 assert.equal(livingPreparationKind("cogentia",["package.json","pnpm-lock.yaml"],opt),"pnpm_prepared");
 assert.equal(livingPreparationKind("cogentia",["package.json","scripts/build-new.js"],opt),"unsupported");
});

// An old daemon may be healthy without a startup source receipt. Only explicit
// recovery qualifies that baseline; ordinary scheduled work never guesses it.
test('daemon startup recovery is explicit, qualified and separately observed',()=>{
 const f=livingFixture({already:true,unknown:true}),h=f.adapter.health,inspect=f.adapter.inspect;
 f.adapter.inspect=()=>({...inspect(),WorkingDirectory:'/var/lib/cogentia'});
 f.adapter.health=()=>({...h(),service:'cogentia-local'});
 f.adapter.qualifyBaseline=revisions=>{f.calls.push('baseline');return {ok:true,kind:'current_baseline',revisions};};
 assert.equal(reconcileLivingMcp(f.adapter,'daemon').state,'startup_observation_required');
 assert.deepEqual(f.calls,[]);
 const r=reconcileLivingMcp(f.adapter,'daemon',{recoverUnknownStartup:true});
 assert.equal(r.state,'verified');assert.equal(r.active,b);assert.equal(r.previous_startup,'unknown');
 assert.deepEqual(f.calls,['baseline','preflight','restart']);
 assert.equal(reconcileLivingMcp(f.adapter,'daemon').state,'current');
});

import {runScheduledHeartbeat as runDaemonHeartbeat} from './ops/reconcile-cogentia-daemon.mjs';
test('resident daemon job dispatches its own ordinary consumer, never the default MCP worker',async()=>{
 const result={ok:true,exitCode:0,detail:{service:'cogentia.service',state:'current'}};
 const execute=async(executable,args,options)=>{
  assert.equal(executable,process.execPath);
  assert.ok(args[0].endsWith('/mainline-convergence.js'));
  assert.deepEqual(args.slice(1),['--daemon']);
  assert.ok(options.timeout>0);
  return {stdout:JSON.stringify(result)};
 };
 assert.deepEqual(await runDaemonHeartbeat({execute}),result);
 assert.deepEqual(await runDaemonHeartbeat({execute:async()=>{throw Error('interrupted');}}),{ok:false,exitCode:1,error:'daemon_convergence_worker_interrupted'});
});

test('derived build identity binds file names and bytes, not timestamps or order',()=>{
 const d=mkdtempSync(join(tmpdir(),'cop-build-evidence-'));
 try{
  const a=join(d,'a.js'),b=join(d,'b.js');
  writeFileSync(a,'a');writeFileSync(b,'b');
  const first=fingerprintBuildFiles(d,[a,b]);
  assert.deepEqual(first,fingerprintBuildFiles(d,[b,a]));
  writeFileSync(a,'a');assert.deepEqual(first,fingerprintBuildFiles(d,[a,b]));
  writeFileSync(a,'c');assert.notEqual(first.sha256,fingerprintBuildFiles(d,[a,b]).sha256);
  assert.throws(()=>fingerprintBuildFiles(d,[a,a]),/outside_scope/);
 }finally{rmSync(d,{recursive:true,force:true});}
});

import {sourceOnlyWorkspaceMetadataChange} from './ops/mainline-convergence.js';
test('source-only metadata requires an unchanged empty unreferenced workspace lock projection',()=>{
 const dir='packages/fixture',a={name:'@fixture/labels',version:'0.1.0',description:'Before',type:'module',exports:'./index.js',scripts:{test:'node --test'},license:'MIT'};
 const b={...a,version:'0.2.0',description:'After'};
 const graph={lockfileVersion:'9.0',importers:{'.':{},[dir]:{}},packages:{},snapshots:{}};
 const lock=JSON.stringify(graph),eligible=(x=b,l=lock,r=l)=>sourceOnlyWorkspaceMetadataChange(JSON.stringify(a),JSON.stringify(x),l,r,dir);
 assert.equal(eligible(),true);
 for(const x of [{...b,name:'@fixture/other'},{...b,exports:'./other.js'},{...b,dependencies:{x:'1'}},{...b,scripts:{...a.scripts,build:'node build.js'}},a])assert.equal(eligible(x),false);
 for(const g of [{...graph,importers:{...graph.importers,[dir]:{dependencies:{x:{specifier:'1',version:'1.0.0'}}}}},{...graph,importers:{...graph.importers,'.':{dependencies:{alias:{specifier:'workspace:*',version:'link:packages/fixture'}}}}},{...graph,packages:{'@fixture/labels@0.1.0':{}}}])assert.equal(eligible(b,JSON.stringify(g)),false);
 assert.equal(eligible(b,lock,JSON.stringify({...graph,settings:{autoInstallPeers:true}})),false);
 assert.equal(eligible(b,'invalid'),false);
 const files=[dir+'/package.json',dir+'/index.js'];
 assert.equal(livingPreparationKind('inseme',files),'unsupported');
 assert.equal(livingPreparationKind('inseme',files,{sourceOnlyMetadataPaths:[files[0]]}),'none');
 assert.equal(livingPreparationKind('inseme',[...files,'pnpm-lock.yaml'],{sourceOnlyMetadataPaths:[files[0]]}),'unsupported');
});
