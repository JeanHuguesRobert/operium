// One bounded, read-only log reduction for all enrolled public surfaces. Public JSON
// snapshots are separate from immutable releases; no raw request is projected.
import fs from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';
const configRoot='/etc/caddy/living-book-audience.d';
const logsRoot='/var/log/caddy/living-book-audience';
const stateRoot='/var/lib/cogentia/state/living-book-audience';
const MAX=48*1024*1024;
const idPattern=/^[a-z0-9][a-z0-9-]{0,80}$/;
const hostPattern=/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/;
const counts=()=>({pages:0,pdf:0,epub:0});
export const ACTIVITY_KEYS=['get_complete','get_partial','get_not_modified','head','other'];
export const AGENT_KEYS=['synthetic_probe','claimed_oai_searchbot','claimed_chatgpt_user','claimed_gptbot','claimed_googlebot','claimed_bingbot','claimed_other_crawler','unclassified','historical_unknown'];
const zero=keys=>Object.fromEntries(keys.map(k=>[k,0]));
const traffic=()=>({requests:0,activities:zero(ACTIVITY_KEYS),agents:zero(AGENT_KEYS),synthetic_activities:zero(ACTIVITY_KEYS)});
export function validateAudienceTraffic(v){
 if(!v||!Number.isSafeInteger(v.requests)||v.requests<0)return null;
 const clean=(o,keys)=>o&&keys.every(k=>Number.isSafeInteger(o[k])&&o[k]>=0)?Object.fromEntries(keys.map(k=>[k,o[k]])):null;
 const a=clean(v.activities,ACTIVITY_KEYS),g=clean(v.agents,AGENT_KEYS),s=clean(v.synthetic_activities,ACTIVITY_KEYS);
 const sum=o=>Object.values(o).reduce((x,y)=>x+y,0);
 if(!a||!g||!s||sum(a)!==v.requests||sum(g)!==v.requests||sum(s)!==g.synthetic_probe||ACTIVITY_KEYS.some(k=>s[k]>a[k]))return null;
 return {requests:v.requests,activities:a,agents:g,synthetic_activities:s};
}
function addTraffic(v,q,r){
 const a=q.method==='HEAD'?'head':q.method!=='GET'?'other':r.status===200?'get_complete':r.status===206?'get_partial':r.status===304?'get_not_modified':'other';
 const agent=AGENT_KEYS.includes(r.audience_agent)?r.audience_agent:'historical_unknown';
 v.requests++;v.activities[a]++;v.agents[agent]++;if(agent==='synthetic_probe')v.synthetic_activities[a]++;
}

