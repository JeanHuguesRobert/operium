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
 let rangeResult;
 await run('range','14.2','MAY; 206 MUST be valid',async()=>{const r=rangeResult=await request(fetchImpl,url,'GET',{Range:'bytes=0-15'},true);if(r.status===200)return {state:get.ranges==='bytes'?'gap':'unsupported',evidence:{status:r.status,advertised:get.ranges==='bytes'}};if(r.status!==206)return {state:'inconclusive',evidence:{status:r.status}};const m=/^bytes 0-(\d+)\/(\d+|\*)$/.exec(r.range||'');const valid=!!m&&Number(m[1])<=15&&(m[2]==='*'||Number(m[2])>Number(m[1]))&&r.complete&&r.bytes===Number(m[1])+1;return {state:r.encoding&&r.encoding!=='identity'?'inconclusive':valid?'pass':'fail',evidence:{status:r.status,valid_content_range:valid,client_body_bytes:r.bytes}};});
 // Once range support is observed, qualify safe resumption and out-of-bounds.
 if(rangeResult?.status===206){
  const total=/^bytes \d+-\d+\/(\d+)$/.exec(rangeResult.range||'')?.[1];
  if(total&&Number.isSafeInteger(Number(total)))await run('range_unsatisfiable','15.5.17','SHOULD',async()=>{const r=await request(fetchImpl,url,'GET',{Range:'bytes='+total+'-'});const valid=r.range==='bytes */'+total;return {state:r.status===416?(valid?'pass':'gap'):r.status===200?'gap':r.status===206?'inconclusive':'inconclusive',evidence:{status:r.status,valid_content_range:valid}};});
  if(get.etag&&!get.etag.startsWith('W/'))await run('if_range_match','13.1.5','SHOULD',async()=>{const r=await request(fetchImpl,url,'GET',{Range:'bytes=0-15','If-Range':get.etag},true);return {state:r.status===206&&r.range===rangeResult.range&&r.bytes===rangeResult.bytes&&r.complete?'pass':r.status===200&&r.etag===get.etag?'gap':'inconclusive',evidence:{status:r.status}};});
  await run('if_range_mismatch','13.1.5','MUST',async()=>{const r=await request(fetchImpl,url,'GET',{Range:'bytes=0-15','If-Range':'"operium-range-'+randomUUID()+'"'});return {state:r.status===200?'pass':r.status===206?'fail':'inconclusive',evidence:{status:r.status}};});
 }
 let encodedGet;
 await run('encoded_etag','8.8.3.3','MUST',async()=>{const r=encodedGet=await request(fetchImpl,url,'GET',{'Accept-Encoding':'gzip'});const encoded=r.encoding&&r.encoding!=='identity';if(r.status!==200)return {state:'inconclusive',evidence:{status:r.status}};if(!encoded)return {state:'not_applicable',evidence:{compressed:false}};if(!get.etag||!r.etag)return {state:'not_applicable',evidence:{compressed:true,validators_present:false}};const sameStrong=r.etag===get.etag&&!r.etag.startsWith('W/');return {state:sameStrong?'fail':'pass',evidence:{compressed:true,same_strong_etag:sameStrong}};});
 // Distinct tags are necessary but not sufficient: revalidate the negotiated variant.
 if(encodedGet?.status===200&&encodedGet.encoding&&encodedGet.encoding!=='identity'&&encodedGet.etag&&get.etag&&encodedGet.etag!==get.etag){
  const tag=encodedGet.etag;
  await run('encoded_revalidation','15.4.5','MUST',async()=>{const r=await request(fetchImpl,url,'GET',{'Accept-Encoding':'gzip','If-None-Match':tag},true);const same=r.etag===tag;return {state:r.status===304?(same&&r.bytes===0?'pass':'fail'):r.status===200&&same?'fail':'inconclusive',evidence:{status:r.status,same_etag:same,client_body_bytes:r.bytes}};});
  if(!tag.startsWith('W/'))await run('encoded_if_match','13.1.1','MUST',async()=>{const r=await request(fetchImpl,url,'GET',{'Accept-Encoding':'gzip','If-Match':tag});if(r.status===200&&r.etag===tag)return {state:'pass',evidence:{status:r.status}};const again=await request(fetchImpl,url,'GET',{'Accept-Encoding':'gzip'});const stable=again.status===200&&again.etag===tag&&again.encoding===encodedGet.encoding;return {state:stable&&[200,412].includes(r.status)?'fail':'inconclusive',evidence:{status:r.status,selected_variant_stable:stable}};});
 }
 // The encoded length of a single 206 must describe the same octets as its
 // Content-Range; Fetch exposes decoded bytes, so use the wire Content-Length.
 await run('encoded_range','15.3.7.1','MUST',async()=>{const r=await request(fetchImpl,url,'GET',{'Accept-Encoding':'gzip',Range:'bytes=0-2047'});if(r.status===200)return {state:'not_applicable',evidence:{status:r.status}};if(r.status!==206)return {state:'inconclusive',evidence:{status:r.status}};const m=/^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(r.range||'');if(!m)return {state:'fail',evidence:{status:r.status,valid_content_range:false}};const n=Number(m[2])-Number(m[1])+1;const length=r.length===null?null:Number(r.length);if(!Number.isSafeInteger(n)||n<=0)return {state:'fail',evidence:{status:r.status}};return {state:length===null?'inconclusive':length===n?'pass':'fail',evidence:{status:r.status,encoded:!!r.encoding&&r.encoding!=='identity',range_bytes:n,wire_content_length:length}};});
 await run('options','15.5.6','MAY; 405 MUST have Allow',async()=>{const r=await request(fetchImpl,url,'OPTIONS');return {state:r.status===405&&r.allow===null?'fail':r.status===405||r.status===501?'unsupported':r.status>=200&&r.status<300?'pass':'inconclusive',evidence:{status:r.status,allow_present:r.allow!==null}};});
 const state=checks.some(x=>x.state==='fail')?'fail':checks.some(x=>x.state==='inconclusive')?'inconclusive':checks.some(x=>x.state==='gap')?'gap':'pass';return {url,state,checks};
}
export async function qualifyHttpProfile(urls,fetchImpl=fetch){
 if(!Array.isArray(urls)||urls.length>16||new Set(urls).size!==urls.length)throw Error('invalid_http_profile');
 for(const url of urls){const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password||u.hash)throw Error('invalid_http_target');}
 return {schema:'operium.http-semantics/rfc9110-v1',observed_at:new Date().toISOString(),scope:'selected_read_only_checks',targets:await Promise.all(urls.map(url=>qualifyHttp(url,fetchImpl)))};
}
