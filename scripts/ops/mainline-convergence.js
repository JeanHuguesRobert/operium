// Super Agile pilot: fixed owner-delegated MCP service, no new authority.
import {execFile,execFileSync} from 'node:child_process';
import {promisify,isDeepStrictEqual} from 'node:util';
import {fileURLToPath} from 'node:url';
import {pathToFileURL} from 'node:url';
import {lstatSync,existsSync,readFileSync,realpathSync,mkdirSync,symlinkSync,writeFileSync,renameSync,mkdtempSync,rmSync,readdirSync,copyFileSync,openSync,closeSync,fstatSync,statSync,constants} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {parseAllDocuments} from 'yaml';
import {projectGitResourceSurface,compareGitResourceSurfaces,observeGitResourceWorktree} from '../../lib/ops/source-input-closure.js';
import {projectPnpmConsumerLock} from '../../lib/ops/pnpm-consumer-closure.js';
const base='/srv/cogentia/releases/mcp-cogentia';
const repos='/srv/cogentia/repos';
const sha=/^[a-f0-9]{40}$/;
export function convergenceDecision(desired,active){
  if(!sha.test(desired)||!sha.test(active))throw Error('invalid_revision');
  return desired===active?'current':'deploy';
}
const workerEnv=()=>Object.fromEntries([...['PATH','HOME','USER','LOGNAME','LANG','LC_ALL','TMPDIR','XDG_CACHE_HOME','XDG_DATA_HOME'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]),['CI','true'],['GIT_TERMINAL_PROMPT','0']]);
const run=(file,args,opts={})=>execFileSync(file,args,{env:workerEnv(),encoding:'utf8',timeout:30000,maxBuffer:16*1024*1024,...opts}).trim();
function remoteHead(repo,branch){
  const ref='refs/heads/'+branch;
  const out=run('git',['-C',path.join(repos,repo),'ls-remote','--exit-code','origin',ref]);
  const [rev,actual]=out.split(/\s+/);if(!sha.test(rev)||actual!==ref)throw Error('invalid_remote_head');return rev;
}
// The app SHA already identifies a release in the installed owner broker.
// The app's versioned lock binds its exact sibling dependency combination.
// No in-place changes to an existing release or new privileged operation.
const lockFile='mcp-release-dependencies.json';
const runtimeDir='deploy/mcp-inseme-runtime';
const reposSpec=Object.freeze({Inox:'master',inseme:'main',operium:'main'});
const names=Object.keys(reposSpec);
const digest=b=>createHash('sha256').update(b).digest('hex');
export function parseMcpDependencyLock(raw){
  const p=typeof raw==='string'?JSON.parse(raw):raw;
  if(!p||p.schema!=='operium.mcp-release-dependencies/v1'||
     Object.keys(p).length!==3||!p.revisions||Object.keys(p.revisions).length!==names.length||
     names.some(n=>typeof p.revisions[n]!=='string'||!sha.test(p.revisions[n]))||
     !/^[a-f0-9]{64}$/.test(p.inseme_runtime_lock_sha256||''))
    throw Error('invalid_mcp_dependency_lock');
  return p;
}
export function dependencyDifferences(lock,observed){
  return names.filter(n=>lock.revisions[n]!==observed[n]);
}
function revision(dir){try{const r=readFileSync(path.join(dir,'REVISION'),'utf8').trim();return sha.test(r)?r:null;}catch{return null;}}
function observedDependencies(dir){return Object.fromEntries(names.map(n=>[n,revision(path.join(dir,n))]));}
function fetchPublished(repo,branch,revision){
  const root=path.join(repos,repo);
  run('git',['-C',root,'fetch','--no-tags','--no-write-fetch-head','origin','refs/heads/'+branch]);
  const head=remoteHead(repo,branch);
  run('git',['-C',root,'merge-base','--is-ancestor',revision,head]);
}
function archive(repo,branch,revision,dest,{localApp=false}={}){
  const root=path.join(repos,repo);
  if(!localApp)fetchPublished(repo,branch,revision);
  run('git',['-C',root,'cat-file','-e',revision+'^{commit}']);
  mkdirSync(dest);
  // Compressed Git archive; no interpolation and no intermediate archive on disk.
  const bytes=execFileSync('git',['-C',root,'archive','--format=tar.gz',revision],{env:workerEnv(),timeout:60000,maxBuffer:256*1024*1024});
  execFileSync('tar',['-xz','-C',dest],{env:workerEnv(),input:bytes,timeout:60000});
  writeFileSync(path.join(dest,'REVISION'),revision+'\n');
}
function sameFiles(a,b,files){return files.every(f=>existsSync(path.join(a,f))&&existsSync(path.join(b,f))&&readFileSync(path.join(a,f)).equals(readFileSync(path.join(b,f))));}
function readLock(app){return parseMcpDependencyLock(readFileSync(path.join(app,lockFile),'utf8'));}
function verifyRuntimeLock(app,lock){
  if(digest(readFileSync(path.join(app,runtimeDir,'package-lock.json')))!==lock.inseme_runtime_lock_sha256)
    throw Error('inseme_runtime_lock_mismatch');
  const p=JSON.parse(readFileSync(path.join(app,runtimeDir,'package.json'),'utf8'));
  const npm=JSON.parse(readFileSync(path.join(app,runtimeDir,'package-lock.json'),'utf8'));
  if(JSON.stringify(p.dependencies)!==JSON.stringify(npm.packages?.['']?.dependencies))
    throw Error('inseme_runtime_package_mismatch');
}
function installInsemeRuntime(app,dest,previous,lock){
  verifyRuntimeLock(app,lock);
  const old=path.join(previous,'.runtime-deps'),runtime=path.join(dest,'.runtime-deps');
  if(sameFiles(path.join(app,runtimeDir),old,['package.json','package-lock.json'])&&existsSync(path.join(old,'node_modules'))){
    symlinkSync(realpathSync(old),runtime);
  }else{
    mkdirSync(runtime);
    for(const f of ['package.json','package-lock.json'])copyFileSync(path.join(app,runtimeDir,f),path.join(runtime,f));
    run('npm',['ci','--omit=dev','--ignore-scripts'],{cwd:runtime,timeout:180000});
  }
  // Resolve workspaces inside the NEW exact source tree, never the older
  // Inseme package source through a borrowed node_modules directory.
  const scope=path.join(dest,'node_modules','@inseme');
  mkdirSync(scope,{recursive:true});
  for(const entry of readdirSync(path.join(dest,'packages'),{withFileTypes:true})){
    if(!entry.isDirectory())continue;
    const pkg=path.join(dest,'packages',entry.name,'package.json');
    if(!existsSync(pkg))continue;
    const name=JSON.parse(readFileSync(pkg,'utf8')).name;
    if(/^@inseme\/[a-z0-9-]+$/.test(name||''))symlinkSync('../../packages/'+entry.name,path.join(scope,name.slice(8)));
  }
  const modules=path.join(runtime,'node_modules');
  for(const entry of readdirSync(modules,{withFileTypes:true})){
    if(entry.name.startsWith('.')||entry.name==='@inseme')continue;
    symlinkSync('../.runtime-deps/node_modules/'+entry.name,path.join(dest,'node_modules',entry.name));
  }
  symlinkSync('../../.runtime-deps/node_modules',path.join(dest,'apps/platform/node_modules'));
}
function verifyRelease(dir,desired,lock){
  const app=path.join(dir,'cogentia');
  if(revision(app)!==desired)throw Error('release_revision_mismatch');
  if(JSON.stringify(readLock(app))!==JSON.stringify(lock))throw Error('release_lock_mismatch');
  const mismatches=dependencyDifferences(lock,observedDependencies(dir));
  if(mismatches.length)throw Error('release_dependency_mismatch:'+mismatches.join(','));
  verifyRuntimeLock(app,lock);
  if(digest(readFileSync(path.join(dir,'inseme','.runtime-deps','package-lock.json')))!==lock.inseme_runtime_lock_sha256)
    throw Error('release_inseme_runtime_lock_mismatch');
  const manifest=JSON.parse(readFileSync(path.join(dir,'convergence.json'),'utf8'));
  if(manifest.desired!==desired||manifest.schema!=='operium.mcp-release/v2'||
     JSON.stringify(manifest.revisions)!==JSON.stringify(lock.revisions)||
     manifest.inseme_runtime_lock_sha256!==lock.inseme_runtime_lock_sha256)
    throw Error('release_manifest_mismatch');
}
function activeApp(){
  const cwd=run('systemctl',['show','mcp-cogentia.service','-p','WorkingDirectory','--value']);
  const active=path.basename(path.dirname(cwd));
  if(!sha.test(active)||cwd!==path.join(base,active,'cogentia')||revision(cwd)!==active)throw Error('unexpected_runtime');
  return {cwd,active};
}
const lifecycleLock='/srv/cogentia/state/maintenance/mcp-release-lifecycle.lock';
// Hold an advisory flock on the inherited open-file description. Unlike a
// pid file it is released automatically on process exit. Never unlink it.
export function withReleaseLifecycleLock(fn,{file=lifecycleLock}={}){
 const fd=openSync(file,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600);
 try{
  const st=fstatSync(fd);
  if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1)throw Error('unexpected_release_lifecycle_lock');
  try{execFileSync('/usr/bin/flock',['-n','3'],{stdio:['ignore','ignore','pipe',fd],timeout:2000});}
  catch(e){if(e.status===1)throw Error('release_lifecycle_busy');throw e;}
  return fn();
 }finally{closeSync(fd);}
}
export function prepareMcpRelease(desired,options={}){
 return withReleaseLifecycleLock(()=>prepareMcpReleaseLocked(desired,options));
}
const eventsRuntimeDir='deploy/mcp-events-runtime';
function shareMcpEventsRuntime(staging,active){
 const next=path.join(staging,'cogentia',eventsRuntimeDir);
 const old=path.join(base,active,'cogentia',eventsRuntimeDir);
 if(!existsSync(path.join(next,'package-lock.json')))return;
 const reuse=sameFiles(old,next,['package.json','package-lock.json'])&&
   existsSync(path.join(old,'node_modules'));
 const source=reuse?active:path.basename(staging);
 if(!reuse)run('npm',['ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund',
   '--fetch-retries=1','--fetch-timeout=10000'],{cwd:next,timeout:45000});
 const resource=run('/usr/bin/python3',['-B',path.join(repos,'operium/scripts/ops/mcp-release-gc.py'),
   '--prepare-mcp-events-runtime',source,'--node-version',process.version],{timeout:60000});
 if(!/^\/srv\/cogentia\/releases\/shared-runtime\/mcp-events-npm\/[a-f0-9]{64}\/node_modules$/.test(resource))
   throw Error('unexpected_shared_events_runtime');
 // The temporary installation belongs exclusively to this fresh preparation.
 // The copied resource was checked byte-for-byte before this deletion.
 if(!reuse)rmSync(path.join(next,'node_modules'),{recursive:true,force:true});
 symlinkSync(resource,path.join(next,'node_modules'));
}
function prepareMcpReleaseLocked(desired,{localApp=false}={}){
  if(!sha.test(desired))throw Error('invalid_revision');
  const {cwd,active}=activeApp();
  // Local preparation is explicitly non-deploying. This allows staging
  // before publishing a new lock commit, without racing the old worker.
  if(!localApp){
    if(remoteHead('cogentia','main')!==desired)throw Error('mainline_advanced');
    fetchPublished('cogentia','main',desired);
  }
  const raw=run('git',['-C',path.join(repos,'cogentia'),'show',desired+':'+lockFile]);
  const lock=parseMcpDependencyLock(raw);
  const dest=path.join(base,desired),app=path.join(dest,'cogentia');
  if(!existsSync(dest)){
    const staging=mkdtempSync(path.join(base,'.convergence-'));
    try{
      archive('cogentia','main',desired,path.join(staging,'cogentia'),{localApp});
      const next=path.join(staging,'cogentia');
      verifyRuntimeLock(next,lock);
      for(const name of names){
        const previous=path.join(base,active,name),target=path.join(staging,name);
        // Even when the source SHA matches, an Inseme runtime-lock change
        // requires a new sibling tree; do not retarget a prior release.
        const sameRuntime=name!=='inseme'||sameFiles(path.join(next,runtimeDir),
          path.join(previous,'.runtime-deps'),['package.json','package-lock.json']);
        if(revision(previous)===lock.revisions[name]&&sameRuntime){
          symlinkSync(realpathSync(previous),target);
        }else{
          archive(name,reposSpec[name],lock.revisions[name],target);
          if(name==='inseme')installInsemeRuntime(next,target,previous,lock);
          if(name==='operium'){
            if(sameFiles(previous,target,['package-lock.json'])&&existsSync(path.join(previous,'node_modules')))
              symlinkSync(realpathSync(path.join(previous,'node_modules')),path.join(target,'node_modules'));
            else run('npm',['ci','--omit=dev'],{cwd:target,timeout:180000});
          }
        }
      }
      if(sameFiles(cwd,next,['package.json','pnpm-lock.yaml','pnpm-workspace.yaml']))
        symlinkSync(realpathSync(path.join(cwd,'node_modules')),path.join(next,'node_modules'));
      else run('pnpm',['--filter','cogentia','install','--frozen-lockfile'],{cwd:next,timeout:180000});
      shareMcpEventsRuntime(staging,active);
      run(process.execPath,['scripts/ops/check-mcp-release.js'],{cwd:next,timeout:120000});
      writeFileSync(path.join(staging,'convergence.json'),JSON.stringify({
        schema:'operium.mcp-release/v2',desired,revisions:lock.revisions,
        inseme_runtime_lock_sha256:lock.inseme_runtime_lock_sha256})+'\n');
      verifyRelease(staging,desired,lock);
      renameSync(staging,dest);
    }catch(error){rmSync(staging,{recursive:true,force:true});throw error;}
  }
  verifyRelease(dest,desired,lock);
  return {ok:true,desired,active,app,revisions:lock.revisions,state:'prepared'};
}
// Fixed root selected by the owner in systemd. The SHA is observed, never
// passed to a restart request or used to select a source directory.
const canonicalMcp=path.join(repos,'cogentia');
const livingTargets=Object.freeze({
 mcp:{service:'mcp-cogentia.service',repo:'cogentia',root:canonicalMcp,port:8791,healthy:h=>h?.ok===true&&h?.mcp==='cogentia-mcp'},
 daemon:{service:'cogentia.service',repo:'cogentia',root:canonicalMcp,unitRoot:'/var/lib/cogentia',port:8790,healthPath:'/api/status',healthy:h=>h?.ok===true&&h?.service==='cogentia-local'},
 consent:{service:'cogentia-jhn-consent.service',repo:'cogentia',root:canonicalMcp,port:8796,healthy:h=>h?.ok===true&&h?.service==='cogentia-jhn-consent'},
 ona:{service:'operium-node-agent.service',repo:'operium',root:path.join(repos,'operium'),port:8794,healthy:h=>h?.ok===true&&h?.service==='operium-node-agent'&&h?.node_id==='resource://fracta2'}
});
// Read-only single-repository Living Code observation. Authority and restart
// dispatch are separate; an unknown startup is never a successful convergence.
export function singleSourceConvergence({desired,local,unit,health,target,observed_at=new Date().toISOString()}){
 const observed=health?.source_at_startup?.[target.repo];
 const active=observed?.branch===target.branch&&sha.test(observed?.revision||'')?observed.revision:null;
 const installed=sha.test(local?.revision||'')?local.revision:null;
 const detail={runtime_mode:'living_code',desired:sha.test(desired||'')?desired:null,installed_revision:installed,active,observed_at};
 const finish=state=>({...detail,state,ok:state==='current'});
 if(!detail.desired||!installed||local.branch!==target.branch||local.dirty!==false)return finish('source_sync_blocked');
 if(!livingUnitValid(unit,target)||!target.healthy(health))return finish('observation_failed');
 if(installed!==desired)return finish('source_advanced');
 if(!active)return finish('startup_observation_required');
 return finish(active===desired?'current':'restart_required');
}
const corpusTarget=Object.freeze({service:'corpus-file-browser.service',repo:'cogentia',branch:'main',root:canonicalMcp,port:8799,healthy:h=>h?.ok===true&&h?.service==='corpus-file-browser'});
export function observeCorpusConvergence(){
 const target=corpusTarget;
 const git=args=>run('git',['-C',target.root,...args]);
 const snapshot=()=>({revision:git(['rev-parse','HEAD']),branch:git(['branch','--show-current']),dirty:git(['status','--porcelain=v1','--untracked-files=all'])!==''});
 const desired=remoteHead(target.repo,target.branch),local=snapshot(),unit=inspectLivingUnit(target),health=livingHealth(target);
 const after=inspectLivingUnit(target),latest=snapshot();
 if(unit.MainPID!==after.MainPID||!isDeepStrictEqual(local,latest)||!livingUnitValid(after,target))
  return {runtime_mode:'living_code',state:'observation_failed',ok:false,observed_at:new Date().toISOString()};
 return singleSourceConvergence({desired,local,unit,health,target});
}
const civicTarget=Object.freeze({service:'pertitellu-fracta-preview.service',repo:'inseme',branch:'main',
 root:path.join(repos,'inseme/apps/platform/fracta'),port:8893,healthy:h=>h?.ok===true});
