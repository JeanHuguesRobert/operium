#!/usr/bin/env node
// Read-only Fracta2 diagnostic. No production admission is derived from it.
import {DatabaseSync} from 'node:sqlite';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {resolveScriptPath} from '../../lib/node-agent/job-registry.js';
import {gitBlobReader,projectStaticSourceInputs} from '../../lib/ops/source-input-closure.js';
const root='/srv/cogentia/repos';
const repos=['cogentia','operium','inseme','Inox'];
const git=(repo,args)=>execFileSync('git',['-C',path.join(root,repo),...args],
 {encoding:'utf8',timeout:10000,env:{PATH:process.env.PATH,HOME:process.env.HOME,LC_ALL:'C',GIT_NO_REPLACE_OBJECTS:'1'}}).trim();
const revisions=Object.fromEntries(repos.map(repo=>[repo,git(repo,['rev-parse','HEAD'])]));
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
const read=gitBlobReader(root,revisions),results=[],inputs=new Set(),modules=new Set(),frontiers=new Map();
for(const {repo,file,origins} of entries.values()){
 try{
  const proof=projectStaticSourceInputs({entries:[{repo,file}],revisions,read});
  results.push({repo,file,origins,inputs:proof.inputs.length,frontiers:proof.frontiers.length});
  for(const item of proof.inputs){const key=item.repo+'/'+item.file;inputs.add(key);if(item.kind==='module')modules.add(key);}
  for(const frontier of proof.frontiers)frontiers.set(JSON.stringify(frontier),frontier);
 }catch(e){results.push({repo,file,origins,error:String(e.message).split('\n')[0].slice(0,100)});}
}
const unchanged=repos.every(repo=>git(repo,['rev-parse','HEAD'])===revisions[repo]);
console.log(JSON.stringify({schema:'operium.ona-source-observation/v1',observed_at:new Date().toISOString(),
 revisions,revision_heads_unchanged:unchanged,active_jobs_observed:jobs.length,roots:results,
 unknownJobs,distinctStaticInputs:inputs.size,distinctModules:modules.size,staticFrontiers:[...frontiers.values()],
 dynamicInputsQualified:false,executionClosureQualified:false},null,2));
