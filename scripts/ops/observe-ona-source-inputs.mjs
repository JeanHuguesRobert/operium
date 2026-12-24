#!/usr/bin/env node
// Read-only Fracta2 diagnostic. No production admission is derived from it.
import {DatabaseSync} from 'node:sqlite';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {parseAllDocuments} from 'yaml';
import {verifyPreparedPnpmLock,verifyPreparedNpmLock} from './mainline-convergence.js';
import {projectPnpmConsumerLock} from '../../lib/ops/pnpm-consumer-closure.js';
import {resolveScriptPath} from '../../lib/node-agent/job-registry.js';
import {gitBlobReader,projectStaticSourceInputs,qualifyWorkspaceSourceLink,projectGitResourceSurface,compareGitResourceSurfaces,observeGitResourceWorktree} from '../../lib/ops/source-input-closure.js';
const root='/srv/cogentia/repos';
const repos=['cogentia','operium','inseme','Inox'];
const git=(repo,args)=>execFileSync('git',['-C',path.join(root,repo),...args],
 {encoding:'utf8',timeout:10000,env:{PATH:process.env.PATH,HOME:process.env.HOME,LC_ALL:'C',GIT_NO_REPLACE_OBJECTS:'1'}}).trim();
const revisions=Object.fromEntries(repos.map(repo=>[repo,git(repo,['rev-parse','HEAD'])]));
// Bounded diagnostic mode: compare the same candidate resource surface
// at two published commits without repeating the full static graph walk.
// The browser runtime pin is the existing declaration of its directory;
// graph workers additionally consume tools/inox-image. Package scope
// and dependency metadata are kept conservatively in the projection.
const args=process.argv.slice(2);
if(args.length){
 if(args.length!==2||args[0]!=='--compare-inox-from'||!/^[a-f0-9]{40}$/.test(args[1]))
  throw Error('usage: --compare-inox-from <commit SHA>');
 const read=gitBlobReader(root,revisions);
 const pin=JSON.parse(read('cogentia','browser-stdlib/inox-runtime.json').toString('utf8'));
 if(pin.repository!=='JeanHuguesRobert/Inox'||pin.directory!=='experiments/javascript-inox')
  throw Error('inox_resource_contract_unqualified');
 const paths=[pin.directory,'tools/inox-image','package.json','package-lock.json'];
 const before=projectGitResourceSurface(root,'Inox',args[1],paths);
 const after=projectGitResourceSurface(root,'Inox',revisions.Inox,paths);
 console.log(JSON.stringify({schema:'operium.ona-resource-observation/v1',
  consumer:'ona',candidate:true,before,after,comparison:compareGitResourceSurfaces(before,after),
  worktree:observeGitResourceWorktree(root,'Inox',revisions.Inox,paths),
  revision_heads_unchanged:repos.every(r=>git(r,['rev-parse','HEAD'])===revisions[r]),
  executionClosureQualified:false},null,2));
 process.exit(0);
}