// Same single-source observation and protected restart lifecycle as other
// Living Code consumers. The two exact hosts must agree on startup identity.
export function civicHealthPair(corte,national){
 if(corte?.ok!==true||national?.ok!==true||corte.service!=='pertitellu-corte'||national.service!=='lepp-national'||
    corte.identity_ready!==true||national.identity_ready!==true||
    !isDeepStrictEqual(corte.source_at_startup,national.source_at_startup))return null;
 const source=corte.source_at_startup?.inseme;
 return {ok:true,source_at_startup:source?.dirty===false&&source.branch==='main'&&sha.test(source.revision||'')?corte.source_at_startup:null};
}
export function reconcileCivicAdapter(a,{recoverUnknownStartup=false}={}){
 const target=civicTarget;
 let local=a.observe(),desired=a.desired(),unit=a.inspect(),health=a.health();
 const observe=()=>singleSourceConvergence({desired,local,unit,health,target});
 let result=observe();
 if(result.state==='source_advanced'){
  const sync=a.sync(desired);
  if(!['CURRENT','FAST_FORWARDED'].includes(sync.status))return {...result,state:'source_sync_blocked',sync_status:sync.status,ok:false};
  local=a.observe();desired=a.desired();unit=a.inspect();health=a.health();result=observe();
 }
 const recovering=result.state==='startup_observation_required'&&recoverUnknownStartup;
 if(result.state!=='restart_required'&&!recovering)return result;
 const before={local,desired,unit,health};
 try{a.preflight(desired);}catch(e){return {...result,state:'dependency_preparation_required',ok:false,error:String(e.message).split('\n')[0].slice(0,200)};}
 local=a.observe();desired=a.desired();unit=a.inspect();health=a.health();
 if(!isDeepStrictEqual(before,{local,desired,unit,health}))return {...observe(),state:'source_advanced',ok:false};
 const receipt=a.restart();
 local=a.observe();desired=a.desired();unit=a.inspect();health=a.health();result=observe();
 const verified=receipt.ok===true&&String(receipt.new_pid)===unit.MainPID&&unit.MainPID!==before.unit.MainPID&&result.ok&&a.publicVerified();
 return {...result,ok:verified,state:verified?'verified':receipt.ok===true?'observation_failed':receipt.state||'observation_failed',
  receipt:receipt.request_id??null,error:receipt.error??null,...(recovering?{previous_startup:'unknown'}:{})};
}
export async function reconcileCivic({recoverUnknownStartup=false}={}){
 const root=path.join(repos,'inseme'),target=civicTarget;
 const {syncExistingRepo}=await import(pathToFileURL(path.join(canonicalMcp,'scripts/ops/git-sync-clean-repos.js')).href);
 const {observeCivicSource}=await import(pathToFileURL(path.join(root,'apps/platform/fracta/civic-source-observation.mjs')).href);
 const observe=()=>observeCivicSource(root);
 const desired=()=>remoteHead('inseme','main');
 const hosts=['pertitellu.baronsmariani.org','lepp.baronsmariani.org'];
 const json=(url,host)=>{try{return JSON.parse(run('curl',['-fsS','--max-time','8',...(host?['-H','Host: '+host]:[]),url]));}catch{return null;}};
 const health=()=>civicHealthPair(...hosts.map(h=>json('http://127.0.0.1:8893/health',h)));
 const adapter={observe,desired,inspect:()=>inspectLivingUnit(target),health,
  sync:expected=>syncExistingRepo(root,{apply:true,beforeMerge:({remote})=>remote===expected}),
  preflight:expected=>{
   prepareInstalledPnpm(expected,()=>({inseme:observe()}),()=>({inseme:desired()}),'inseme');
   run(process.execPath,['--test','apps/platform/scripts/civic-instance-api.test.mjs','apps/platform/scripts/civic-wiki-api.test.mjs'],{cwd:root,timeout:60000});
  },
  restart:()=>{const request_id='living-civic-'+randomUUID();try{return JSON.parse(run(process.execPath,['scripts/super/service-restart-client.mjs',target.service,request_id],{cwd:canonicalMcp,timeout:150000}));}
   catch(e){try{return JSON.parse(String(e.stdout||''));}catch{throw Error('restart_outcome_unknown: '+request_id);}}},
  publicVerified:()=>{
   const pair=civicHealthPair(...hosts.map(h=>json('https://'+h+'/health')));
   const ids=hosts.map(h=>json('https://'+h+'/api/instance')?.instanceId);
   return pair?.source_at_startup?.inseme?.revision===observe().revision&&ids[0]==='00000000-0000-0000-0000-000000000010'&&ids[1]==='56cc64dd-56a9-452d-8bac-d0fdd8b179e7';
  }};
 return withReleaseLifecycleLock(()=>reconcileCivicAdapter(adapter,{recoverUnknownStartup}));
}
const livingBranches={cogentia:'main',...reposSpec};
export function livingSourcePlan(local,desired,startup=null){
 const keys=Object.keys(livingBranches);
 const valid=(source,k)=>source?.[k]?.branch===livingBranches[k]&&sha.test(source[k].revision||'')&&
  typeof source[k].dirty==='boolean'&&
  (source[k].execution_dirty===false||(source[k].execution_dirty===undefined&&source[k].dirty===false));
 const blocked=keys.filter(k=>!valid(local,k)||!sha.test(desired?.[k]||'')||
  (local[k].dirty===true&&local[k].revision!==desired[k]));
 const sync=keys.filter(k=>local?.[k]?.revision!==desired?.[k]);
 const changed=keys.filter(k=>startup?.[k]?.revision!==desired?.[k]);
 const startupKnown=keys.every(k=>valid(startup,k));
 return {blocked,sync,changed,startupKnown};
}
export function livingMcpDecision({local,desired,startup,healthy}){
 const plan=livingSourcePlan(local,desired,startup);
 if(plan.blocked.length)return {...plan,state:'source_sync_blocked'};
 if(plan.sync.length)return {...plan,state:'source_advanced'};
 if(!plan.startupKnown)return {...plan,state:'startup_observation_required'};
 if(!plan.changed.length&&healthy)return {...plan,state:'current'};
 return {...plan,state:'restart_required'};
}
// Dependency/build changes need the existing package-manager qualification;
// source-only updates use the existing application-owned preflight. Unknown
// input changes are never silently classified as documentation-only.
export function livingPreparationRequired(paths){
 return paths.some(p=>/(^|\/)(package\.json|[^/]*lock\.(json|yaml|yml)|deno\.lock|pnpm-workspace\.yaml|\.npmrc|\.pnpmfile\.cjs|tsconfig[^/]*\.json)$/.test(p)||
  /(^|\/)(deploy\/mcp-(events|inseme)-runtime|packages\/cop-core|scripts\/build[^/]*)(\/|$)/.test(p));
}
// A source-only COP Core build is a derived resource, not a release.
// Changes to manifests, compiler configuration or any other build input
// still require their own package-manager qualification.
function testScriptOnlyManifestChange(before,after,script){
 try{
  const a=JSON.parse(before),b=JSON.parse(after);
  if(![a,b].every(v=>v&&typeof v==='object'&&!Array.isArray(v)&&
   v.scripts&&typeof v.scripts==='object'&&!Array.isArray(v.scripts)&&
   Object.hasOwn(v.scripts,script)&&typeof v.scripts[script]==='string'))return false;
  delete a.scripts[script];delete b.scripts[script];
  return isDeepStrictEqual(a,b);
 }catch{return false;}
}
export function copCoreTestOnlyManifestChange(before,after){
 return testScriptOnlyManifestChange(before,after,'test');
}
// Cogentia #308 / Operium #87: this specific CI-only command is invoked by
// the test suite, not by runtime installation, preparation or startup.
// Do not exempt arbitrary test:* names or any lifecycle/build entry.
export function cogentiaRoutingTestOnlyManifestChange(before,after){
 return testScriptOnlyManifestChange(before,after,'test:continuation-routing-core');
}
// Existing test commands can evolve without changing package dependencies.
// Unlike the narrow routing-test exemption, this selects positive verification
// of the installed pnpm graph and the normal application preflight.
export function cogentiaTestCommandsOnlyManifestChange(before,after){
 try{
  const a=JSON.parse(before),b=JSON.parse(after);
  if(![a,b].every(v=>v&&v.scripts&&typeof v.scripts==='object'&&!Array.isArray(v.scripts)))return false;
  const keys=Object.keys(a.scripts);
  if(!isDeepStrictEqual(keys.sort(),Object.keys(b.scripts).sort()))return false;
  let changed=false;
  for(const key of keys){
   if(a.scripts[key]===b.scripts[key])continue;
   if(!/^(?:test|test:[a-z0-9-]+(?::[a-z0-9-]+)*)$/.test(key)||
      ![a.scripts[key],b.scripts[key]].every(v=>typeof v==='string'&&v.trim()))return false;
   delete a.scripts[key];delete b.scripts[key];changed=true;
  }
  return changed&&isDeepStrictEqual(a,b);
 }catch{return false;}
}
// Historical compiler scripts are not the experimental JS runtime used by
// MCP/ONA. Preserve all other package semantics, including lifecycle scripts.
// This is only an eligibility test for a positive installed-resource proof.
export function inoxHistoricalBuildOnlyManifestChange(before,after){
 try{
  const a=JSON.parse(before),b=JSON.parse(after);
  if(![a,b].every(v=>v&&v.scripts&&typeof v.scripts==='object'&&
    !Array.isArray(v.scripts)&&typeof v.scripts.build==='string'&&
    (!Object.hasOwn(v.scripts,'build:instrumented')||typeof v.scripts['build:instrumented']==='string')))return false;
  for(const v of [a,b]){delete v.scripts.build;delete v.scripts['build:instrumented'];}
  return isDeepStrictEqual(a,b);
 }catch{return false;}
}
// A newly declared direct test entrypoint is not a dependency change.
// This is eligibility for positive resource qualification, not permission
// to run arbitrary commands or an exemption for all test:* script changes.
function directTestAdditionsOnlyManifestChange(before,after,validCommand){
 try{
  const a=JSON.parse(before),b=JSON.parse(after);
  if(![a,b].every(v=>v&&v.scripts&&typeof v.scripts==='object'&&!Array.isArray(v.scripts)))return false;
  let added=0;
  for(const [key,command] of Object.entries(b.scripts)){
   if(Object.hasOwn(a.scripts,key))continue;
   if(!/^test:[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key)||
      typeof command!=='string'||!validCommand(key,command))return false;
   delete b.scripts[key];added++;
  }
  return added>0&&isDeepStrictEqual(a,b);
 }catch{return false;}
}
export function inoxNativeTestAdditionsOnlyManifestChange(before,after){
 return directTestAdditionsOnlyManifestChange(before,after,(_key,command)=>
  /^node scripts\/test-[a-z0-9]+(?:-[a-z0-9]+)*\.js$/.test(command));
}
// A new direct, named Operium node:test entrypoint does not alter the
// installed dependency graph. Existing scripts and every other field
// still match exactly; package locks remain independent inputs.
export function operiumNativeTestAdditionsOnlyManifestChange(before,after){
 return directTestAdditionsOnlyManifestChange(before,after,(key,command)=>
   command==='node --test scripts/test-'+key.slice(5)+'.js');
}
// A development-only npm delta is eligible for positive qualification of
// the already installed graph. Preserve manifest and non-dev lock semantics.
export function npmDevelopmentOnlyChange(beforeManifest,afterManifest,beforeLock,afterLock){
 try{
  const a=JSON.parse(beforeManifest),b=JSON.parse(afterManifest);
  const x=JSON.parse(beforeLock),y=JSON.parse(afterLock);
  if(![a,b].every(v=>v&&v.devDependencies&&typeof v.devDependencies==='object'&&!Array.isArray(v.devDependencies))||
    isDeepStrictEqual(a.devDependencies,b.devDependencies))return false;
  for(const [m,l] of [[a,x],[b,y]]){
   if(!l?.packages?.['']||!isDeepStrictEqual(m.devDependencies,l.packages[''].devDependencies))return false;
   delete m.devDependencies;
   delete l.packages[''].devDependencies;
   for(const [key,value] of Object.entries(l.packages)){
    if(key&&value?.dev===true)delete l.packages[key];
   }
   // npm lockfile v2 also carries a legacy dependency tree. Preserve
   // every non-development entry and its remaining nested dependencies.
   const prune=tree=>{
    for(const [key,value] of Object.entries(tree)){
     if(value?.dev===true)delete tree[key];
     else if(value?.dependencies)prune(value.dependencies);
    }
   };
   if(l.lockfileVersion===2&&l.dependencies)prune(l.dependencies);
  }
  return isDeepStrictEqual(a,b)&&isDeepStrictEqual(x,y);
 }catch{return false;}
}
// Adding a named app build entrypoint is not a change to the installed
// package graph. Retain all existing scripts, lifecycle and manifest fields.
// Only use this comparison for a build belonging to an independent consumer.
export function appBuildScriptAdditionsOnlyManifestChange(before,after){
 try{
  const a=JSON.parse(before),b=JSON.parse(after);
  if(![a,b].every(v=>v&&v.scripts&&typeof v.scripts==='object'&&!Array.isArray(v.scripts)))return false;
  let added=0;
  for(const [key,command] of Object.entries(b.scripts)){
   if(Object.hasOwn(a.scripts,key))continue;
   if(!/^build:[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key)||typeof command!=='string'||!command.trim())return false;
   delete b.scripts[key];added++;
  }
  return added>0&&isDeepStrictEqual(a,b);
 }catch{return false;}
}
// A source-only workspace package with an empty lock importer and no inbound
// package resolution can change release metadata without dependency preparation.
// This does not exempt its source from startup tests or convergence.
export function sourceOnlyWorkspaceMetadataChange(before,after,lockBefore,lockAfter,dir){
 try{
  if(!/^packages\/[a-zA-Z0-9_-]+$/.test(dir)||lockBefore!==lockAfter)return false;
  const a=JSON.parse(before),b=JSON.parse(after);
  const allowed=['name','version','description','type','exports','scripts','license'];
  if(![a,b].every(v=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>allowed.includes(k))&&
    typeof v.name==='string'&&v.name&&/^\d+\.\d+\.\d+$/.test(v.version)&&v.type==='module'&&
    /^\.\/[a-zA-Z0-9_-]+\.m?js$/.test(v.exports)&&(!v.scripts||isDeepStrictEqual(v.scripts,{test:'node --test'}))))return false;
  const name=a.name;
  if(a.name!==b.name||isDeepStrictEqual(a,b))return false;
  for(const v of [a,b]){delete v.version;delete v.description;}
  if(!isDeepStrictEqual(a,b))return false;
  const proof=projectPnpmConsumerLock(lockBefore,[dir],{includeDev:true});
  if(!isDeepStrictEqual(proof.resolved.importers[dir],{})||Object.keys(proof.resolved.packages).length||Object.keys(proof.resolved.snapshots).length)return false;
  const graph=parseAllDocuments(lockBefore).at(-1).toJS();
  const { [dir]:ownImporter,...otherImporters}=graph.importers;
  // Refuse a named reference anywhere in the lock, or any workspace link
  // to this package (including a link through an alias).
  if(JSON.stringify({...graph,importers:otherImporters}).includes(name))return false;
  for(const [importer,entry] of Object.entries(otherImporters)){
   for(const field of ['dependencies','devDependencies','optionalDependencies']){
    for(const dep of Object.values(entry[field]||{})){
     const version=dep?.version;
     if(typeof version!=='string')return false;
     if(/^(?:link:|file:)/.test(version)&&path.posix.normalize(path.posix.join(importer,version.slice(5)))===dir)return false;
    }
   }
  }
  return true;
 }catch{return false;}
}
const oleoleBuildManifest='apps/oleole/package.json';
const oleoleBuildScript='apps/oleole/scripts/build-fracta-preview.js';
const inoxExperimentalRoots=Object.freeze(['experiments/javascript-inox','tools/inox-image','package-lock.json']);
export function livingPreparationKind(name,paths,{copCoreTestOnly=false,cogentiaRoutingTestOnly=false,cogentiaTestCommandsOnly=false,inoxHistoricalBuildOnly=false,inoxDevelopmentOnly=false,oleoleBuildOnly=false,operiumTestOnly=false,sourceOnlyMetadataPaths=[]}={}){
 // The public standalone console has its own npm graph and static
 // build. Neither MCP, Consent nor ONA loads these two manifests.
 // Its dependency preparation belongs to the console, not this worker.
 const independentConsole=name==='operium'?
  new Set(['apps/console/package.json','apps/console/package-lock.json']):new Set();
 // Olé Olé's static Vite build is a separate consumer. A proven
 // script-only manifest delta and its existing build entrypoint do not
 // change the MCP/Consent/ONA dependency preparation contract. Shared
 // workspace locks, dependency fields and other inputs remain checked.
 const independentAppBuild=name==='inseme'&&oleoleBuildOnly?
  new Set([oleoleBuildManifest,oleoleBuildScript]):new Set();
 // Top-level COP Core specification documents are not compiler inputs.
 // Keep checking all source, configuration, lock and nested resource paths.
 const copCoreDocument=p=>name==='inseme'&&/^packages\/cop-core\/[^/]+\.md$/.test(p);
 const required=paths.filter(p=>!sourceOnlyMetadataPaths.includes(p)&&!independentConsole.has(p)&&!independentAppBuild.has(p)&&!copCoreDocument(p)&&livingPreparationRequired([p])&&
   !(name==='inseme'&&copCoreTestOnly&&p==='packages/cop-core/package.json')&&
   !(name==='cogentia'&&cogentiaRoutingTestOnly&&p==='package.json')&&
   !(name==='operium'&&operiumTestOnly&&p==='package.json'));
 if(!required.length)return 'none';
 // Only the identified native build/test-only manifest deltas
 // are eligible. The experimental resource trees and lock must be equal;
 // the adapter checks those before setting inoxHistoricalBuildOnly.
 if(name==='Inox'&&inoxHistoricalBuildOnly&&required.every(p=>
   p==='package.json'||p==='scripts/build-instrumentation.mjs'))return 'inox_experimental_prepared';
 // A root lock-only update may be qualified against an already prepared
 // canonical installation. This is not permission to install packages.
 if(name==='Inox'&&inoxDevelopmentOnly&&paths.length===2&&
   paths.includes('package.json')&&paths.includes('package-lock.json'))return 'inox_dev_prepared';
 if(name==='cogentia'&&required.every(p=>p==='pnpm-lock.yaml'||(p==='package.json'&&cogentiaTestCommandsOnly)))return 'pnpm_prepared';
 return name==='inseme'&&required.every(p=>
  /^packages\/cop-core\/(?:src|bin|test)\//.test(p)&&
  !/(^|\/)(package\.json|[^/]*lock\.(json|yaml|yml)|deno\.lock|pnpm-workspace\.yaml|\.npmrc|\.pnpmfile\.cjs|tsconfig[^/]*\.json)$/.test(p))
  ?'cop_core_build':'unsupported';
}
export function verifyPreparedPnpmLock(canonical,installed,version){
 const parse=text=>parseAllDocuments(text).map(d=>{
  if(d.errors.length)throw Error('pnpm_lock_invalid');
  return d.toJS();
 });
 const source=parse(canonical),actual=parse(installed);
 // pnpm 12 separates its package-manager graph from the workspace
 // graph. The installed virtual-store lock contains only the latter.
 const manager=source[0]?.importers?.['.']?.packageManagerDependencies?.pnpm;
 const graph=source[1];
 if(source.length!==2||actual.length!==1||!manager||
    manager.version!==version||manager.specifier!==version||
    !graph?.importers?.['.']||!graph.packages||!graph.snapshots||
    !isDeepStrictEqual(graph,actual[0]))throw Error('pnpm_installed_lock_not_qualified');
 return Object.keys(graph.packages).length;
}
function prepareInstalledPnpm(expected,observe,desired,name='cogentia'){
 const root=path.join(repos,name);
 const check=()=>{
  const s=observe()[name];
  if(s?.revision!==expected||s.branch!==livingBranches[name]||s.execution_dirty!==false||desired()[name]!==expected)
   throw Error('pnpm_source_advanced');
 };
 check();
 const version=run('pnpm',['--version'],{cwd:root});
 const manifest=JSON.parse(readFileSync(path.join(root,'package.json'),'utf8'));
 if(manifest.packageManager!=='pnpm@'+version)throw Error('pnpm_manager_not_qualified');
 const source=path.join(root,'pnpm-lock.yaml'),installed=path.join(root,'node_modules/.pnpm/lock.yaml');
 const observeLocks=()=>[source,installed].map(p=>{
  if(realpathSync(p)!==p||!lstatSync(p).isFile())throw Error('pnpm_unexpected_lock_path');
  return readFileSync(p,'utf8');
 });
 const before=observeLocks();
 const packages=verifyPreparedPnpmLock(...before,version);
 const output=run('pnpm',['install','--frozen-lockfile','--offline','--ignore-scripts','--dry-run'],{cwd:root,timeout:60000});
 if(!output.includes('a real install would make no changes')||!output.includes('Lockfile passes supply-chain policies'))
  throw Error('pnpm_installation_not_qualified');
 if(!isDeepStrictEqual(before,observeLocks()))throw Error('pnpm_lock_advanced');
 check();
 return {kind:'pnpm_prepared',source:expected,package_manager:version,packages,ok:true};
}
// When prior startup identity is missing, qualify the current dependency
// baseline from installed evidence rather than inventing a historical diff.
// This read-only npm check is deliberately limited to the runtime roots.
export function verifyPreparedNpmLock(manifest,source,installed,versionAt){
 const l=source?.packages,a=installed?.packages;
 if(!l?.['']||!a||!Object.keys(a).length||typeof versionAt!=='function')throw Error('npm_lock_not_qualified');
 for(const field of ['dependencies','devDependencies','optionalDependencies','peerDependencies'])
  if(!isDeepStrictEqual(manifest[field]||{},l[''][field]||{}))throw Error('npm_manifest_lock_mismatch');
 for(const [name,entry] of Object.entries(a)){
  const expected=l[name];
  if(!/^node_modules\/(?:@[^/]+\/)?[^/]+(?:\/node_modules\/(?:@[^/]+\/)?[^/]+)*$/.test(name)||
     !expected||typeof entry.version!=='string'||entry.link||expected.link||
     ['version','integrity','resolved'].some(k=>entry[k]!==expected[k])||versionAt(name)!==entry.version)
   throw Error('npm_installed_lock_not_qualified');
 }
 return Object.keys(a).length;
}
function qualifyInstalledNpm(root,{includeDev=false}={}){
 const paths=['package.json','package-lock.json','node_modules/.package-lock.json'].map(f=>path.join(root,f));
 const observe=()=>paths.map(p=>{if(realpathSync(p)!==p||!lstatSync(p).isFile())throw Error('npm_unexpected_lock_path');return readFileSync(p,'utf8');});
 const before=observe();const packages=verifyPreparedNpmLock(...before.map(JSON.parse),name=>{
  const p=path.join(root,name,'package.json');
  if(realpathSync(p)!==p||!lstatSync(p).isFile())throw Error('npm_unexpected_package_path');
  return JSON.parse(readFileSync(p,'utf8')).version;
 });
 const tree=JSON.parse(run('npm',['ls','--all',includeDev?'--include=dev':'--omit=dev','--json'],{cwd:root,timeout:30000}));
 if(tree.error||tree.problems?.length||!isDeepStrictEqual(before,observe()))throw Error('npm_installation_not_qualified');
 return packages;
}
function generatedFiles(root){
 if(!existsSync(root))return [];
 if(!lstatSync(root).isDirectory()||realpathSync(root)!==root)throw Error('unexpected_cop_build_directory');
 const walk=dir=>readdirSync(dir,{withFileTypes:true}).flatMap(e=>{
  const file=path.join(dir,e.name);
  if(e.isDirectory())return walk(file);
  if(!e.isFile())throw Error('unexpected_cop_build_entry');
  return [file];
 });
 return walk(root).sort();
}
// Fingerprint the actual compiler input and emitted output vertices,
// with relative paths. Reuse the existing resource observer for tracked
// source roots and the existing pnpm graph projector for tool dependencies.
export function fingerprintBuildFiles(root,files){
 if(!Array.isArray(files)||!files.length||files.length>2000)throw Error('cop_build_file_budget');
 const names=new Set();let bytes=0;
 const entries=files.map(file=>{
  const actual=realpathSync(file),relative=path.relative(root,actual);
  if(!relative||path.isAbsolute(relative)||relative==='..'||relative.startsWith('../')||names.has(relative))
   throw Error('cop_build_file_outside_scope');
  names.add(relative);
  const st=lstatSync(actual);
  if(!st.isFile()||st.size>8*1024*1024||(bytes+=st.size)>64*1024*1024)
   throw Error('cop_build_file_budget');
  const content=readFileSync(actual);
  const after=lstatSync(actual);
  if(content.length!==st.size||st.ino!==after.ino||st.dev!==after.dev||
     st.size!==after.size||st.mtimeMs!==after.mtimeMs||st.ctimeMs!==after.ctimeMs)
   throw Error('cop_build_file_advanced');
  return {file:relative,sha256:digest(content)};
 }).sort((a,b)=>a.file<b.file?-1:a.file>b.file?1:0);
 return {files:entries.length,sha256:digest(JSON.stringify(entries))};
}
export function observeCopCoreBuildInputs(expected){
 const workspace=path.join(repos,'inseme'),root=path.join(workspace,'packages/cop-core');
 const source=observeGitResourceWorktree(repos,'inseme',expected,
  ['packages/cop-core/src','packages/cop-core/package.json','packages/cop-core/tsconfig.build.json']);
 if(!source.matchesCommittedResources||!source.headMatchesRevision)
  throw Error('cop_build_source_not_qualified');
 const readLock=f=>{if(realpathSync(f)!==f||!lstatSync(f).isFile())throw Error('pnpm_unexpected_lock_path');return readFileSync(f,'utf8');};
 const opts={rootDevDependencies:['typescript']};
 const canonical=projectPnpmConsumerLock(readLock(path.join(workspace,'pnpm-lock.yaml')),['packages/cop-core'],opts);
 const installed=projectPnpmConsumerLock(readLock(path.join(workspace,'node_modules/.pnpm/lock.yaml')),['packages/cop-core'],opts);
 if(!isDeepStrictEqual(canonical.resolved,installed.resolved)||!isDeepStrictEqual(canonical.policy,installed.policy))
  throw Error('cop_build_tool_graph_not_qualified');
 // Stable serialization: ordering of YAML object keys is not a dependency.
 const normalized=v=>Array.isArray(v)?v.map(normalized):v&&typeof v==='object'?
  Object.fromEntries(Object.keys(v).sort().map(k=>[k,normalized(v[k])])):v;
 const tsc=path.join(root,'node_modules/.bin/tsc');
 const compiler=canonical.resolved.importers['packages/cop-core'].devDependencies.typescript.version;
 if(run(tsc,['--version'],{cwd:root})!=='Version '+compiler)
  throw Error('cop_build_compiler_not_qualified');
 const config=JSON.parse(run(tsc,['-p','tsconfig.build.json','--showConfig'],{cwd:root,timeout:60000}));
 const files=run(tsc,['-p','tsconfig.build.json','--listFilesOnly'],{cwd:root,timeout:60000}).split('\n').filter(Boolean);
 const inputs=fingerprintBuildFiles(workspace,files);
 return {source_surface_sha256:source.surface_sha256,source_files:source.files,compiler,
  resolved_tool_graph_sha256:digest(JSON.stringify(normalized({resolved:canonical.resolved,policy:canonical.policy,manager:canonical.manager}))),
  tool_graph_entries:Object.keys(canonical.resolved.snapshots).length,
  compiler_config_sha256:digest(JSON.stringify(normalized(config))),compiler_inputs:inputs};
}
function prepareCopCore(expected,observe,desired){
 const root=path.join(repos,'inseme/packages/cop-core'),dist=path.join(root,'dist');
 const check=()=>{
  const s=observe().inseme;
  if(s?.revision!==expected||s.branch!=='main'||s.execution_dirty!==false||desired().inseme!==expected)
   throw Error('cop_build_source_advanced');
 };
 check();
 const inputs=observeCopCoreBuildInputs(expected);
 const compiler=inputs.compiler;
 const tsc=path.join(root,'node_modules/.bin/tsc');
 // Validate existing output tree before the compiler writes. No source
 // deletion, installation or hidden alternate execution root.
 generatedFiles(dist);
 const output=run(tsc,['-p','tsconfig.build.json','--listEmittedFiles','--noEmitOnError'],{cwd:root,timeout:60000});
 const emitted=[...new Set(output.split('\n').filter(l=>l.startsWith('TSFILE: ')).map(l=>l.slice(8)))].sort();
 const actual=generatedFiles(dist);
 if(!emitted.length||emitted.some(f=>!f.startsWith(dist+'/'))||
    JSON.stringify(emitted)!==JSON.stringify(actual))throw Error('cop_build_output_not_qualified');
 run(process.execPath,['--input-type=module','-e',
  'const m=await import("./dist/index.js");if(!Object.keys(m).length)throw Error("empty COP Core");'],{cwd:root});
 run(process.execPath,['--test','scripts/test-cop-event-artifacts.js'],{cwd:path.join(repos,'inseme'),timeout:60000});
 const outputs=fingerprintBuildFiles(dist,actual);
 if(!isDeepStrictEqual(inputs,observeCopCoreBuildInputs(expected))||
    !isDeepStrictEqual(outputs,fingerprintBuildFiles(dist,generatedFiles(dist))))
  throw Error('cop_build_resources_advanced');
 check();
 return {kind:'cop_core_build',source:expected,compiler,outputs:actual.length,
  inputs,output_sha256:outputs.sha256,ok:true};
}
function inspectLivingUnit(target=livingTargets.mcp){
 const raw=run('systemctl',['show',target.service,'-p','WorkingDirectory','-p','MainPID','-p','ActiveState']);
 return Object.fromEntries(raw.split('\n').map(l=>[l.slice(0,l.indexOf('=')),l.slice(l.indexOf('=')+1)]));
}
function livingDesired(){return Object.fromEntries(Object.entries(livingBranches).map(([name,branch])=>[name,remoteHead(name,branch)]));}
function livingHealth(target=livingTargets.mcp){try{return JSON.parse(run('curl',['-fsS','--max-time','5','http://127.0.0.1:'+target.port+(target.healthPath||'/health')]));}catch{return null;}}
const livingUnitValid=(u,target)=>u?.WorkingDirectory===(target.unitRoot||target.root)&&u.ActiveState==='active'&&/^[1-9][0-9]*$/.test(u.MainPID||'');
export function reconcileLivingMcp(a,key='mcp',{recoverUnknownStartup=false,requalifyInstalledBaseline=false}={}){
 const target=livingTargets[key];if(!target)throw Error('unknown_living_service');
 let local=a.observe(),desired=a.desired(),h=a.health();
 const detail=()=>({runtime_mode:'living_code',desired:desired[target.repo],installed_revision:local[target.repo]?.revision??null,
   ...(key==='ona'?{configuration_at_startup:target.healthy(h)&&typeof h.configuration_at_startup?.jobs_enabled==='boolean'
     ?{jobs_enabled:h.configuration_at_startup.jobs_enabled}:null}:{}),
   active:h?.source_at_startup?.[target.repo]?.revision??null,revisions:desired,observed_at:new Date().toISOString()});
 const finish=(state,ok,extra={})=>({...detail(),state,ok,...extra});
 const hBefore=h?.source_at_startup??null;
 const before=a.inspect();
 if(!livingUnitValid(before,target))return finish('observation_failed',false,{error:'canonical_unit_not_active'});
 let plan=livingSourcePlan(local,desired,h?.source_at_startup);
 if(plan.blocked.length)return finish('source_sync_blocked',false,{blocked:plan.blocked});
 const recovering=!plan.startupKnown;
 const prepared=[];
 // An independently invoked ONA or Consent convergence may requalify the installed
 // baseline when historical dependency deltas no longer describe the
 // actual installation. It is not a dirty-source exception, a sync, an
 // installer or a waiver of preflight. Keep the known previous startup.
 let requalified=false;
 if(requalifyInstalledBaseline){
  if(!['ona','consent'].includes(key)||recovering||typeof a.qualifyBaseline!=='function')
   return finish('baseline_requalification_not_admissible',false);
  if(plan.sync.length||!target.healthy(h))
   return finish('baseline_requalification_source_not_ready',false);
  if(!plan.changed.length)return finish('current',true);
  try{
   const proof=a.qualifyBaseline(desired);
   if(proof?.ok!==true||proof.kind!=='current_baseline'||!isDeepStrictEqual(proof.revisions,desired))
    throw Error('baseline_not_qualified');
   prepared.push(proof);requalified=true;
  }catch(e){return finish('dependency_preparation_required',false,{error:String(e.message).split('\n')[0].slice(0,200)});}
 }
 if(requalified){
  // The actual current resources have been qualified above; do not
  // reconstruct historical installations from a series of obsolete deltas.
 }else if(recovering){
  // Deliberate one-shot recovery, not an unattended restart loop. The
  // previous process remains historically unknown. No source sync or
  // unqualified dependency changes are performed in this recovery mode.
  if(!recoverUnknownStartup||!['mcp','consent','daemon'].includes(key)||typeof a.qualifyBaseline!=='function')
   return finish('startup_observation_required',false);
  if(plan.sync.length||!target.healthy(h))return finish('startup_recovery_source_not_ready',false);
  try{
   const proof=a.qualifyBaseline(desired);
   if(proof?.ok!==true||!isDeepStrictEqual(proof.revisions,desired))throw Error('baseline_not_qualified');
   prepared.push(proof);
  }catch(e){return finish('dependency_preparation_required',false,{error:String(e.message).split('\n')[0].slice(0,200)});}
 }else{
 // A complete, healthy current observation has no effect to fence.
 // Do not repeat remote Git queries for a no-op. Divergent sources and
 // unhealthy processes still follow the ordinary re-observation path.
 if(!plan.changed.length&&!plan.sync.length&&target.healthy(h))
  return finish('current',true);
 // Check dependency-affecting changes before advancing any checkout.
 const preparation=(name,from,to)=>a.preparationKind?a.preparationKind(name,from,to):
  a.needsPreparation(name,from,to)?'unsupported':'none';
 const need=plan.changed.filter(name=>{
  const kind=preparation(name,h.source_at_startup[name].revision,desired[name]);
  return kind==='unsupported'||(['pnpm_prepared','inox_experimental_prepared','inox_dev_prepared'].includes(kind)&&plan.sync.includes(name));
 });
 if(need.length)return finish('dependency_preparation_required',false,{blocked:need});
 for(const name of plan.sync){
  const result=a.sync(name,desired[name]);
  if(!['CURRENT','FAST_FORWARDED'].includes(result.status))return finish('source_sync_blocked',false,{blocked:[name],sync_status:result.status});
 }
 local=a.observe();desired=a.desired();h=a.health();
 plan=livingMcpDecision({local,desired,startup:h?.source_at_startup,healthy:target.healthy(h)});
 if(plan.state==='current')return finish('current',true);
 if(plan.state!=='restart_required')return finish(plan.state,false,{blocked:plan.blocked});
 const pending=plan.changed.map(name=>({name,kind:preparation(name,h.source_at_startup[name].revision,desired[name])}));
 const unsupported=pending.filter(p=>p.kind==='unsupported').map(p=>p.name);
 if(unsupported.length)return finish('dependency_preparation_required',false,{blocked:unsupported});
 for(const p of pending.filter(p=>p.kind!=='none')){
  try{
   const proof=a.prepare(p.name,desired[p.name],p.kind);
   if(proof?.ok!==true||proof.source!==desired[p.name]||proof.kind!==p.kind)throw Error('dependency_preparation_not_verified');
   prepared.push(proof);
  }catch(e){return finish('dependency_preparation_required',false,{blocked:[p.name],error:String(e.message).split('\n')[0].slice(0,200)});}
 }
 }
 a.preflight();
 // Recheck after the preflight; concurrent changes must not be reported
 // as loaded, and the owner-controlled restart remains the only effect route.
 const after=a.inspect(),now=a.observe(),remote=a.desired();
 if(after.MainPID!==before.MainPID||!livingUnitValid(after,target)||
    JSON.stringify(now)!==JSON.stringify(local)||JSON.stringify(remote)!==JSON.stringify(desired))
   return finish('source_advanced',false);
 const receipt=a.restart();
 h=a.health();local=a.observe();desired=a.desired();
 const observed=a.inspect();
 plan=livingMcpDecision({local,desired,startup:h?.source_at_startup,healthy:target.healthy(h)});
 const ok=receipt.ok===true&&receipt.new_pid===observed.MainPID&&observed.MainPID!==before.MainPID&&livingUnitValid(observed,target)&&plan.state==='current';
 return finish(ok?'verified':receipt.ok===true?'observation_failed':receipt.state||'observation_failed',ok,{...(recovering?{previous_startup:'unknown',startup_recovery:true}:{}),...(requalified?{baseline_requalified:true,previous_startup:hBefore}:{}),receipt:receipt.request_id??null,error:receipt.error??null,...(prepared.length?{preparation:prepared}:{})});
}
export function preparationForRevision(name,from,to,consumer){
 const repo=path.join(repos,name);
 const paths=run('git',['-C',repo,'diff','--name-only','-z','--no-renames',from,to]).split('\0').filter(Boolean);
 const manifest='packages/cop-core/package.json';
 const copCoreTestOnly=name==='inseme'&&paths.includes(manifest)&&copCoreTestOnlyManifestChange(
   run('git',['-C',repo,'show',from+':'+manifest]),
   run('git',['-C',repo,'show',to+':'+manifest]));
 const cogentiaRoutingTestOnly=name==='cogentia'&&paths.includes('package.json')&&cogentiaRoutingTestOnlyManifestChange(
   run('git',['-C',repo,'show',from+':package.json']),
   run('git',['-C',repo,'show',to+':package.json']));
 const cogentiaTestCommandsOnly=name==='cogentia'&&paths.includes('package.json')&&cogentiaTestCommandsOnlyManifestChange(
   run('git',['-C',repo,'show',from+':package.json']),
   run('git',['-C',repo,'show',to+':package.json']));
 let inoxHistoricalBuildOnly=false;
 if(name==='Inox'&&['mcp','consent','ona'].includes(consumer)&&paths.includes('package.json')&&
   (inoxHistoricalBuildOnlyManifestChange(run('git',['-C',repo,'show',from+':package.json']),
     run('git',['-C',repo,'show',to+':package.json']))||
    inoxNativeTestAdditionsOnlyManifestChange(run('git',['-C',repo,'show',from+':package.json']),
     run('git',['-C',repo,'show',to+':package.json'])))){
  const before=projectGitResourceSurface(repos,name,from,inoxExperimentalRoots);
  const after=projectGitResourceSurface(repos,name,to,inoxExperimentalRoots);
  inoxHistoricalBuildOnly=compareGitResourceSurfaces(before,after).sameResources;
 }
 const inoxDevelopmentOnly=name==='Inox'&&['mcp','consent','ona'].includes(consumer)&&
   paths.length===2&&paths.includes('package.json')&&paths.includes('package-lock.json')&&
   npmDevelopmentOnlyChange(...['package.json','package-lock.json'].flatMap(file=>
     [from,to].map(rev=>run('git',['-C',repo,'show',rev+':'+file]))));
 const oleoleBuildOnly=name==='inseme'&&['mcp','consent','ona'].includes(consumer)&&
   paths.includes(oleoleBuildManifest)&&appBuildScriptAdditionsOnlyManifestChange(
     run('git',['-C',repo,'show',from+':'+oleoleBuildManifest]),
     run('git',['-C',repo,'show',to+':'+oleoleBuildManifest]));
 const operiumTestOnly=name==='operium'&&paths.includes('package.json')&&
   operiumNativeTestAdditionsOnlyManifestChange(run('git',['-C',repo,'show',from+':package.json']),
     run('git',['-C',repo,'show',to+':package.json']));
 const sourceOnlyMetadataPaths=[];
 if(name==='inseme'){
  const candidates=paths.filter(p=>/^packages\/[a-zA-Z0-9_-]+\/package\.json$/.test(p)&&p!==manifest);
  if(candidates.length&&!paths.some(p=>/(?:^|\/)(?:[^/]*lock\.(?:json|yaml|yml)|pnpm-workspace\.yaml|\.npmrc|\.pnpmfile\.cjs)$/.test(p))){
   const blob=(rev,file)=>run('git',['-C',repo,'show',rev+':'+file]);
   try{
    const beforeLock=blob(from,'pnpm-lock.yaml'),afterLock=blob(to,'pnpm-lock.yaml');
    for(const file of candidates){
     if(sourceOnlyWorkspaceMetadataChange(blob(from,file),blob(to,file),beforeLock,afterLock,path.posix.dirname(file)))sourceOnlyMetadataPaths.push(file);
    }
   }catch{/* Unknown manifests/locks retain ordinary preparation classification. */}
  }
 }
 return livingPreparationKind(name,paths,{copCoreTestOnly,cogentiaRoutingTestOnly,cogentiaTestCommandsOnly,inoxHistoricalBuildOnly,inoxDevelopmentOnly,oleoleBuildOnly,operiumTestOnly,sourceOnlyMetadataPaths});
}
async function livingAdapters(target=livingTargets.mcp){
 const {observeMcpSources}=await import(pathToFileURL(path.join(canonicalMcp,'scripts/lib/mcp-source-observation.js')).href);
 const {syncExistingRepo}=await import(pathToFileURL(path.join(canonicalMcp,'scripts/ops/git-sync-clean-repos.js')).href);
 const consumer=Object.keys(livingTargets).find(key=>livingTargets[key]===target);
 const observe=()=>observeMcpSources(canonicalMcp,undefined,{consumer});
 return {observe,desired:livingDesired,inspect:()=>inspectLivingUnit(target),health:()=>livingHealth(target),
  sync:(name,expected)=>syncExistingRepo(path.join(repos,name),{apply:true,beforeMerge:({initial,remote})=>
   remote===expected&&['none','cop_core_build'].includes(preparationForRevision(name,initial,remote,consumer))}),
  preparationKind:(name,from,to)=>{
   if(from===to)return 'none';
   // Remote observation may precede the local fetch. Fetch only Git objects,
   // never an archive; the checked branch still supplies the desired tip.
   try{run('git',['-C',path.join(repos,name),'cat-file','-e',to+'^{commit}']);}
   catch{fetchPublished(name,livingBranches[name],to);}
   return preparationForRevision(name,from,to,consumer);
  },
  prepare:(name,expected,kind)=>{
   if(name==='cogentia'&&kind==='pnpm_prepared')
    return prepareInstalledPnpm(expected,observe,livingDesired);
   if(name==='Inox'&&['inox_experimental_prepared','inox_dev_prepared'].includes(kind)&&['mcp','consent','ona'].includes(consumer)){
    const check=()=>{
     const state=observe().Inox;
     if(state?.revision!==expected||state.branch!==livingBranches.Inox||
        state.execution_dirty!==false||livingDesired().Inox!==expected)
      throw Error('inox_source_advanced');
    };
    check();
    const resources=()=>observeGitResourceWorktree(repos,name,expected,[...inoxExperimentalRoots,'package.json']);
    const before=resources();
    if(!before.matchesCommittedResources||!before.headMatchesRevision)
     throw Error('inox_experimental_resources_not_qualified');
    const packages=qualifyInstalledNpm(path.join(repos,name),{includeDev:kind==='inox_dev_prepared'});
    // Exercise the experimental runtime, not the historical npm build.
    run(process.execPath,['--test','experiments/javascript-inox/graph-chain.test.mjs',
      'tools/inox-image/test.mjs'],{cwd:path.join(repos,name),timeout:30000});
    const after=resources();
    if(!isDeepStrictEqual(before,after))throw Error('inox_experimental_resources_advanced');
    check();
    return {ok:true,kind,source:expected,packages,resource_surface_sha256:after.surface_sha256,
      files:after.files,historical_build_qualified:false};
   }
   if(name!=='inseme'||kind!=='cop_core_build')throw Error('unsupported_dependency_preparation');
   return prepareCopCore(expected,observe,livingDesired);
  },
  qualifyBaseline:expected=>{
   const check=()=>{const local=observe(),desired=livingDesired(),p=livingSourcePlan(local,desired);
    if(p.blocked.length||p.sync.length||!isDeepStrictEqual(expected,desired))throw Error('baseline_source_advanced');};
   check();
   const pnpm=['cogentia','inseme'].map(name=>prepareInstalledPnpm(expected[name],observe,livingDesired,name));
   const npm=['Inox','operium'].map(name=>({name,packages:qualifyInstalledNpm(path.join(repos,name))}));
   const events=JSON.parse(run('/usr/bin/python3',['-B',path.join(repos,'operium/scripts/ops/mcp-release-gc.py'),
    '--verify-living-events-runtime','--node-version',process.version],{timeout:60000}));
   if(events?.identity?.schema!=='operium.mcp-events-npm-runtime/v1'||events.identity.node!==process.version)
    throw Error('events_runtime_not_qualified');
   const core=prepareCopCore(expected.inseme,observe,livingDesired);
   check();return {ok:true,kind:'current_baseline',revisions:expected,pnpm,npm,events:events.identity,core};
  },
  preflight:()=>{
   if(target.repo==='operium'){
    run(process.execPath,['--test','scripts/test-mainline-convergence.js','scripts/test-convergence-view.js'],{cwd:target.root,timeout:60000});
    run(process.execPath,['scripts/test-ona-status.js'],{cwd:target.root,timeout:60000});
    run(process.execPath,['scripts/test-nasa-portal.js'],{cwd:target.root,timeout:30000});
    run(process.execPath,['--test','scripts/test-corpus-traffic-view.js','scripts/test-living-book-audience.js','scripts/test-http-semantics-probe.js','scripts/test-public-web-contract.js'],{cwd:target.root,timeout:30000});
    run(process.execPath,['--test','scripts/ops/ona-chatgpt-cps-reconcile.test.js',
     'scripts/lib/public-index-cop-resident-reentry.test.mjs'],{cwd:canonicalMcp,timeout:60000});
   }else if(consumer==='daemon'){
    run(process.execPath,['--check','scripts/cogentia.js'],{cwd:canonicalMcp});
    run(process.execPath,['--test','scripts/lib/work-graph.test.js','scripts/lib/mcp-source-observation.test.js'],{cwd:canonicalMcp,timeout:60000});
   }else run(process.execPath,['scripts/ops/check-mcp-release.js','--startup-only'],{cwd:canonicalMcp,timeout:120000});
  },
  restart:()=>{
   const request_id='living-'+target.repo+'-'+randomUUID();
   try{return JSON.parse(run(process.execPath,['scripts/super/service-restart-client.mjs',target.service,request_id],{cwd:canonicalMcp,timeout:150000}));}
   catch(e){try{return JSON.parse(String(e.stdout||''));}catch{throw Error('restart_outcome_unknown: '+request_id);}}
  }};
}
export async function reconcileMcp({recoverUnknownStartup=false}={}){
 const unit=inspectLivingUnit();
 if(unit.WorkingDirectory===canonicalMcp){
  const adapter=await livingAdapters();
  return withReleaseLifecycleLock(()=>reconcileLivingMcp(adapter,'mcp',{recoverUnknownStartup}));
 }
 if(recoverUnknownStartup)return {ok:false,state:'startup_recovery_requires_canonical_unit'};
 return withReleaseLifecycleLock(reconcileMcpLocked);
}
function reconcileMcpLocked(){
  if(process.platform!=='linux')throw Error('unsupported_node');
  const {active}=activeApp(),desired=remoteHead('cogentia','main');
  const prepared=prepareMcpReleaseLocked(desired);
  if(convergenceDecision(desired,active)==='current'){
    const health=JSON.parse(run('curl',['-fsS','--max-time','5','http://127.0.0.1:8791/health']));
    return {ok:health.ok===true,desired,active,state:'current',health:health.ok===true,revisions:prepared.revisions};
  }
  if(remoteHead('cogentia','main')!==desired)throw Error('mainline_advanced');
  let receipt;
  try{receipt=JSON.parse(run(process.execPath,['scripts/super/service-deploy-client.mjs','mcp-cogentia.service',desired,'ona-mcp-'+desired],{cwd:prepared.app,timeout:150000}));}
  catch(e){try{receipt=JSON.parse(String(e.stdout||''));}catch{throw Error('deployment_outcome_unknown: ona-mcp-'+desired);}}
  const actual=activeApp();
  return {ok:receipt.ok===true&&actual.active===desired,desired,active:actual.active,state:receipt.state,
    revisions:prepared.revisions,error:receipt.error||null,receipt:receipt.request_id||'ona-mcp-'+desired};
}
// Daemon has its own lifecycle observation and does not depend on MCP success.
export async function reconcileDaemon({recoverUnknownStartup=false}={}){
 const target=livingTargets.daemon;
 if(inspectLivingUnit(target).WorkingDirectory!==target.unitRoot)
  return {ok:false,state:'unexpected_daemon_unit'};
 const adapter=await livingAdapters(target);
 return withReleaseLifecycleLock(()=>reconcileLivingMcp(adapter,'daemon',{recoverUnknownStartup}));
}
// Explicit recovery for Consent when already-prepared shared dependencies
// make historical deltas obsolete. Never invoked by the unattended scheduler.
export async function reconcileConsentBaseline({recoverUnknownStartup=false}={}){
 const target=livingTargets.consent;
 if(inspectLivingUnit(target).WorkingDirectory!==target.root)
  return {ok:false,state:'baseline_requalification_requires_canonical_unit'};
 const adapter=await livingAdapters(target);
 return withReleaseLifecycleLock(()=>reconcileLivingMcp(adapter,'consent',recoverUnknownStartup?{recoverUnknownStartup:true}:{requalifyInstalledBaseline:true}));
}
// Independent CLI caller only: do not restart the currently executing ONA
// scheduler from inside its own job. Both services share lifecycle exclusion.
export async function reconcileOna({requalifyInstalledBaseline=false}={}){
 const target=livingTargets.ona;
 if(inspectLivingUnit(target).WorkingDirectory===target.root){
  const adapter=await livingAdapters(target);
  return withReleaseLifecycleLock(()=>reconcileLivingMcp(adapter,'ona',{requalifyInstalledBaseline}));
 }
 if(requalifyInstalledBaseline)return {ok:false,state:'baseline_requalification_requires_canonical_unit',runtime_mode:'living_code'};
 // Do not fabricate another release to migrate a service after MCP has
 // adopted its fixed checkout. That unit change belongs to its owner.
 if(inspectLivingUnit().WorkingDirectory===canonicalMcp)
  return {ok:false,state:'owner_migration_required',runtime_mode:'living_code'};
 return withReleaseLifecycleLock(()=>{
  if(process.platform!=='linux')throw Error('unsupported_node');
  const root=path.join(path.dirname(base),'operium-node-agent');
  const cwd=run('systemctl',['show','operium-node-agent.service','-p','WorkingDirectory','--value']);
  const active=path.basename(path.dirname(cwd)),desired=remoteHead('operium','main');
  if(!sha.test(active)||cwd!==path.join(root,active,'operium')||revision(cwd)!==active)throw Error('unexpected_ona_runtime');
  if(active===desired){
   const h=JSON.parse(run('curl',['-fsS','--max-time','5','http://127.0.0.1:8794/health']));
   return {ok:h.ok===true&&h.node_id==='resource://fracta2',active,desired,state:'current'};
  }
  const mcp=activeApp(),inseme=realpathSync(path.join(mcp.cwd,'../inseme'));
  const dest=path.join(root,desired),app=path.join(dest,'operium');
  if(!existsSync(dest)){
   const stage=mkdtempSync(path.join(root,'.convergence-'));
   try{
    archive('operium','main',desired,path.join(stage,'operium'));
    const next=path.join(stage,'operium');
    if(!sameFiles(cwd,next,['package.json','package-lock.json']))throw Error('ona_dependency_install_requires_qualification');
    // A standalone npm runtime is an independently identifiable resource,
    // not a dependency on an obsolete application release.
    const deps=run('/usr/bin/python3',['-B',path.join(repos,'operium/scripts/ops/mcp-release-gc.py'),
     '--target','operium-node-agent','--prepare-ona-runtime'],{timeout:60000});
    if(!/^\/srv\/cogentia\/releases\/shared-runtime\/ona-npm\/[a-f0-9]{64}\/node_modules$/.test(deps))
     throw Error('unexpected_shared_npm_runtime');
    if(JSON.parse(readFileSync(path.join(path.dirname(deps),'manifest.json'),'utf8')).node!==process.version)
     throw Error('ona_node_runtime_changed');
    if(!revision(inseme))throw Error('ona_inseme_revision_unknown');
    symlinkSync(deps,path.join(next,'node_modules'));
    symlinkSync(realpathSync(mcp.cwd),path.join(stage,'cogentia'));
    symlinkSync(inseme,path.join(stage,'inseme'));
    writeFileSync(path.join(stage,'release-manifest.json'),JSON.stringify({
     operium:desired,cogentia:mcp.active,inseme:revision(inseme),
     package_lock_sha256:digest(readFileSync(path.join(next,'package-lock.json'))),node:process.version
    })+'\n');
    run(process.execPath,['--test','scripts/test-mainline-convergence.js','scripts/test-convergence-view.js'],{cwd:next,timeout:60000});
    run(process.execPath,['scripts/test-nasa-portal.js'],{cwd:next,timeout:30000});
    renameSync(stage,dest);
   }catch(e){rmSync(stage,{recursive:true,force:true});throw e;}
  }
  // Deployment needs integrity verification, not the global incoming-reference
  // scan used to prove an obsolete release is safe to retire.
  run('/usr/bin/python3',['-B',path.join(repos,'operium/scripts/ops/mcp-release-gc.py'),'--target','operium-node-agent','--verify-ona-release',desired],{timeout:60000});
  if(revision(app)!==desired||remoteHead('operium','main')!==desired)throw Error('ona_mainline_advanced');
  let receipt;
  try{receipt=JSON.parse(run(process.execPath,['scripts/super/service-deploy-client.mjs','operium-node-agent.service',desired,'ona-mainline-'+desired],{cwd:mcp.cwd,timeout:150000}));}
  catch(e){try{receipt=JSON.parse(String(e.stdout||''));}catch{throw Error('ona_deployment_outcome_unknown');}}
  const actual=run('systemctl',['show','operium-node-agent.service','-p','WorkingDirectory','--value']);
  return {ok:receipt.ok===true&&actual===app,desired,active:path.basename(path.dirname(actual)),state:receipt.state,receipt:receipt.request_id||null,error:receipt.error||null};
 });
}
const gcDir='/srv/cogentia/state/maintenance';
export function collectionCacheCurrent(cached,{active,collectorSha,ageMs,otherScanNewer=false,pendingRetirement=false}){
 if(pendingRetirement)return false;
 return cached?.active===active&&cached.ok===true&&cached.complete===true&&
  cached.collector_sha256===collectorSha&&ageMs>=0&&ageMs<=600000&&!otherScanNewer;
}
async function collectRetiredReleases(active,{ona=false,mcpActive=active}={}){
 const state=path.join(gcDir,ona?'ona-self-gc-latest.json':'mcp-gc-latest.json');
 const other=path.join(gcDir,'ona-self-gc-latest.json');
 try{
  const cached=JSON.parse(readFileSync(state,'utf8'));
  const mtime=statSync(state).mtimeMs;
  const collectorSha=digest(readFileSync(path.join(repos,'operium/scripts/ops/mcp-release-gc.py')));
  const otherScanNewer=!ona&&existsSync(other)&&statSync(other).mtimeMs>mtime&&
   JSON.parse(readFileSync(other,'utf8')).removed>0;
  const targetBase=ona?path.join(path.dirname(base),'operium-node-agent'):base;
  const pendingRetirement=readdirSync(targetBase).some(name=>name.startsWith('.retired-'));
  if(collectionCacheCurrent(cached,{active,collectorSha,ageMs:Date.now()-mtime,otherScanNewer,pendingRetirement}))
   return {...cached,state:'already_observed'};
 }catch{}
 const request_id=(ona?'ona-self-gc-':'ona-gc-')+active+'-'+Date.now();
 try{
  const {sendIssuerRequest}=await import(pathToFileURL(path.join(base,mcpActive,'cogentia/scripts/super/principal-issuer-client.mjs')).href);
  const result=await sendIssuerRequest({op:'service.collect',service:ona?'operium-node-agent.service':'mcp-cogentia.service',request_id},{timeout_ms:145000});
  return {request_id,state:result.state||'blocked',ok:result.ok===true,removed:result.removed??null,
   reclaimed_bytes:result.reclaimed_bytes??null,complete:result.complete===true,
   receipt:result.receipt||null,error:result.error||null,
   reason:result.reason==='scan_budget_exhausted'?'scan_budget_exhausted':null,
   phase:['qualification','deletion_authorized','deletion_verified','reconciled_before_deletion','awaiting_ready','retirement_reconciled'].includes(result.phase)?result.phase:null,
   worker:result.worker&&['timeout','output_limit','protocol_error','pipe_error','spawn_error','incomplete_frame','signal','exit','nonzero_exit'].includes(result.worker.cause)?{
    cause:result.worker.cause,exit_code:Number.isInteger(result.worker.exit_code)?result.worker.exit_code:null,
    signal:typeof result.worker.signal==='string'&&/^SIG[A-Z0-9]+$/.test(result.worker.signal)?result.worker.signal:null,
    process_group_gone:result.worker.process_group_gone===true
   }:null};
 }catch(e){return {request_id,ok:false,state:'observation_failed',error:String(e.message).split('\n')[0].slice(0,200)};}
}
// A nonblocking owner-local flock collision is an observation of contention,
 // not evidence of failure or convergence. Other errors remain failures.
