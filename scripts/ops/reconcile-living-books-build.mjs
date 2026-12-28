import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {observeHomeostasis} from '../../lib/node-agent/homeostasis.js';

// One bounded subprocess; the resident ONA only observes and journals.
// Keep the worker away from ONA's credential environment.
export async function runScheduledHeartbeat({args=[]}={}){
  if(args.length!==0 && !(args.length===2 && args[0]==='cogentia' &&
      /^projects\/[a-z0-9-]+\/deploy\/publication-profiles\.json$/.test(args[1])))
    return {ok:false,error:'invalid_living_book_source'};
  const h=observeHomeostasis();
  if(h.state!=='normal'||(h.available_bytes??0)<512*1024**2)
    return {ok:true,detail:{ok:true,state:'deferred_resources'}};
  const env=Object.fromEntries(['PATH','HOME','USER','LOGNAME','LANG','LC_ALL'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
  try{
    const {stdout}=await promisify(execFile)('/usr/bin/timeout',['--kill-after=5s','110s','/usr/bin/python3','-B',
      fileURLToPath(new URL('./reconcile-living-books-build.py',import.meta.url)),
      ...(args.length?['--source',args[0],'--profiles',args[1]]:[])],{env,timeout:117000,maxBuffer:1024*1024});
    return JSON.parse(stdout);
  }catch(e){
    try{return JSON.parse(String(e.stdout||''));}
    catch{return {ok:false,error:'local_build_worker_interrupted'};}
  }
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const r=await runScheduledHeartbeat({args:process.argv.slice(2)});
  console.log(JSON.stringify(r));process.exitCode=r.ok?0:1;
}
