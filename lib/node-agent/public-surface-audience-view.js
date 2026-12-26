// Canonical public aggregate projections: no raw logs and no second collector.
import fs from 'node:fs';
import path from 'node:path';
import {validateAudienceEnrollment,validateAudienceTraffic} from '../../scripts/ops/observe-living-book-audience.mjs';
const configRoot='/etc/caddy/living-book-audience.d',stateRoot='/var/lib/cogentia/state/living-book-audience';
const count=v=>Number.isSafeInteger(v)&&v>=0;
const keys=['pages','pdf','epub'];
const timestamp=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))?Date.parse(v):NaN;
function readJson(file,max){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.size>max)throw Error('invalid_snapshot');return JSON.parse(fs.readFileSync(file,'utf8'));}
export function readPublicSurfaceAudience({hostname,now=Date.now(),configDir=configRoot,stateDir=stateRoot}={}){
 if(hostname!=='fracta2')return {state:'remote_source',items:[]};
 try{
  if(!fs.existsSync(configDir))return {state:'not_enrolled',items:[]};
  const names=fs.readdirSync(configDir).filter(n=>/^[a-z0-9][a-z0-9-]{0,80}\.json$/.test(n)).sort();if(names.length>64)throw Error('audience_bound');
  const items=[];let incomplete=false;
  for(const name of names){
   let p;try{p=validateAudienceEnrollment(readJson(path.join(configDir,name),8192));if(name!==p.id+'.json')throw Error('identity');}catch{incomplete=true;continue;}
   const identity={id:p.id,kind:p.kind,canonical_url:p.canonical_url};
   try{
    const r=readJson(path.join(stateDir,name),65536),stamp=timestamp(r.generated_at),from=timestamp(r.observed_from),until=timestamp(r.observed_until);
    if(r.schema!==(p.kind==='book'?'living-book.audience/v1':'public-surface.audience/v1')||(p.kind==='book'?r.book_id:r.surface_id)!==p.id||r.canonical_url!==p.canonical_url||!['observed','partial'].includes(r.state)||![stamp,from,until].every(Number.isFinite)||from>until||until>stamp||stamp>now||!keys.every(k=>count(r.counts?.[k])))throw Error('invalid_snapshot');
    const state=now-stamp>900000?'stale':r.state;
    if(state!=='observed')incomplete=true;
    items.push({...identity,state,generated_at:r.generated_at,observed_from:r.observed_from,observed_until:r.observed_until,history_durable:r.history_durable===true,traffic:validateAudienceTraffic(r.traffic),counts:Object.fromEntries(keys.map(k=>[k,r.counts[k]]))});
   }catch{incomplete=true;items.push({...identity,state:'unavailable',counts:null});}
  }
  return {state:!names.length?'not_enrolled':incomplete?'partial':'observed',items};
 }catch{return {state:'unavailable',items:[]};}
}