const entries=new Map();
const add=(repo,file,origin)=>{
 const key=repo+'/'+file;
 const previous=entries.get(key);
 if(previous)previous.origins.push(origin);
 else entries.set(key,{repo,file,origins:[origin]});
};
// These are explicit diagnostic roots, not a proof that all dynamic roots
// have been enumerated. The four named imports include optional code paths.
add('operium','bin/operium-node-agent.js','daemon');
add('operium','lib/node-agent/mobile-diagnostic.js','mobile_job');
add('cogentia','scripts/lib/mcp-source-observation.js','startup_observation');
add('cogentia','scripts/ops/navigation-assistant-gateway.js','navigation_gateway');
add('cogentia','scripts/lib/commissioned-work-calendar-runtime.js','commissioned_wake');
const db=new DatabaseSync('/var/lib/cogentia/.ops/node_memory.sqlite',{readOnly:true});
const unknownJobs=[];
let jobs;
try{jobs=db.prepare('select job_id,kind,config_json from scheduled_jobs where enabled=1 order by job_id').all();}
finally{db.close();}
for(const job of jobs){
 if(job.kind==='ona.heartbeat')continue;
 if(job.kind!=='script'){unknownJobs.push({job_id:job.job_id,reason:'other_job_kind'});continue;}
 try{
  const c=JSON.parse(job.config_json);
  const resolved=resolveScriptPath(c.script,{HOME:process.env.HOME,OPERIUM_COGENTIA_ROOT:path.join(root,'cogentia')});
  if(!resolved)throw Error('unresolved_script');
  const rel=path.relative(root,fs.realpathSync(resolved)),slash=rel.indexOf('/');
  const repo=rel.slice(0,slash),file=rel.slice(slash+1);
  if(!repos.includes(repo)||!file)throw Error('outside_declared_repositories');
  add(repo,file,job.job_id);
 }catch{unknownJobs.push({job_id:job.job_id,reason:'unresolved_script_root'});}
}
const read=gitBlobReader(root,revisions),results=[],inputs=new Set(),modules=new Set(),frontiers=new Map(),links=new Map();
const lockCache=new Map();
function resolveWorkspace({repo,file,scopeFile,specifier}){
 if(repo!=='inseme'||!specifier.startsWith('@inseme/'))return null;
 const [scope,name,...parts]=specifier.split('/'),dependency=scope+'/'+name;
 const importer=path.posix.dirname(scopeFile);
 const callerBytes=read(repo,scopeFile),caller=JSON.parse(callerBytes);
 const repoRoot=path.join(root,repo);
 const committedLock=read(repo,'pnpm-lock.yaml');
 const installedPath=path.join(repoRoot,'node_modules/.pnpm/lock.yaml');
 if(!committedLock||fs.realpathSync(installedPath)!==installedPath)throw Error('lock_unqualified');
 const installedLock=fs.readFileSync(installedPath,'utf8');
 // Cache keyed by the exact installed and committed bytes, not just HEAD.
 let pair=lockCache.get(importer);
 if(!pair||pair.installedBytes!==installedLock){
  pair={installedBytes:installedLock,committed:projectPnpmConsumerLock(committedLock.toString('utf8'),[importer]),
    installed:projectPnpmConsumerLock(installedLock,[importer])};
  lockCache.set(importer,pair);
 }
 const edge=pair.committed.resolved.importers[importer]?.dependencies?.[dependency];
 if(!edge?.version?.startsWith('link:'))throw Error('link_unqualified');
 const directory=path.posix.normalize(path.posix.join(importer,edge.version.slice(5)));
 const targetFile=directory+'/package.json',targetBytes=read(repo,targetFile);
 if(!targetBytes)throw Error('manifest_missing');
 for(const [rel,bytes] of [[scopeFile,callerBytes],[targetFile,targetBytes]]){
  const absolute=path.join(repoRoot,rel);
  if(fs.realpathSync(absolute)!==absolute||!fs.readFileSync(absolute).equals(bytes))throw Error('manifest_drift');
 }
 const absoluteCaller=path.join(repoRoot,file);
 if(fs.realpathSync(absoluteCaller)!==absoluteCaller||!fs.readFileSync(absoluteCaller).equals(read(repo,file)))throw Error('caller_drift');
 const parent=pathToFileURL(absoluteCaller).href;
 // Require second-argument resolution support instead of silently
 // resolving relative to this observer's own location.
 if(import.meta.resolve('./package.json',parent)!==new URL('./package.json',parent).href)throw Error('parent_resolution_unavailable');
 const actual=fs.realpathSync(fileURLToPath(import.meta.resolve(specifier,parent)));
 const proof=qualifyWorkspaceSourceLink({caller,importer,dependency,subpath:parts.length?'./'+parts.join('/') : '.',
  committed:pair.committed,installed:pair.installed,target:{directory,manifest:JSON.parse(targetBytes)},
  observed:path.relative(repoRoot,actual)});
 const blob=read(repo,proof.file);
 if(blob&&!fs.readFileSync(actual).equals(blob))throw Error('target_drift');
 return proof;
}
for(const {repo,file,origins} of entries.values()){
 try{
  const proof=projectStaticSourceInputs({entries:[{repo,file}],revisions,read,resolveWorkspace});
  results.push({repo,file,origins,inputs:proof.inputs.length,frontiers:proof.frontiers.length});
  for(const item of proof.inputs){const key=item.repo+'/'+item.file;inputs.add(key);if(item.kind==='module')modules.add(key);}
  for(const link of proof.workspaceLinks)links.set(JSON.stringify(link),link);
  for(const frontier of proof.frontiers)frontiers.set(JSON.stringify(frontier),frontier);
 }catch(e){results.push({repo,file,origins,error:String(e.message).split('\n')[0].slice(0,100)});}
}
// External package identity evidence reuses the established lock checks.
// It neither attests installed file integrity against tarballs nor resolves
// all CJS/optional native imports. Leave these edges as execution frontiers.
const externalPackages=[];
for(const frontier of frontiers.values()){
 const {from,specifier}=frontier;
 const repo=from.split('/')[0];
 if(!((repo==='operium'&&specifier==='yaml')||(repo==='cogentia'&&specifier==='ws')))continue;
 try{
  const repoRoot=path.join(root,repo);
  const local=(rel)=>{const p=path.join(repoRoot,rel);
   if(fs.realpathSync(p)!==p)throw Error('unexpected_path');return fs.readFileSync(p);};
  const source=(rel)=>{const b=read(repo,rel);if(!b||!local(rel).equals(b))throw Error('source_drift');return b;};
  const manifest=JSON.parse(source('package.json'));
  const parent=pathToFileURL(path.join(root,from)).href;
  if(import.meta.resolve('./package.json',parent)!==new URL('./package.json',parent).href)throw Error('parent_resolution_unavailable');
  const packageRoot=fs.realpathSync(path.join(repoRoot,'node_modules',specifier));
  const file=fs.realpathSync(fileURLToPath(import.meta.resolve(specifier,parent)));
  if(!file.startsWith(packageRoot+'/'))throw Error('resolution_mismatch');
  const pkg=JSON.parse(fs.readFileSync(path.join(packageRoot,'package.json'),'utf8'));
  if(pkg.name!==specifier)throw Error('package_name_mismatch');
  let count,expected,integrity;
  if(repo==='operium'){
   const sourceLock=JSON.parse(source('package-lock.json')),installed=JSON.parse(local('node_modules/.package-lock.json'));
   count=verifyPreparedNpmLock(manifest,sourceLock,installed,name=>JSON.parse(local(name+'/package.json')).version);
   const pin=sourceLock.packages['node_modules/'+specifier];
   expected=pin.version;integrity=pin.integrity;
  }else{
   const canonical=source('pnpm-lock.yaml').toString('utf8');
   const installed=local('node_modules/.pnpm/lock.yaml').toString('utf8');
   const version=execFileSync('pnpm',['--version'],{cwd:repoRoot,encoding:'utf8',timeout:10000}).trim();
   if(manifest.packageManager!=='pnpm@'+version)throw Error('manager_mismatch');
   count=verifyPreparedPnpmLock(canonical,installed,version);
   const graph=parseAllDocuments(canonical).at(-1).toJS(),edge=graph.importers['.'].dependencies[specifier];
   if(edge.specifier!==manifest.dependencies[specifier])throw Error('manifest_lock_mismatch');
   expected=edge.version;integrity=graph.packages[specifier+'@'+expected]?.resolution?.integrity;
  }
  if(pkg.version!==expected||typeof integrity!=='string')throw Error('version_or_integrity_unknown');
  externalPackages.push({from,specifier,version:pkg.version,entry:path.relative(repoRoot,file),lockEntries:count,
   packageIdentityQualified:true,executionClosureQualified:false});
 }catch{externalPackages.push({from,specifier,packageIdentityQualified:false,reason:'package_resolution_unqualified'});}
}
const unchanged=repos.every(repo=>git(repo,['rev-parse','HEAD'])===revisions[repo]);
console.log(JSON.stringify({schema:'operium.ona-source-observation/v1',observed_at:new Date().toISOString(),
 revisions,revision_heads_unchanged:unchanged,active_jobs_observed:jobs.length,roots:results,
 unknownJobs,distinctStaticInputs:inputs.size,distinctModules:modules.size,staticFrontiers:[...frontiers.values()],workspaceLinks:[...links.values()],externalPackages,
 dynamicInputsQualified:false,executionClosureQualified:false},null,2));
