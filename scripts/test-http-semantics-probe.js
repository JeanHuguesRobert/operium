import test from 'node:test';
import assert from 'node:assert/strict';
import {qualifyHttp,qualifyHttpProfile} from './ops/http-semantics-probe.mjs';
const url='https://fixture.example/doc';
const headers={'content-type':'text/plain','etag':'"fixture"','last-modified':'Fri, 25 Dec 2026 10:00:00 GMT','accept-ranges':'bytes'};
function fixture({broken=false,ignoreRange=false,missingValidators=false,badRange=false,unknown=false,compressedBroken=false}={}){
 const calls=[];
 const fn=async(u,o)=>{
  calls.push({url:u,method:o.method,headers:o.headers});assert.equal(o.redirect,'manual');
  assert.ok(['GET','HEAD','OPTIONS'].includes(o.method));
  const h={...headers};if(missingValidators){delete h.etag;delete h['last-modified'];}if(ignoreRange)delete h['accept-ranges'];
  if(unknown&&o.method==='HEAD')throw Error('fixture network');
  if(o.method==='HEAD')return new Response(null,{status:200,headers:h});
  if(o.method==='OPTIONS')return new Response(null,{status:405,headers:broken?{}:{allow:'GET, HEAD'}});
  if(!broken&&o.headers['If-Match'])return new Response(null,{status:412});
  if(!broken&&(o.headers['If-None-Match']==='*'||o.headers['If-None-Match']===h.etag&&h.etag||o.headers['If-Modified-Since']&&o.headers['If-Modified-Since']===h['last-modified']))return new Response(null,{status:304,headers:h});
  if(o.headers['Accept-Encoding']==='gzip'&&compressedBroken)h['content-encoding']='gzip';
  if(o.headers.Range&&!ignoreRange&&(!o.headers['If-Range']||o.headers['If-Range']===h.etag)){
    if(o.headers.Range==='bytes=32-')return new Response(null,{status:416,headers:{...h,'content-range':'bytes */32'}});
    if(o.headers.Range==='bytes=0-2047')return new Response('0123456789abcdef0123456789abcdef',{status:206,headers:{...h,'content-range':'bytes 0-31/32','content-length':compressedBroken&&o.headers['Accept-Encoding']==='gzip'?'10':'32'}});
    return new Response('0123456789abcdef',{status:206,headers:{...h,'content-range':badRange?'bytes 4-19/32':'bytes 0-15/32'}});
  }
  return new Response('0123456789abcdef0123456789abcdef',{status:200,headers:h});
 };return {fn,calls};
}
const item=(r,id)=>r.checks.find(c=>c.id===id);
test('valid conditionals, metadata, optional ranges and Allow',async()=>{const {fn,calls}=fixture();const r=await qualifyHttp(url,fn);assert.equal(r.state,'pass');assert.equal(item(r,'if_none_match_star').evidence.status,304);assert.equal(item(r,'if_match_mismatch').evidence.status,412);assert.equal(item(r,'range').evidence.client_body_bytes,16);assert.equal(item(r,'options').state,'unsupported');assert.equal(calls.filter(c=>c.method==='HEAD').length,1);assert.ok(calls.every(c=>c.headers['User-Agent'].includes('Operium-Public-Web')));assert.doesNotMatch(JSON.stringify(r),/012345|operium-probe-|fixture"/);});
test('ignored mandatory conditions and missing Allow fail',async()=>{const r=await qualifyHttp(url,fixture({broken:true}).fn);assert.equal(r.state,'fail');for(const id of ['if_none_match_star','if_match_mismatch','etag_revalidation','options'])assert.equal(item(r,id).state,'fail',id);});
test('absence of optional capabilities is not a mandatory failure',async()=>{const r=await qualifyHttp(url,fixture({ignoreRange:true,missingValidators:true}).fn);assert.equal(r.state,'gap');assert.equal(item(r,'range').state,'unsupported');assert.equal(item(r,'validators').state,'gap');assert.equal(item(r,'etag_revalidation').state,'not_applicable');});
test('malformed 206 fails; transport uncertainty is not success',async()=>{assert.equal(item(await qualifyHttp(url,fixture({badRange:true}).fn),'range').state,'fail');assert.equal((await qualifyHttp(url,fixture({unknown:true}).fn)).state,'inconclusive');});
test('profile bound and fixed safe targets',async()=>{await assert.rejects(qualifyHttpProfile([url,url]),/invalid_http_profile/);await assert.rejects(qualifyHttpProfile(['http://fixture.example']),/invalid_http_target/);const r=await qualifyHttpProfile([url],fixture().fn);assert.equal(r.schema,'operium.http-semantics/rfc9110-v1');assert.equal(r.targets.length,1);});


test('range resumption and encoded representation defects are independently observed',async()=>{const good=await qualifyHttp(url,fixture().fn);for(const id of ['range_unsatisfiable','if_range_match','if_range_mismatch','encoded_range'])assert.equal(item(good,id).state,'pass',id);const bad=await qualifyHttp(url,fixture({compressedBroken:true}).fn);assert.equal(item(bad,'encoded_etag').state,'fail');assert.equal(item(bad,'encoded_range').state,'fail');});


test('compressed validator must remain coherent on revalidation and If-Match',async()=>{
 const base=fixture().fn;
 const fn=async(u,o)=>{
  if(o.headers['Accept-Encoding']==='gzip'&&!o.headers.Range){
   if(o.headers['If-None-Match']==='"fixture-gzip"')return new Response(null,{status:304,headers:{...headers}});
   if(o.headers['If-Match']==='"fixture-gzip"')return new Response(null,{status:412});
   return new Response('fixture',{status:200,headers:{...headers,etag:'"fixture-gzip"','content-encoding':'gzip'}});
  }
  return base(u,o);
 };
 const r=await qualifyHttp(url,fn);assert.equal(item(r,'encoded_etag').state,'pass');assert.equal(item(r,'encoded_revalidation').state,'fail');assert.equal(item(r,'encoded_if_match').state,'fail');
});
