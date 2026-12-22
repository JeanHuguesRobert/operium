import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {observeHomeostasis} from '../../lib/node-agent/homeostasis.js';

// Existing ONA script target. No new scheduler, privileged effect or Netlify
// credential. Keep the resident's service credentials out of the worker.
export async function runScheduledHeartbeat(){
 const h=observeHomeostasis();
 if(h.state!=='normal'||(h.available_bytes??0)<512*1024**2)
  return {ok:true,detail:{ok:true,state:'deferred_resources',observed_at:new Date().toISOString()}};
 const env=Object.fromEntries(['PATH','HOME','USER','LOGNAME','LANG','LC_ALL'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
 try{
  const {stdout}=await promisify(execFile)('/usr/bin/timeout',['--kill-after=5s','180s','/usr/bin/python3','-B',fileURLToPath(new URL('./publish-jhn-frontend.py',import.meta.url))],{env,timeout:187000,maxBuffer:1024*1024});
  return JSON.parse(stdout);
 }catch(e){try{return JSON.parse(String(e.stdout||''));}catch{return {ok:false,error:'jhn_frontend_worker_interrupted'};}}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const r=await runScheduledHeartbeat();console.log(JSON.stringify(r));process.exitCode=r.ok?0:1;
}
