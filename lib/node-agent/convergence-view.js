/** Read-only projection of already enrolled convergence sources.
 * No update, remote shell, arbitrary file reads, credentials or raw logs.
 */
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,stat,readdir,open} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';

const states=new Set(['current','files_update_required','gateway_unavailable','awaiting_browser_connection','version_observation_unavailable','awaiting_reload_verification','downgrade_not_automatic','reload_mismatch_requires_reconciliation','bootstrap_required','deferred_busy','reload_requested','forward_repair_completed','source_sync_blocked','source_advanced','startup_observation_required','restart_required','dependency_preparation_required','observation_failed','verified','failed','run_in_progress','receipt_missing','awaiting_build','build_failed','artifact_unavailable','backend_not_current','publication_unverified','build_dispatch_unconfirmed','deferred_resources','deferred_compute','deferred_previews','deferred_source_advanced','deferred_interrupted']);
const version=v=>typeof v==='string'&&/^[0-9]{1,5}(?:\.[0-9]{1,5}){0,3}$/.test(v)?v:null;
const convergenceComponent=v=>typeof v==='string'&&/^[a-z0-9][a-z0-9._:-]{0,100}$/.test(v);
const revision=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v)?v:null;
const timestamp=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():null;

// A read-only frontier projection, not a second queue or claim authority.
export function readMaintenanceWakeBuffer(db,jobId){
 const row=db.prepare(`WITH settled AS (
   SELECT COALESCE(MAX(CAST(json_extract(envelope_json,'$.payload.through_seq') AS INTEGER)),0) AS frontier
   FROM cop_events WHERE kind='ona.job.wake.settled.v1'
     AND json_extract(envelope_json,'$.payload.job_id')=?
 )
 SELECT COUNT(*) AS pending,MIN(created_at) AS oldest_pending_at
 FROM cop_events,settled WHERE kind='ona.job.wake.v1' AND seq>frontier
   AND json_extract(envelope_json,'$.payload.job_id')=?`).get(jobId,jobId);
 return projectWakeBuffer(row);
}
function projectWakeBuffer(value){
 if(!Number.isSafeInteger(value?.pending)||value.pending<0)return null;
 const oldest=timestamp(value.oldest_pending_at);
 if(value.pending>0&&!oldest)return null;
 return {pending:value.pending,oldest_pending_at:value.pending>0?oldest:null};
}

