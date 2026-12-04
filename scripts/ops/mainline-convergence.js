// Super Agile pilot: fixed owner-delegated MCP service, no new authority.
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {pathToFileURL} from 'node:url';
import {existsSync,readFileSync,realpathSync,mkdirSync,symlinkSync,writeFileSync,renameSync,mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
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
function archive(repo,branch,revision,dest){
  const root=path.join(repos,repo);
  run('git',['-C',root,'fetch','--no-tags','--no-write-fetch-head','origin','refs/heads/'+branch]);
  if(remoteHead(repo,branch)!==revision)throw Error('mainline_advanced');
  run('git',['-C',root,'cat-file','-e',revision+'^{commit}']);
  mkdirSync(dest);
  // No shell interpolation: git archive bytes go directly into tar.
  const bytes=execFileSync('git',['-C',root,'archive',revision],{env:workerEnv(),timeout:30000,maxBuffer:128*1024*1024});
  execFileSync('tar',['-x','-C',dest],{env:workerEnv(),input:bytes,timeout:30000});
  writeFileSync(path.join(dest,'REVISION'),revision+'\n');
}
function sameFiles(a,b,files){return files.every(f=>existsSync(path.join(a,f))&&existsSync(path.join(b,f))&&readFileSync(path.join(a,f)).equals(readFileSync(path.join(b,f))));}
export function reconcileMcp(){
  if(process.platform!=='linux')throw Error('unsupported_node');
  const cwd=run('systemctl',['show','mcp-cogentia.service','-p','WorkingDirectory','--value']);
  const active=path.basename(path.dirname(cwd));
  if(cwd!==path.join(base,active,'cogentia'))throw Error('unexpected_runtime');
  const desired=remoteHead('cogentia','main');
  const inox=remoteHead('Inox','master');
  if(convergenceDecision(desired,active)==='current'){
    const health=JSON.parse(run('curl',['-fsS','--max-time','5','http://127.0.0.1:8791/health']));
    const marker=path.join(base,active,'Inox','REVISION');
    if(!existsSync(marker)||readFileSync(marker,'utf8').trim()!==inox)return {ok:false,error:'dependency_only_revision_requires_composite_identity',desired,active,inox};
    return {ok:health.ok===true,desired,active,state:'current',health:health.ok===true};
  }
  const dest=path.join(base,desired), app=path.join(dest,'cogentia');
  if(!existsSync(dest)){
    const staging=mkdtempSync(path.join(base,'.convergence-'));
    try {
    archive('cogentia','main',desired,path.join(staging,'cogentia'));
    archive('Inox','master',inox,path.join(staging,'Inox'));
    for(const name of ['inseme','operium'])symlinkSync(realpathSync(path.join(base,active,name)),path.join(staging,name));
    const next=path.join(staging,'cogentia');
    if(sameFiles(cwd,next,['package.json','pnpm-lock.yaml','pnpm-workspace.yaml']))symlinkSync(realpathSync(path.join(cwd,'node_modules')),path.join(next,'node_modules'));
    else run('pnpm',['--filter','cogentia','install','--frozen-lockfile'],{cwd:next,timeout:180000});
    run(process.execPath,['--check','scripts/cogentia-mcp-http.js'],{cwd:next});
    run(process.execPath,['--input-type=module','-e',"await import('./scripts/lib/host-capability-router.js'); await import('./scripts/lib/cogentia-mcp-standing-mission-runtime.js')"],{cwd:next});
    writeFileSync(path.join(staging,'convergence.json'),JSON.stringify({desired,inox,inseme:realpathSync(path.join(staging,'inseme')),operium:realpathSync(path.join(staging,'operium'))})+'\n');
    renameSync(staging,dest);
    } catch (error) {rmSync(staging,{recursive:true,force:true});throw error;}
  }
  if(readFileSync(path.join(app,'REVISION'),'utf8').trim()!==desired)throw Error('release_revision_mismatch');
  if(!existsSync(path.join(dest,'convergence.json')))throw Error('existing_release_requires_reconciliation');
  const manifest=JSON.parse(readFileSync(path.join(dest,'convergence.json'),'utf8'));
  if(manifest.desired!==desired||manifest.inox!==inox)throw Error('release_dependency_mismatch');
  if(remoteHead('cogentia','main')!==desired||remoteHead('Inox','master')!==inox)throw Error('mainline_advanced');
  let receipt;
  try{receipt=JSON.parse(run(process.execPath,['scripts/super/service-deploy-client.mjs','mcp-cogentia.service',desired,'ona-mcp-'+desired],{cwd:app,timeout:150000}));}
  catch(e){try{receipt=JSON.parse(String(e.stdout||''));}catch{throw Error('deployment_outcome_unknown: ona-mcp-'+desired);}}
  return {ok:receipt.ok===true,desired,active,state:receipt.state,error:receipt.error||null,receipt:receipt.request_id||'ona-mcp-'+desired};
}
function workerResult(){
  try{const detail=reconcileMcp();return {ok:detail.ok,exitCode:detail.ok?0:1,error:detail.ok?null:detail.error||'convergence_failed',detail};}
  catch(e){return {ok:false,exitCode:1,error:'convergence_failed',detail:String(e.message).split('\n')[0].slice(0,500)};}
}
export async function runScheduledHeartbeat(){
  try{const {stdout}=await promisify(execFile)(process.execPath,[fileURLToPath(import.meta.url)],{env:workerEnv(),timeout:420000,maxBuffer:1024*1024});return JSON.parse(stdout);}
  catch(e){try{return JSON.parse(String(e.stdout||''));}catch{return {ok:false,exitCode:1,error:'convergence_worker_interrupted'};}}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const r=workerResult();console.log(JSON.stringify(r));process.exitCode=r.ok?0:1;}
