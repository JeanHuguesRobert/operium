/** Existing ONA convergence job for a disposable SQLite projection. No
 * indexing, inference, provider credentials or service authority. The
 * Cogentia builder observes its source generation and skips current spaces.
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
const defer=reason=>({ok:true,detail:{ok:true,state:'deferred',reason}});
export async function runScheduledHeartbeat({args=[],observe=observeHomeostasis,statfs=statfsSync,exec=run}={}){
 if(args.length)return {ok:false,error:'unexpected_vector_reconciliation_args'};
 const h=observe();
 if(h.state!=='normal'||(h.available_bytes??0)<512*1024**2)return defer('resources');
 try{
  const fs=statfs(data);
  if(fs.bavail*fs.bsize<1024**3)return defer('disk_headroom');
  const cli=async sub=>JSON.parse((await exec('/usr/bin/nice',['-n','10',process.execPath,root+'/scripts/cogentia.js','embeddings',sub,'--json'],
    {cwd:root,env:env(),timeout:75000,maxBuffer:512*1024})).stdout);
  const built=await cli('vec-rebuild');
  if(built.ok!==true||built.qualified_for_search!==true)return {ok:false,error:built.error||'vector_projection_unqualified'};
  const verified=await cli('vec-status');
  if(verified.qualified_for_search!==true||verified.generation!==built.generation)return defer('source_changed');
  return {ok:true,detail:{ok:true,state:built.rebuilt?.length?'rebuilt':'current',generation:verified.generation,
    spaces:verified.indexes.map(({provider,model_name,dimensions,policy,row_count,status})=>({provider,model_name,dimensions,policy,row_count,status}))}};
 }catch(e){return {ok:false,error:'vector_reconciliation_failed',detail:{ok:false,error:String(e.message).split('\n')[0].slice(0,200)}}}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const r=await runScheduledHeartbeat({args:process.argv.slice(2)});console.log(JSON.stringify(r));process.exitCode=r.ok?0:1;
}