export function convergenceException(error){
 const message=String(error?.message||error).split('\n')[0].slice(0,500);
 if(message==='release_lifecycle_busy')return {ok:true,exitCode:0,error:null,detail:{ok:true,state:'deferred_busy',observed_at:new Date().toISOString()}};
 return {ok:false,exitCode:1,error:'convergence_failed',detail:message};
}
async function workerResult(){
  try{
   const detail=await reconcileMcp();
   if(detail.ok&&detail.runtime_mode==='living_code'){
    const target=livingTargets.consent;
    if(inspectLivingUnit(target).WorkingDirectory===target.root){
     const adapter=await livingAdapters(target);
     detail.consent=withReleaseLifecycleLock(()=>reconcileLivingMcp(adapter,'consent'));
    }
   }
   if(detail.ok&&detail.runtime_mode!=='living_code'){
    // Repair only a proven duplicate owner-local preparation; the protected
    // collector retains its independent preparation_present guard.
    if(readdirSync(base).some(name=>name.startsWith('.convergence-'))){
     detail.preparation=JSON.parse(run('/usr/bin/python3',['-B',
       path.join(repos,'operium/scripts/ops/mcp-release-gc.py'),'--reconcile-preparations'],{timeout:80000}));
     if(!detail.preparation.ok)return {ok:false,exitCode:1,error:'preparation_reconciliation_required',detail};
    }
    detail.collection=await collectRetiredReleases(detail.active);
    // At most one actual collection per tick. ONA does not replace or
    // restart itself; it only requests retirement of its unused copies.
    if(detail.collection.state==='already_observed'){
     const cwd=run('systemctl',['show','operium-node-agent.service','-p','WorkingDirectory','--value']);
     const match=cwd.match(/^\/srv\/cogentia\/releases\/operium-node-agent\/([a-f0-9]{40})\/operium$/);
     if(match)detail.ona_collection=await collectRetiredReleases(match[1],{ona:true,mcpActive:detail.active});
    }
   }
   return {ok:detail.ok,exitCode:detail.ok?0:1,error:detail.ok?null:detail.error||'convergence_failed',detail};
  }catch(e){return convergenceException(e);}
}
export async function runScheduledHeartbeat(){
  try{const {stdout}=await promisify(execFile)(process.execPath,[fileURLToPath(import.meta.url)],{env:workerEnv(),timeout:420000,maxBuffer:1024*1024});return JSON.parse(stdout);}
  catch(e){try{return JSON.parse(String(e.stdout||''));}catch{return {ok:false,exitCode:1,error:'convergence_worker_interrupted'};}}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const args=process.argv.slice(2);
 if(args.length===1&&['--civic','--recover-civic'].includes(args[0])){
  try{const detail=await reconcileCivic({recoverUnknownStartup:args[0]==='--recover-civic'});
   // One existing ONA civic worker, two independently observed consumers of main.
   // A frontend failure must not undo or obscure successful backend convergence.
   try{detail.frontend=JSON.parse(run('python3',['-B',fileURLToPath(new URL('./prepare-civic-frontend.py',import.meta.url)),'--converge'],{timeout:115000}));}
   catch(e){try{detail.frontend=JSON.parse(String(e.stdout||''));}catch{detail.frontend={ok:false,state:'frontend_worker_interrupted'};}}
   const ok=detail.ok&&detail.frontend.ok===true;console.log(JSON.stringify({ok,exitCode:ok?0:1,detail}));process.exitCode=ok?0:1;}
  catch(e){const r=convergenceException(e);console.log(JSON.stringify(r));process.exitCode=r.exitCode;}
 }else if(args.length===1&&['--daemon','--recover-living-daemon'].includes(args[0])){
  try{const detail=await reconcileDaemon({recoverUnknownStartup:args[0]==='--recover-living-daemon'});
   console.log(JSON.stringify({ok:detail.ok,exitCode:detail.ok?0:1,detail}));process.exitCode=detail.ok?0:1;}
  catch(e){const r=convergenceException(e);console.log(JSON.stringify(r));process.exitCode=r.exitCode;}
 }else if(args[0]==='--deploy-ona'&&(args.length===1||(args.length===2&&args[1]==='--qualify-current-baseline'))){
  try{const r=await reconcileOna({requalifyInstalledBaseline:args.length===2});console.log(JSON.stringify(r));process.exitCode=r.ok?0:1;}
  catch(e){console.error(JSON.stringify({ok:false,error:String(e.message).split('\n')[0]}));process.exitCode=1;}
 }else if(args.length===1&&args[0]==='--recover-living-consent'){
  try{const r=await reconcileConsentBaseline({recoverUnknownStartup:true});console.log(JSON.stringify(r));process.exitCode=r.ok?0:1;}
  catch(e){console.error(JSON.stringify({ok:false,error:String(e.message).split('\n')[0]}));process.exitCode=1;}
 }else if(args.length===1&&args[0]==='--qualify-consent-baseline'){
  try{const r=await reconcileConsentBaseline();console.log(JSON.stringify(r));process.exitCode=r.ok?0:1;}
  catch(e){console.error(JSON.stringify({ok:false,error:String(e.message).split('\n')[0]}));process.exitCode=1;}
 }else if(args.length===1&&args[0]==='--recover-living-mcp'){
  try{const r=await reconcileMcp({recoverUnknownStartup:true});console.log(JSON.stringify(r));process.exitCode=r.ok?0:1;}
  catch(e){console.error(JSON.stringify({ok:false,error:String(e.message).split('\n')[0]}));process.exitCode=1;}
 }else if(args.length===1&&args[0]==='--check-corpus'){
  try{const detail=observeCorpusConvergence();console.log(JSON.stringify({ok:detail.ok,detail}));process.exitCode=detail.ok?0:1;}
  catch(e){console.error(JSON.stringify({ok:false,error:'corpus_observation_failed'}));process.exitCode=1;}
 }else if(args.length===1&&args[0]==='--check-living-code'){
  try{
   const a=await livingAdapters(),local=a.observe(),desired=a.desired(),unit=a.inspect();
   const plan=livingSourcePlan(local,desired,a.health()?.source_at_startup);
   console.log(JSON.stringify({runtime_mode:'living_code',unit:unit.WorkingDirectory===canonicalMcp?'canonical':'legacy',local,desired,plan,source_ready:plan.blocked.length===0&&plan.sync.length===0},null,2));
  }catch(e){console.error(JSON.stringify({ok:false,error:String(e.message).split('\n')[0]}));process.exitCode=1;}
 }else if(!args.length){const r=await workerResult();console.log(JSON.stringify(r));process.exitCode=r.ok?0:1;}
 else{console.error('unsupported arguments');process.exitCode=1;}
}
