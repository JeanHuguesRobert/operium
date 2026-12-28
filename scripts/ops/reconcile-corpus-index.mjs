/** Reuse the canonical incremental index writer; the vector projection is
 * a subsequent ONA target. A local-source receipt is not a remote pin.
 * The resident scheduler only observes, dispatches and journals.
 */
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {statfsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {observeHomeostasis} from '../../lib/node-agent/homeostasis.js';
const root='/srv/cogentia/repos/cogentia';
const data='/var/lib/cogentia';
const registry='/srv/cogentia/repos/JeanHuguesRobert/.cogentia.json';
const run=promisify(execFile);
const env=()=>({...Object.fromEntries(['PATH','HOME','USER','LOGNAME','LANG','LC_ALL'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])),
 COGENTIA_REGISTRY:registry,COGENTIA_DATA_DIR:data});
const defer=(reason,extra={})=>({ok:true,detail:{ok:true,state:'deferred',reason,...extra}});
const sha256=/^[0-9a-f]{64}$/;
export function documentReceipt(update,status){
 if(update?.ok!==true||status?.ok!==true||status.built!==true||
    update.mode!=='update'||status.mode!=='update'||
    !['local_worktrees','published_git'].includes(update.source_scope)||status.source_scope!==update.source_scope||
    !sha256.test(update.source_observation_hash||'')||update.source_observation_hash!==status.source_observation_hash||
    !sha256.test(update.index_hash||'')||update.index_hash!==status.index_hash||
    update.updated_at!==status.updated_at||update.documents!==status.documents||update.chunks!==status.chunks||
    update.searchable_public!==status.searchable_public||
    !Number.isSafeInteger(update.source_repo_count)||update.source_repo_count<1||
    update.source_repo_count!==status.source_repo_count||
    update.source_cached_drift!==status.source_cached_drift||update.source_cached_unknown!==status.source_cached_unknown)
   return {ok:false,error:'document_index_receipt_unverified'};
 return {ok:true,detail:{ok:true,state:status.source_scope==='published_git'?'published_verified':'local_verified',scope:status.source_scope,
   index_hash:status.index_hash,source_observation_hash:status.source_observation_hash,updated_at:status.updated_at,
   source_repo_count:status.source_repo_count,cached_drift:status.source_cached_drift,cached_unknown:status.source_cached_unknown,
   documents:status.documents,chunks:status.chunks,searchable_public:status.searchable_public,partial:status.partial,
   boundary_count:update.boundary_count,embedding_retention:update.embedding_retention,
   vector_cache_status:status.vector_cache?.status}};
}
export async function runScheduledHeartbeat({args=[],observe=observeHomeostasis,statfs=statfsSync,exec=run}={}){
 if(args.length)return {ok:false,error:'unexpected_document_reconciliation_args'};
 const h=observe();
 if(h.state!=='normal'||(h.available_bytes??0)<512*1024**2)return defer('resources');
 try{
  const fs=statfs(data);
  if(fs.bavail*fs.bsize<1024**3)return defer('disk_headroom');
  const cli=async (sub,flags=[],timeout=110000)=>JSON.parse((await exec('/usr/bin/nice',
    ['-n','10',process.execPath,root+'/scripts/cogentia.js','index',sub,...flags,'--json'],
    {cwd:root,env:env(),timeout,maxBuffer:8*1024*1024})).stdout);
  const updated=await cli('update',['--reconcile']);
  if(updated.code==='index_source_deferred')return defer(updated.source?.reason||'source_unavailable',{repo:updated.source?.repo});
  if(updated.ok!==true&&updated.error==='index_source_changed_during_update')return defer('source_changed_during_update');
  if(updated.ok!==true)return {ok:false,error:'document_index_update_failed',detail:{ok:false,code:updated.code||'unknown'}};
  const verified=await cli('status',[],10000);
  const receipt=documentReceipt(updated,verified);
  if(!receipt.ok)return receipt;
  // A read-only backlog check and coalesced signal, never an inference or
  // credential delegation. A failed signal does not undo a verified index.
  try{
   const wake=JSON.parse((await exec(process.execPath,[root+'/scripts/lib/corpus-sleep-cycle/embedding-wake.mjs'],
    {cwd:root,env:env(),timeout:10000,maxBuffer:16384})).stdout);
   receipt.detail.embedding_wake=wake.ok===true&&['not_enrolled','current','coalesced','requested'].includes(wake.state)
     ?{ok:true,state:wake.state}:{ok:false,state:'deferred'};
  }catch{receipt.detail.embedding_wake={ok:false,state:'deferred'};}
  return receipt;
 }catch(e){return {ok:false,error:'document_index_reconciliation_failed',detail:{ok:false,code:e.code||'worker_error'}}}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const r=await runScheduledHeartbeat({args:process.argv.slice(2)});console.log(JSON.stringify(r));process.exitCode=r.ok?0:1;
}
