// Operium #21: ONA adapter for the existing Cogentia fetch-only replication.
// No new storage or scheduler. Private per-repo receipts stay on the owner node.
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expandHome } from '../../lib/paths.js';
import { observeStorage } from '../../lib/node-agent/storage-health.js';

const exec = promisify(execFile);
const failed = error => ({ok:false,exitCode:1,error});
export async function runScheduledHeartbeat({env=process.env,args=[]}={}) {
  if(args.length!==2 || !args.every(x=>typeof x==='string' && x.trim()))return failed('backup_arguments_invalid');
  const [root,receipt]=args.map(expandHome);
  if(![root,receipt].every(path.isAbsolute))return failed('backup_paths_not_absolute');
  // Use the canonical workspace, not a possibly older MCP/ONA release sibling.
  const runner=path.join(root,'cogentia','scripts','ops','git-sync-clean-repos.js');
  const storage=observeStorage({env:{...env,ONA_STORAGE_PATH:root}});
  if(!storage.available || storage.pressure==='critical')return failed('backup_storage_unavailable_or_critical');
  const started=Date.now();
  let exitCode=0;
  try {
    await exec(process.execPath,[runner,'--root',root,'--fetch-only','--apply','--receipt',receipt,'--json'],{
      env,windowsHide:true,timeout:300_000,maxBuffer:4*1024*1024,
    });
  }catch(e){exitCode=Number.isInteger(e.code)?e.code:1;}
  // Never publish stdout/stderr, paths or private repository names in ONA status.
  let r;
  try{r=JSON.parse(await fs.readFile(receipt,'utf8'));}catch{return failed('backup_receipt_unavailable');}
  const at=Date.parse(r.checked_at);
  if(r.schema!=='cogentia.repo_sync_receipt.v1'||r.apply!==true||r.fetch_only!==true||
    path.resolve(r.root||'')!==path.resolve(root)||!Number.isFinite(at)||at<started||at>Date.now()+1000)
    return failed('backup_receipt_not_fresh');
  const inspected=r.replication?.inspected,fetched=r.replication?.fetched,blocked=r.health?.blocked_count;
  if(![inspected,fetched,blocked].every(Number.isSafeInteger)||inspected<=0||fetched<0||fetched>inspected||blocked<0)
    return failed('backup_receipt_invalid');
  const ok=exitCode===0&&blocked===0&&fetched>0;
  return {ok,exitCode:ok?0:1,error:ok?null:'backup_replication_incomplete',
    detail:{checked_at:r.checked_at,inspected,fetched,blocked}};
}
