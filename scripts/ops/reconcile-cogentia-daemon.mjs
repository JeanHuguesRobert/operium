// ONA's resident ESM cache must not select an old convergence entrypoint.
// This fixed script reuses the mainline worker in a fresh ordinary process.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath,pathToFileURL} from 'node:url';
export async function runScheduledHeartbeat({execute=promisify(execFile)}={}){
 const env=Object.fromEntries(['PATH','HOME','USER','LOGNAME','LANG','LC_ALL','TMPDIR','XDG_CACHE_HOME','XDG_DATA_HOME'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
 try{const {stdout}=await execute(process.execPath,[fileURLToPath(new URL('./mainline-convergence.js',import.meta.url)),'--daemon'],{env,timeout:240000,maxBuffer:1024*1024});return JSON.parse(stdout);}
 catch(e){try{return JSON.parse(String(e.stdout||''));}catch{return {ok:false,exitCode:1,error:'daemon_convergence_worker_interrupted'};}}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){const r=await runScheduledHeartbeat();console.log(JSON.stringify(r));process.exitCode=r.ok?0:1;}
