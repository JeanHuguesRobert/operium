import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {observeHomeostasis} from '../../lib/node-agent/homeostasis.js';

const repos='/srv/cogentia/repos';
const implementation=repos+'/barons-Mariani';
const computeRoot='/var/lib/cogentia/state/living-books-compute';
const env=()=>Object.fromEntries(['PATH','HOME','USER','LOGNAME','LANG','LC_ALL'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
const run=promisify(execFile);
const defer=(state,desired)=>({ok:true,detail:{ok:true,state,desired}});
export function publicationResult(result,book){
 const item=result?.books?.[0],attempt=result?.publication_attempts?.[0];
 if(result?.books?.length!==1||result?.publication_attempts?.length!==1||
    item?.book_id!==book||attempt?.book_id!==book||attempt.ok!==true||
    result.delivery?.freshness!=='EXACT_REVISION'||
    result.delivery?.transport?.provider!=='local-filesystem'||
    result.delivery.build_revision!==result.corpus_revision||
    !/^[a-f0-9]{40}$/.test(result.corpus_revision||'')||
    !/^[a-f0-9]{64}$/.test(item.tree_sha256||''))
   return {ok:false,error:'publication_unverified'};
 const verified=attempt.broker?.live;
 const current=item.outcome==='CURRENT_VERIFIED'&&attempt.status==='CURRENT_VERIFIED';
 if(!current&&!(verified?.status==='LIVE_VERIFIED'&&verified.receipt_persisted===true&&
     verified.book_id===book&&verified.release===item.release&&attempt.broker.effect_state==='verified'))
   return {ok:false,error:'publication_receipt_unverified'};
 return {ok:true,detail:{ok:true,state:current?'current':'verified',book_id:book,
    desired:result.corpus_revision,active:result.corpus_revision,release:item.release,
    tree_sha256:item.tree_sha256,receipt_sha256:verified?.receipt_sha256??null,
    provider:'fracta2-local',verification:current?'current_inventory':'https_and_receipt'}};
}

// Book selection is from an explicitly enrolled local catalogue target. The
// fixed owner broker still independently decides which books may be activated.
export async function runScheduledHeartbeat({args=[]}={}){
 if(!/^[a-z0-9][a-z0-9-]{0,80}$/.test(args[0]||'') ||
    !(args.length===1 || (args.length===3 && args[1]==='cogentia' &&
       /^projects\/[a-z0-9-]+\/deploy\/publication-profiles\.json$/.test(args[2]))))
    return {ok:false,error:'invalid_publication_target'};
 const [book,source='barons-Mariani',profiles]=args;
 const repo=repos+'/'+source,root=profiles?computeRoot+'/'+source:computeRoot,h=observeHomeostasis();
 if(h.state!=='normal'||(h.available_bytes??0)<512*1024**2)return defer('deferred_resources',null);
 try{
  const {stdout}=await run('git',['-C',repo,'ls-remote','--exit-code','origin','refs/heads/main'],
    {env:env(),timeout:30000,maxBuffer:16384});
  const [desired,ref]=stdout.trim().split(/\s+/);
  if(!/^[a-f0-9]{40}$/.test(desired)||ref!=='refs/heads/main')return {ok:false,error:'invalid_remote_main'};
  let held;
  try{held=JSON.parse(await readFile(root+'/latest.json','utf8'));}catch{return defer('deferred_compute',desired);}
  if(held.desired!==desired||held.outcome!=='BUILD_VERIFIED')return defer('deferred_compute',desired);
  const callEnv={...env(),PYTHONDONTWRITEBYTECODE:'1',LIVING_BOOK_FACTORY_REPO:'/srv/cogentia/repos/cogentia'};
  const {stdout:result}=await run('/usr/bin/timeout',['--kill-after=5s','180s','/usr/bin/python3','-B',
    implementation+'/scripts/ops/prepare-living-book-ci-releases.py','--repo',repo,'--latest-local','--book',book,'--publish',
    ...(profiles?['--profiles',profiles]:[])],
    {env:callEnv,timeout:187000,maxBuffer:4*1024*1024});
  return publicationResult(JSON.parse(result),book);
 }catch(e){
  // A lost broker response is not a successful receipt. The existing
  // publication candidate and actual current remain the reconciliation source.
  return {ok:false,error:'local_publication_unverified',detail:{ok:false,state:'receipt_missing',book_id:book,
   error:String(e.stderr||e.message).split('\n').filter(Boolean).at(-1)?.slice(0,200)}};
 }
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const r=await runScheduledHeartbeat({args:process.argv.slice(2)});
 console.log(JSON.stringify(r));process.exitCode=r.ok?0:1;
}