export function validateAudienceEnrollment(profile){
 if(!profile||!hostPattern.test(profile.canonical_host||''))throw Error('invalid_audience_enrollment');
 if(profile.schema==='living-book.audience-enrollment/v1'&&idPattern.test(profile.book_id||''))return {...profile,id:profile.book_id,canonical_url:'https://'+profile.canonical_host+'/',kind:'book'};
 if(profile.schema==='public-surface.audience-enrollment/v1'&&idPattern.test(profile.surface_id||'')&&((profile.canonical_path==='/')||/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(profile.canonical_path||'')))return {...profile,id:profile.surface_id,canonical_url:'https://'+profile.canonical_host+profile.canonical_path,kind:'surface'};
 throw Error('invalid_audience_enrollment');
}
function files(dir){
 return fs.readdirSync(dir).filter(n=>/^access(?:-[A-Za-z0-9_.-]+)?\.jsonl(?:\.gz)?$/.test(n)).sort().map(name=>{
  const s=fs.lstatSync(path.join(dir,name));if(!s.isFile()||s.isSymbolicLink())throw Error('unexpected_log_file');return {name,dev:s.dev,ino:s.ino,size:s.size};
 });
}
function readSnapshot(dir,f,limit){
 if(f.size>limit)throw Error('log_budget_exhausted');
 const fd=fs.openSync(path.join(dir,f.name),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const s=fs.fstatSync(fd);if(!s.isFile()||s.dev!==f.dev||s.ino!==f.ino||s.size<f.size)throw Error('log_rotated');
  const b=Buffer.alloc(f.size);let offset=0;
  while(offset<b.length){const n=fs.readSync(fd,b,offset,b.length-offset,offset);if(!n)throw Error('log_truncated');offset+=n;}
  return f.name.endsWith('.gz')?gunzipSync(b,{maxOutputLength:limit}):b;
 }finally{fs.closeSync(fd);}
}
export function observeBook(profile,dir,{now=Date.now(),maxBytes=MAX}={}){
 const p=validateAudienceEnrollment(profile),total=counts(),trafficTotal=traffic(),days=new Map();let first=Infinity,last=-Infinity,partial=false,remaining=maxBytes;
 const list=files(dir);if(list.length>4)throw Error('log_file_bound_exceeded');
 const ids=new Set();
 for(const f of list){
  const key=f.dev+':'+f.ino;if(ids.has(key))throw Error('duplicate_log_identity');ids.add(key);
  if(remaining<=0){partial=true;break;}
  let raw;try{raw=readSnapshot(dir,f,remaining);}catch(e){if(e.message==='log_budget_exhausted'||e.code==='ERR_BUFFER_TOO_LARGE'){partial=true;continue;}throw e;}
  remaining-=raw.length;
  const lines=raw.toString('utf8').split('\n');
  if(lines.pop()!=='')partial=true;
  for(const line of lines){
   if(!line)continue;
   let r;try{if(line.length>16384)throw Error();r=JSON.parse(line);}catch{partial=true;continue;}
   const q=r.request,t=Number(r.ts)*1000;
   if(!q||q.host!==p.canonical_host||!Number.isFinite(t)||t>now||t<0||!(p.kind==='surface'?['.html']:['','.html','.pdf','.epub','/']).includes(q.uri)||typeof q.method!=='string'||!Number.isInteger(r.status)||r.status<100||r.status>599){partial=true;continue;}
   // Bound this snapshot to the last 30 days of retained evidence.
   if(t<now-30*86400000)continue;
   first=Math.min(first,t);last=Math.max(last,t);
   const k=q.uri==='/'||q.uri==='.html'?'pages':q.uri==='.pdf'?'pdf':q.uri==='.epub'?'epub':null;
   if(k)addTraffic(trafficTotal,q,r);
   if(q.method!=='GET'||!k||!((r.status>=200&&r.status<300)||r.status===304))continue;
   const date=new Date(t).toISOString().slice(0,10),d=days.get(date)||counts();d[k]++;days.set(date,d);total[k]++;
  }
 }
 const after=files(dir);const identity=rows=>JSON.stringify(rows.map(({name,dev,ino})=>({name,dev,ino})));
 if(identity(after)!==identity(list))throw Error('log_rotated');
 const base={...(p.kind==='book'?{schema:'living-book.audience/v1',book_id:p.id}:{schema:'public-surface.audience/v1',surface_id:p.id}),canonical_url:p.canonical_url,generated_at:new Date(now).toISOString(),source_window:'retained_edge_logs',history_durable:false};
 if(!Number.isFinite(first))return {...base,state:'unavailable',observed_from:null,observed_until:null,counts:null,traffic:null,days:[]};
 return {...base,state:partial?'partial':'observed',observed_from:new Date(first).toISOString(),observed_until:new Date(last).toISOString(),counts:total,traffic:trafficTotal,days:[...days].sort((a,b)=>a[0].localeCompare(b[0])).map(([date,c])=>({date,...c}))};
}
function publish(dir,id,report){
 fs.mkdirSync(dir,{recursive:true,mode:0o755});const s=fs.lstatSync(dir);
 if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o022)!==0)throw Error('invalid_audience_state_directory');
 const tmp=path.join(dir,`.${id}.${process.pid}.tmp`);try{fs.writeFileSync(tmp,JSON.stringify(report)+'\n',{mode:0o644,flag:'wx'});fs.renameSync(tmp,path.join(dir,id+'.json'));}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
}
export async function runScheduledHeartbeat({configDir=configRoot,logsDir=logsRoot,stateDir=stateRoot}={}){
 if(!fs.existsSync(configDir))return {ok:true,detail:{state:'not_enrolled',books:[]}};
 const entries=fs.readdirSync(configDir).filter(n=>/^[a-z0-9][a-z0-9-]{0,80}\.json$/.test(n)).sort();
 if(entries.length>64)return {ok:false,error:'audience_enrollment_bound_exceeded'};
 const books=[];
 for(const name of entries){try{
  const p=validateAudienceEnrollment(JSON.parse(fs.readFileSync(path.join(configDir,name),'utf8')));if(name!==p.id+'.json')throw Error('enrollment_identity_mismatch');
  const report=observeBook(p,path.join(logsDir,p.id));publish(stateDir,p.id,report);books.push({...(p.kind==='book'?{book_id:p.id}:{surface_id:p.id}),state:report.state,counts:report.counts,observed_until:report.observed_until});
 }catch{books.push({book_id:name.slice(0,-5),state:'unavailable'});}}
 return {ok:books.every(x=>x.state!=='unavailable'),detail:{state:books.length?'observed':'not_enrolled',books}};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){const r=await runScheduledHeartbeat();console.log(JSON.stringify(r));process.exitCode=r.ok?0:1;}
