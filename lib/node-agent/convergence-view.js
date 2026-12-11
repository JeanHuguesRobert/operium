/** Read-only projection of already enrolled convergence sources.
 * No update, remote shell, arbitrary file reads, credentials or raw logs.
 */
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,stat} from 'node:fs/promises';

const states=new Set(['current','files_update_required','gateway_unavailable','awaiting_browser_connection','version_observation_unavailable','awaiting_reload_verification','downgrade_not_automatic','reload_mismatch_requires_reconciliation','bootstrap_required','deferred_busy','reload_requested','forward_repair_completed','source_sync_blocked','source_advanced','observation_failed','verified','failed']);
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
   ok:c.converged===true},{component:c.component,source:c.source,now}));
 return {schema:value.schema,items};
}
export function latestReceipt(lines){
 let last=null;
 for(const line of lines.split(/\r?\n/)){
  try{const x=JSON.parse(line);if(x.event==='operium.convergence.observed.v1'&&x.detail&&typeof x.detail==='object')last=x.detail;}catch{}
 }
 return last;
}
export async function readNodeConvergence(config,db,{now=Date.now(),readOwnerReceipt=readEnrolledOwnerReceipt}={}){
 const hostname=String(config.hostname||'').toLowerCase(),items=[];
 // These are the two installations actually enrolled in #87/#349, not
 // inferred browser instances or filesystem discovery. Other nodes have
 // no declared owner receipt yet.
 const source=hostname==='fracta2'?'systemd-journal':hostname==='i7-thinkpad-jhr'?'windows-owner-receipt':null;
 if(source){
  let detail=null;
  try{detail=await readOwnerReceipt(source);}catch{}
  items.push(projectConvergence(detail,{component:'navigation-extension',source,now}));
 }
 // Existing ONA job journal, no separate convergence database.
 const job=db.prepare("SELECT last_run_at,last_ok FROM scheduled_jobs WHERE job_id = ? AND enabled = 1").get('convergence:mcp-cogentia');
 if(job){
  const row=db.prepare("SELECT detail_json,logged_at FROM event_log WHERE kind='ona.job.completed' AND json_valid(detail_json) AND json_extract(detail_json,'$.job_id')=? ORDER BY rowid DESC LIMIT 1").get('convergence:mcp-cogentia');
  let detail=null;
  try{const r=JSON.parse(row?.detail_json); if(r.ok===true&&job.last_ok===1)detail=r.detail;else detail={state:'failed'};}catch{}
  items.push(projectConvergence(detail,{component:'mcp-cogentia',source:'ona-job-journal',now,observedAt:row?.logged_at}));
 }
 return {schema:'operium.node.convergence.v1',items};
}
async function readEnrolledOwnerReceipt(source){
 if(source==='systemd-journal'){
  if(process.platform!=='linux')return null;
  const {stdout}=await promisify(execFile)('journalctl',['-u','navigation-extension-convergence-jhn.service','-n','40','--no-pager','-o','cat'],{timeout:1200,maxBuffer:128*1024});
  return latestReceipt(stdout);
 }
 if(source==='windows-owner-receipt'&&process.platform==='win32'){
  const file='C:/Users/admin/AppData/Local/Cogentia/navigation-convergence-latest.json';
  if((await stat(file)).size>32768)return null;
  return latestReceipt(await readFile(file,'utf8'));
 }
 return null;
}
