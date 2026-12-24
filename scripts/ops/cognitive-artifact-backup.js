// Operium #21: ONA schedule adapter. Capture and forwarding are independent.
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { expandHome } from '../../lib/paths.js';
import { observeStorage } from '../../lib/node-agent/storage-health.js';
const exec=promisify(execFile);
const fail=error=>({ok:false,exitCode:1,error});
export async function runScheduledHeartbeat({env=process.env,args=[]}={}){
  const [mode,repoRootRaw,rootRaw,peersJson]=args;
  if(!['capture','forward'].includes(mode)||typeof repoRootRaw!=='string'||typeof rootRaw!=='string')return fail('artifact_backup_arguments_invalid');
  const repoRoot=expandHome(repoRootRaw),root=expandHome(rootRaw);
  if(![repoRoot,root].every(path.isAbsolute))return fail('artifact_backup_paths_invalid');
  try{
    const storage=observeStorage({env:{...env,ONA_STORAGE_PATH:root}});
    if(!storage.available||(mode==='capture'&&storage.pressure==='critical'))return fail('artifact_backup_storage_unavailable');
    const scripts=path.join(repoRoot,'operium/scripts/ops');
    if(mode==='capture'){
      const {stdout}=await exec('python3',['-B',path.join(scripts,'github-issue-backup.py'),'--root',root,'--registry',path.join(repoRoot,'JeanHuguesRobert/.cogentia.json')],{env,timeout:300000,maxBuffer:1024*1024});
      const r=JSON.parse(stdout);if(r.failed!==0||!Number.isSafeInteger(r.repositories)||r.repositories<1||!Number.isSafeInteger(r.issues)||r.issues<1||!/^[a-f0-9]{64}$/.test(r.manifest))return fail('artifact_capture_receipt_invalid');
      return {ok:true,exitCode:0,detail:{repositories:r.repositories,issues:r.issues,comments:r.comments,failed:r.failed}};
    }
    const peers=JSON.parse(peersJson||'[]');if(!Array.isArray(peers)||peers.length<1||peers.length>8||new Set(peers.map(p=>p.host)).size!==peers.length)return fail('artifact_replica_peers_invalid');
    const {forward}=await import(pathToFileURL(path.join(scripts,'artifact-replica.mjs')).href);
    const r=await forward(root,repoRoot,peers);
    return {ok:r.ok,exitCode:r.ok?0:1,error:r.ok?null:'artifact_replication_incomplete',detail:{peers:r.peers,verified:r.verified,failed:r.failed,transferred:r.transferred,bytes:r.bytes,objects:r.objects,refs:r.refs,failures:r.failures}};
  }catch{return fail('artifact_backup_failed');}
}
