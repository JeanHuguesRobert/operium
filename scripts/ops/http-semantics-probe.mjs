// RFC 9110 selected read-only checks, not a certificate of full HTTP conformity.
// Bounded response reading; only status, approved metadata and verdicts persist.
import {randomUUID} from 'node:crypto';
const UA='Operium-Public-Web/1.0 (RFC9110 qualification)';
const base='https://www.rfc-editor.org/rfc/rfc9110.html';
const statusOk=s=>s===200;
const check=(id,section,level,state,evidence={})=>({id,section,reference:base+'#section-'+section,level,state,evidence});
async function readLimited(r,max){
 if(!r.body)return {bytes:0,complete:true};
 const reader=r.body.getReader();let bytes=0;
 try{while(true){const {done,value}=await reader.read();if(done)return {bytes,complete:true};bytes+=value.byteLength;if(bytes>max)return {bytes:max,complete:false};}}
 finally{await reader.cancel();}
}
async function request(fetchImpl,url,method,headers={},read=false){
 const r=await fetchImpl(url,{method,headers:{'User-Agent':UA,'Accept-Encoding':'identity',...headers},redirect:'manual',signal:AbortSignal.timeout(6000)});
 const meta={status:r.status,type:r.headers.get('content-type'),etag:r.headers.get('etag'),modified:r.headers.get('last-modified'),length:r.headers.get('content-length'),ranges:r.headers.get('accept-ranges'),range:r.headers.get('content-range'),allow:r.headers.get('allow'),encoding:r.headers.get('content-encoding')};
 if(read)Object.assign(meta,await readLimited(r,64));else await r.body?.cancel();return meta;
}
const classify=(r,expected)=>r.status===expected?'pass':r.status===200?'fail':'inconclusive';
export async function qualifyHttp(url,fetchImpl=fetch){
 const checks=[];
 const run=async(id,section,level,fn)=>{try{const {state,evidence}=await fn();checks.push(check(id,section,level,state,evidence));}catch{checks.push(check(id,section,level,'inconclusive',{error:'probe_failed'}));}};
 let get;
 try{get=await request(fetchImpl,url,'GET');}catch{return {url,state:'inconclusive',checks:[check('get','9.3.1','profile','inconclusive',{error:'probe_failed'})]};}
 checks.push(check('get','9.3.1','profile',statusOk(get.status)?'pass':'fail',{status:get.status}));
 if(get.status!==200)return {url,state:'inconclusive',checks};
 let head;
 await run('head','9.3.2','MUST',async()=>{const r=head=await request(fetchImpl,url,'HEAD',{},true);return {state:r.status===200&&r.complete&&r.bytes===0?'pass':r.status===405||r.status===501||r.bytes>0?'fail':'inconclusive',evidence:{status:r.status,client_body_bytes:r.bytes}};});
 await run('head_metadata','9.3.2','SHOULD',async()=>{const r=head;if(!r)return {state:'inconclusive',evidence:{error:'head_unavailable'}};return {state:r.status!==200?'inconclusive':get.type&&r.type&&get.type!==r.type?'gap':get.type&&!r.type?'gap':'pass',evidence:{content_type_present:!!r.type,content_type_matches:get.type===r.type}};});
 checks.push(check('validators','8.8','SHOULD when feasible',get.etag||get.modified?'pass':'gap',{etag:!!get.etag,last_modified:!!get.modified}));
 await run('if_none_match_star','13.1.2','MUST',async()=>{const r=await request(fetchImpl,url,'GET',{'If-None-Match':'*'},true);return {state:r.status===304&&r.complete&&r.bytes===0?'pass':r.status===304?'fail':classify(r,304),evidence:{status:r.status,client_body_bytes:r.bytes}};});
 await run('if_match_mismatch','13.1.1','MUST',async()=>{const r=await request(fetchImpl,url,'GET',{'If-Match':'"operium-probe-'+randomUUID()+'"'});return {state:classify(r,412),evidence:{status:r.status}};});
 if(get.etag)await run('etag_revalidation','13.1.2','MUST',async()=>{const r=await request(fetchImpl,url,'GET',{'If-None-Match':get.etag},true);return {state:r.status===304&&r.bytes===0?'pass':r.status===304?'fail':r.status===200&&r.etag===get.etag?'fail':'inconclusive',evidence:{status:r.status,validator_unchanged:r.etag===get.etag}};});
 else checks.push(check('etag_revalidation','13.1.2','conditional','not_applicable'));
 if(get.modified)await run('date_revalidation','13.1.3','SHOULD',async()=>{const r=await request(fetchImpl,url,'GET',{'If-Modified-Since':get.modified},true);return {state:r.status===304&&r.bytes===0?'pass':r.status===200&&r.modified===get.modified?'gap':'inconclusive',evidence:{status:r.status,validator_unchanged:r.modified===get.modified}};});
 else checks.push(check('date_revalidation','13.1.3','conditional','not_applicable'));
 await run('range','14.2','MAY; 206 MUST be valid',async()=>{const r=await request(fetchImpl,url,'GET',{Range:'bytes=0-15'},true);if(r.status===200)return {state:get.ranges==='bytes'?'gap':'unsupported',evidence:{status:r.status,advertised:get.ranges==='bytes'}};if(r.status!==206)return {state:'inconclusive',evidence:{status:r.status}};const m=/^bytes 0-(\d+)\/(\d+|\*)$/.exec(r.range||'');const valid=!!m&&Number(m[1])<=15&&(m[2]==='*'||Number(m[2])>Number(m[1]))&&r.complete&&r.bytes===Number(m[1])+1;return {state:r.encoding&&r.encoding!=='identity'?'inconclusive':valid?'pass':'fail',evidence:{status:r.status,valid_content_range:valid,client_body_bytes:r.bytes}};});
 await run('options','15.5.6','MAY; 405 MUST have Allow',async()=>{const r=await request(fetchImpl,url,'OPTIONS');return {state:r.status===405&&r.allow===null?'fail':r.status===405||r.status===501?'unsupported':r.status>=200&&r.status<300?'pass':'inconclusive',evidence:{status:r.status,allow_present:r.allow!==null}};});
 const state=checks.some(x=>x.state==='fail')?'fail':checks.some(x=>x.state==='inconclusive')?'inconclusive':checks.some(x=>x.state==='gap')?'gap':'pass';return {url,state,checks};
}
export async function qualifyHttpProfile(urls,fetchImpl=fetch){
 if(!Array.isArray(urls)||urls.length>16||new Set(urls).size!==urls.length)throw Error('invalid_http_profile');
 for(const url of urls){const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password||u.hash)throw Error('invalid_http_target');}
 return {schema:'operium.http-semantics/rfc9110-v1',observed_at:new Date().toISOString(),scope:'selected_read_only_checks',targets:await Promise.all(urls.map(url=>qualifyHttp(url,fetchImpl)))};
}