export function projectConvergence(detail, {component,source,now=Date.now(),observedAt=null}){
 const at=timestamp(detail?.observed_at??observedAt);
 const fresh=at!==null&&now-Date.parse(at)>=0&&now-Date.parse(at)<=10*60*1000;
 const desired_revision=revision(detail?.desired_revision??detail?.desired);
 const installed_revision=revision(detail?.installed_revision);
 const active_revision=revision(detail?.active);
 const desired_version=version(detail?.desired_version);
 const installed_version=version(detail?.installed_version);
 const loaded_version=version(detail?.loaded_version);
 const state=states.has(detail?.state)?detail.state:'unconfirmed';
 const wake=source==='ona-job-journal'?projectWakeBuffer(detail?.wake_buffer):null;
 const matched=component==='mcp-cogentia'
  ? Boolean(desired_revision&&active_revision===desired_revision&&['current','verified'].includes(state)&&detail?.ok===true)
  : component==='jhn-frontend'
  ? Boolean(desired_revision&&active_revision&&installed_revision===active_revision&&(active_revision===desired_revision||detail?.source_compatible===true)&&['current','verified'].includes(state)&&detail?.ok===true&&detail?.public_verified===true)
  : source==='ona-job-journal'
  ? Boolean(desired_revision&&active_revision===desired_revision&&['current','verified'].includes(state)&&detail?.ok===true)
  : Boolean(desired_revision&&installed_revision===desired_revision&&desired_version&&installed_version===desired_version&&loaded_version===desired_version&&state==='current'&&detail?.converged===true);
 return {component,source,observed_at:at,fresh,state:wake?.pending>0&&['current','verified'].includes(state)?'pending_wake':!at?'unconfirmed':!fresh?'stale':state,
  last_state:state,converged:fresh&&state!=='deferred_busy'&&!(wake?.pending>0)?matched:null,...(wake?{wake_buffer:wake}:{}),desired_revision,installed_revision,active_revision,desired_version,installed_version,loaded_version,...(detail?.runtime_mode==='living_code'?{runtime_mode:'living_code'}:{}),...(typeof detail?.recovery_exhausted==='boolean'?{recovery_exhausted:detail.recovery_exhausted}:{}),...(component==='jhn-frontend'?{public_verified:detail?.public_verified===true,source_compatible:detail?.source_compatible===true}:{})};
}
const collectionStates=new Set(['current','verified','already_observed','busy','preparation_present','blocked','collection_failed','attention_required','observation_failed','deferred_busy','deferred_interrupted','reconciled_interrupted','not_observed']);
const count=v=>Number.isSafeInteger(v)&&v>=0?v:null;
const bytes=v=>Number.isSafeInteger(v)?v:null;
export function projectCollection(value,now=Date.now()){
 if(value?.schema!=='operium.mcp-collection-view.v1')return null;
 const at=timestamp(value.observed_at);
 const fresh=at!==null&&now>=Date.parse(at)&&now-Date.parse(at)<=600000&&value.fresh!==false;
 const state=collectionStates.has(value.last_state??value.state)?(value.last_state??value.state):'not_observed';
 return {schema:value.schema,observed_at:at,fresh,state:!at?'unconfirmed':!fresh?'stale':state,last_state:state,
  complete:fresh&&value.complete===true&&['current','verified','already_observed'].includes(state)?true:fresh&&value.complete===false?false:null,
  active_revision:revision(value.active_revision),remaining:count(value.remaining),unqualified:count(value.unqualified),
  last_batch_at:timestamp(value.last_batch_at),last_batch_removed:count(value.last_batch_removed),
  last_batch_reclaimed_bytes:bytes(value.last_batch_reclaimed_bytes),
  verified_batches:count(value.verified_batches),verified_removed:count(value.verified_removed),
  verified_reclaimed_bytes:bytes(value.verified_reclaimed_bytes),history_partial:value.history_partial!==false};
}
export function summarizeCollection({latest,history,remaining,historyPartial=false,jobDetail,jobAt},now=Date.now()){
 const active=revision(jobDetail?.active),attempt=jobDetail?.collection;
 const state=jobDetail?.state==='deferred_busy'?'deferred_busy':attempt?.state??'not_observed';
 const matching=active&&active===latest?.active&&latest?.ok===true;
 const completed=matching&&attempt?.ok===true&&attempt?.complete===true&&latest.complete===true;
 const valid=history.filter(h=>h?.event==='verified'&&count(h.removed)!==null&&h.removed>0&&h.removed<=16&&bytes(h.reclaimed_bytes)!==null&&['8765','8791','8794','8796'].every(p=>h.health_after?.[p]===true));
 const last=valid.at(-1);
 return projectCollection({schema:'operium.mcp-collection-view.v1',observed_at:jobAt,state,
  complete:completed?true:matching&&attempt?.ok===true&&latest.complete===false?false:null,
  active_revision:active,remaining,unqualified:matching?count(latest.unqualified):null,
  last_batch_at:last?.observed_at,last_batch_removed:last?.removed,last_batch_reclaimed_bytes:last?.reclaimed_bytes,
  verified_batches:valid.length,verified_removed:valid.reduce((a,h)=>a+h.removed,0),
  verified_reclaimed_bytes:valid.reduce((a,h)=>a+h.reclaimed_bytes,0),history_partial:historyPartial||valid.length!==history.length},now);
}
const maintenance='/srv/cogentia/state/maintenance';
const releases='/srv/cogentia/releases/mcp-cogentia';
let collectionCache=null,collectionPending=null;
async function boundedFile(file,limit){
 const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
  const s=await handle.stat();
  if(!s.isFile()||s.size>limit)throw Error('receipt_size');
  const data=await handle.readFile('utf8');
  if(Buffer.byteLength(data)>limit)throw Error('receipt_size');
  return {data,at:s.mtime.toISOString()};
 }finally{await handle.close();}
}
async function readCollectionEvidence(){
 if(collectionCache&&Date.now()-collectionCache.at<15000)return collectionCache.value;
 if(collectionPending)return collectionPending;
 collectionPending=(async()=>{
  const names=(await readdir(maintenance,{withFileTypes:true})).filter(f=>f.isFile()&&/^mcp-gc-[0-9]{8}T[0-9]{6}Z-[0-9]+\.jsonl$/.test(f.name)).map(f=>f.name).sort();
  let historyPartial=names.length>128,history=[];
  const selected=names.slice(-128);
  for(let i=0;i<selected.length;i+=8){
   const rows=await Promise.all(selected.slice(i,i+8).map(async name=>{
    try{const {data,at}=await boundedFile(path.join(maintenance,name),262144);return {...JSON.parse(data.trim().split('\n').at(-1)),observed_at:at};}
    catch{return null;}
   }));
   if(rows.some(r=>!r))historyPartial=true;
   history.push(...rows.filter(Boolean));
  }
  let latest=null;try{latest=JSON.parse((await boundedFile(path.join(maintenance,'mcp-gc-latest.json'),32768)).data);}catch{}
  const remaining=(await readdir(releases,{withFileTypes:true})).filter(f=>f.isDirectory()&&revision(f.name)).length;
  const value={latest,history,remaining,historyPartial};
  collectionCache={at:Date.now(),value};return value;
 })();
 try{return await collectionPending;}finally{collectionPending=null;}
}
export function projectPeerConvergence(value,now=Date.now()){
 if(value?.schema!=='operium.node.convergence.v1'||!Array.isArray(value.items))return null;
 const items=value.items.slice(0,32).filter(c=>c&&
  (c.source==='ona-job-journal'?convergenceComponent(c.component):
   c.component==='navigation-extension'&&['systemd-journal','windows-owner-receipt'].includes(c.source)))
  .map(c=>projectConvergence({...c,state:c.last_state??c.state,active:c.active_revision,
   ok:c.converged===true},{component:c.component,source:c.source,now:now??Date.now()}));
 return {schema:value.schema,items,...(value.collection?{collection:projectCollection(value.collection,now)}:{})};
}
export function latestReceipt(lines){
 let last=null;
 for(const line of lines.split(/\r?\n/)){
  try{const x=JSON.parse(line);if(x.event==='operium.convergence.observed.v1'&&x.detail&&typeof x.detail==='object')last=x.detail;}catch{}
 }
 return last;
}
// A receipt is evidence of its own invocation, never of the next one.
export function latestSystemdObservation(lines){
 const unit='navigation-extension-convergence-jhn.service';
 const started='7d4958e842da4a758f6c1cdc7b36dcc5';
 const finished='39f53479d3a045ac8e11786248231fbf';
 let run=null;
 for(const line of lines.split(/\r?\n/)){
  let r;try{r=JSON.parse(line);}catch{continue;}
  const ms=Number(r.__REALTIME_TIMESTAMP)/1000;
  if(!Number.isFinite(ms)||ms<=0)continue;
  const at=new Date(ms).toISOString();
  if(r.UNIT===unit&&r.MESSAGE_ID===started&&r.INVOCATION_ID){
   run={id:r.INVOCATION_ID,detail:null,state:'run_in_progress',at};continue;
  }
  if(!run)continue;
  if(r._SYSTEMD_INVOCATION_ID===run.id&&typeof r.MESSAGE==='string'){
   const detail=latestReceipt(r.MESSAGE);
   if(detail)run.detail=detail;
  }
  if(r.UNIT===unit&&r.INVOCATION_ID===run.id&&r.JOB_RESULT){
   run.state=r.JOB_RESULT==='done'&&r.MESSAGE_ID===finished?'done':'failed';run.at=at;
  }
 }
 if(!run)return null;
 if(run.state==='done'&&run.detail)return run.detail;
 return {state:run.state==='done'?'receipt_missing':run.state,observed_at:run.at,converged:false};
}
export function correlateWindowsReceipt(detail,task){
 const at=timestamp(task?.last_run_at);
 if(!at)return null;
 if(task.running===true)return {state:'run_in_progress',observed_at:at};
 if(task.result!==0)return {state:'failed',observed_at:at};
 const receiptAt=timestamp(detail?.observed_at);
 if(!receiptAt||Date.parse(receiptAt)<Date.parse(at)-1000)return {state:'receipt_missing',observed_at:at};
 return detail;
}
export async function readNodeConvergence(config,db,{now,readOwnerReceipt=readEnrolledOwnerReceipt,readCollection=readCollectionEvidence}={}){
 const hostname=String(config.hostname||'').toLowerCase(),items=[];
 let collection=null;
 // These are the two installations actually enrolled in #87/#349, not
 // inferred browser instances or filesystem discovery. Other nodes have
 // no declared owner receipt yet.
 const source=hostname==='fracta2'?'systemd-journal':hostname==='i7-thinkpad-jhr'?'windows-owner-receipt':null;
 if(source){
  let detail=null;
  try{detail=await readOwnerReceipt(source);}catch{}
  items.push(projectConvergence(detail,{component:'navigation-extension',source,now:now??Date.now()}));
 }
 // The enrolled job catalogue, not a hardcoded list of adapters, determines
 // which journal receipts are projected. A start without a matching finish
 // proves neither a running process nor a completed external effect.
 const jobs=db.prepare("SELECT job_id,last_run_at,last_ok,config_json FROM scheduled_jobs WHERE enabled = 1 AND job_id LIKE 'convergence:%' ORDER BY job_id").all();
 for(const job of jobs){
  const id=job.job_id,component=id.slice('convergence:'.length);
  if(!convergenceComponent(component))continue;
  const row=db.prepare("SELECT kind,detail_json,logged_at FROM event_log WHERE kind IN ('ona.job.started','ona.job.completed') AND json_valid(detail_json) AND json_extract(detail_json,'$.job_id')=? ORDER BY rowid DESC LIMIT 1").get(id);
  let detail=null;
  if(row?.kind==='ona.job.started')detail={state:'receipt_missing',observed_at:row.logged_at};
  else if(job.last_run_at&&(!row||Date.parse(row.logged_at)<Date.parse(job.last_run_at)))detail={state:job.last_ok===0?'failed':'receipt_missing',observed_at:job.last_run_at};
  else try{
   const r=JSON.parse(row?.detail_json);
   if(r?.detail&&r.ok===(job.last_ok===1))detail={...r.detail,ok:r.ok===true};
   else if(job.last_ok===0)detail={state:'failed',observed_at:job.last_run_at};
  }catch{if(job.last_ok===0)detail={state:'failed',observed_at:job.last_run_at};}
  let wakes=component==='mcp-cogentia';
  try{wakes=wakes||JSON.parse(job.config_json||'{}').settle_wakes===true;}catch{}
  if(wakes){const wake=readMaintenanceWakeBuffer(db,id);if(wake)detail={...detail,wake_buffer:wake};}
  items.push(projectConvergence(detail,{component,source:'ona-job-journal',now:now??Date.now(),observedAt:row?.logged_at}));
  if(component==='mcp-cogentia'&&hostname==='fracta2'){
   // Consent is a separate deployed process observed by the same worker.
   // MCP success is not consent success; only the latest invocation's
   // nested receipt can establish convergence. A newer pending wake also
   // invalidates both observations until that invocation is reconciled.
   const consent=detail?.consent;
   const consentDetail=consent&&typeof consent==='object'&&timestamp(consent.observed_at)
    ?{...consent,wake_buffer:detail?.wake_buffer}
    :{state:detail?.state==='deferred_busy'?'deferred_busy':'receipt_missing',observed_at:detail?.observed_at??row?.logged_at};
   items.push(projectConvergence(consentDetail,{component:'cogentia-jhn-consent',source:'ona-job-journal',now:now??Date.now()}));
   try{collection=summarizeCollection({...await readCollection(),jobDetail:detail,jobAt:job.last_run_at},now??Date.now());}
   catch{collection=projectCollection({schema:'operium.mcp-collection-view.v1',state:'observation_failed',observed_at:new Date(now??Date.now()).toISOString()},now??Date.now());}
  }
 }
 return {schema:'operium.node.convergence.v1',items,...(collection?{collection}:{})};
}
let windowsPending=null;
async function readEnrolledOwnerReceipt(source){
 if(source==='systemd-journal'){
  if(process.platform!=='linux')return null;
  const {stdout}=await promisify(execFile)('journalctl',['-u','navigation-extension-convergence-jhn.service','-n','60','--no-pager','-o','json'],{timeout:1200,maxBuffer:128*1024});
  return latestSystemdObservation(stdout);
 }
 if(source==='windows-owner-receipt'&&process.platform==='win32'){
  const file='C:/Users/admin/AppData/Local/Cogentia/navigation-convergence-latest.json';
  if(windowsPending)return windowsPending;
  windowsPending=(async()=>{
   let detail=null;
   // Read the scheduler first: a previous receipt cannot masquerade as
   // the outcome of an invocation that just started.
   const command="$ErrorActionPreference='Stop'; $s=New-Object -ComObject Schedule.Service; $s.Connect(); $t=$s.GetFolder('\\').GetTask('CogentiaNavigationExtensionConvergence'); [pscustomobject]@{last_run_at=$t.LastRunTime.ToUniversalTime().ToString('o');result=$t.LastTaskResult;running=([int]$t.State -eq 4)} | ConvertTo-Json -Compress";
   const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{timeout:2500,maxBuffer:16384,windowsHide:true});
   try{if((await stat(file)).size<=32768)detail=latestReceipt(await readFile(file,'utf8'));}catch{}
   return correlateWindowsReceipt(detail,JSON.parse(stdout));
  })();
  try{return await windowsPending;}finally{windowsPending=null;}
 }
 return null;
}
