/** Read-only projection of already enrolled convergence sources.
 * No update, remote shell, arbitrary file reads, credentials or raw logs.
 */
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,stat} from 'node:fs/promises';

const states=new Set(['current','files_update_required','gateway_unavailable','awaiting_browser_connection','version_observation_unavailable','awaiting_reload_verification','downgrade_not_automatic','reload_mismatch_requires_reconciliation','bootstrap_required','deferred_busy','reload_requested','forward_repair_completed','source_sync_blocked','source_advanced','observation_failed','verified','failed','run_in_progress','receipt_missing']);
const version=v=>typeof v==='string'&&/^[0-9]{1,5}(?:\.[0-9]{1,5}){0,3}$/.test(v)?v:null;
const revision=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v)?v:null;
const timestamp=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():null;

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
 const matched=component==='mcp-cogentia'
  ? Boolean(desired_revision&&active_revision===desired_revision&&['current','verified'].includes(state)&&detail?.ok===true)
  : Boolean(desired_revision&&installed_revision===desired_revision&&desired_version&&installed_version===desired_version&&loaded_version===desired_version&&state==='current'&&detail?.converged===true);
 return {component,source,observed_at:at,fresh,state:!at?'unconfirmed':!fresh?'stale':state,
  last_state:state,converged:fresh?matched:null,desired_revision,installed_revision,active_revision,desired_version,installed_version,loaded_version};
}
export function projectPeerConvergence(value,now=Date.now()){
 if(value?.schema!=='operium.node.convergence.v1'||!Array.isArray(value.items))return null;
 const items=value.items.slice(0,32).filter(c=>c&&
  ['navigation-extension','mcp-cogentia'].includes(c.component)&&
  ['systemd-journal','windows-owner-receipt','ona-job-journal'].includes(c.source))
  .map(c=>projectConvergence({...c,state:c.last_state??c.state,active:c.active_revision,
   ok:c.converged===true},{component:c.component,source:c.source,now:now??Date.now()}));
 return {schema:value.schema,items};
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
export async function readNodeConvergence(config,db,{now,readOwnerReceipt=readEnrolledOwnerReceipt}={}){
 const hostname=String(config.hostname||'').toLowerCase(),items=[];
 // These are the two installations actually enrolled in #87/#349, not
 // inferred browser instances or filesystem discovery. Other nodes have
 // no declared owner receipt yet.
 const source=hostname==='fracta2'?'systemd-journal':hostname==='i7-thinkpad-jhr'?'windows-owner-receipt':null;
 if(source){
  let detail=null;
  try{detail=await readOwnerReceipt(source);}catch{}
  items.push(projectConvergence(detail,{component:'navigation-extension',source,now:now??Date.now()}));
 }
 // Existing ONA job journal, no separate convergence database.
 const job=db.prepare("SELECT last_run_at,last_ok FROM scheduled_jobs WHERE job_id = ? AND enabled = 1").get('convergence:mcp-cogentia');
 if(job){
  const row=db.prepare("SELECT detail_json,logged_at FROM event_log WHERE kind='ona.job.completed' AND json_valid(detail_json) AND json_extract(detail_json,'$.job_id')=? ORDER BY rowid DESC LIMIT 1").get('convergence:mcp-cogentia');
  let detail=null;
  if(job.last_ok===0)detail={state:'failed',observed_at:job.last_run_at};
  else if(job.last_run_at&&(!row||Date.parse(row.logged_at)<Date.parse(job.last_run_at)))detail={state:'receipt_missing',observed_at:job.last_run_at};
  else try{const r=JSON.parse(row?.detail_json);if(r.ok===true&&job.last_ok===1)detail=r.detail;}catch{}
  items.push(projectConvergence(detail,{component:'mcp-cogentia',source:'ona-job-journal',now:now??Date.now(),observedAt:row?.logged_at}));
 }
 return {schema:'operium.node.convergence.v1',items};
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
