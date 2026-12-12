// Super Agile pilot: fixed owner-delegated MCP service, no new authority.
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {pathToFileURL} from 'node:url';
import {existsSync,readFileSync,realpathSync,mkdirSync,symlinkSync,writeFileSync,renameSync,mkdtempSync,rmSync,readdirSync,copyFileSync,openSync,closeSync,fstatSync,constants} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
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
export function reconcileMcp(){return withReleaseLifecycleLock(reconcileMcpLocked);}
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
async function collectRetiredReleases(active){
 const state='/srv/cogentia/state/maintenance/mcp-gc-latest.json';
 try{
  const cached=JSON.parse(readFileSync(state,'utf8'));
  if(cached.active===active&&cached.ok===true&&cached.complete===true)return {...cached,state:'already_observed'};
 }catch{}
 try{
  const {sendIssuerRequest}=await import(pathToFileURL(path.join(base,active,'cogentia/scripts/super/principal-issuer-client.mjs')).href);
  const request_id='ona-gc-'+active+'-'+Date.now();
  const result=await sendIssuerRequest({op:'service.collect',service:'mcp-cogentia.service',request_id},{timeout_ms:145000});
  return {state:result.state||'blocked',ok:result.ok===true,removed:result.removed??null,
   reclaimed_bytes:result.reclaimed_bytes??null,complete:result.complete===true,
   receipt:result.receipt||null,error:result.error||null};
 }catch(e){return {ok:false,state:'observation_failed',error:String(e.message).split('\n')[0].slice(0,200)};}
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
   const detail=reconcileMcp();
   if(detail.ok)detail.collection=await collectRetiredReleases(detail.active);
   return {ok:detail.ok,exitCode:detail.ok?0:1,error:detail.ok?null:detail.error||'convergence_failed',detail};
  }catch(e){return convergenceException(e);}
}
export async function runScheduledHeartbeat(){
  try{const {stdout}=await promisify(execFile)(process.execPath,[fileURLToPath(import.meta.url)],{env:workerEnv(),timeout:420000,maxBuffer:1024*1024});return JSON.parse(stdout);}
  catch(e){try{return JSON.parse(String(e.stdout||''));}catch{return {ok:false,exitCode:1,error:'convergence_worker_interrupted'};}}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const r=await workerResult();console.log(JSON.stringify(r));process.exitCode=r.ok?0:1;}
