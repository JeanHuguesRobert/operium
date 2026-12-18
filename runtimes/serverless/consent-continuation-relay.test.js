import test from 'node:test';
import assert from 'node:assert/strict';
import {createLocalConsentProxy} from './consent-local-adapter.js';
const origin='https://jhn.baronsmariani.org',path='/api/cop/principal-consent/continuation-request';
test('continuation consent request relays only with Principal bearer and correct origin',async()=>{
 let calls=0;
 const handler=createLocalConsentProxy({fetchImpl:async(url,options)=>{
  calls++;assert.equal(url,'http://127.0.0.1:8796'+path);
  assert.equal(options.headers.host,'jhn.baronsmariani.org');
  assert.equal(options.headers.origin,origin);
  assert.equal(options.method,'POST');
  assert.equal(options.body,'{}');
  return Response.json({ok:true,challenge_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'},{status:201});
 }});
 const req=(token,o=origin,body='{}')=>new Request(origin+path,{method:'POST',headers:{origin:o,authorization:token?'Bearer '+token:undefined,'content-type':'application/json'},body});
 assert.equal((await handler(req(null))).status,401);
 assert.equal((await handler(req('principal-long-token','https://evil.example'))).status,403);
 assert.equal(calls,0);
 const r=await handler(req('principal-long-token'));assert.equal(r.status,201);
 assert.equal((await r.json()).ok,true);assert.equal(calls,1);
});
test('continuation request rejects GET and query suffix',async()=>{
 const handler=createLocalConsentProxy({fetchImpl:()=>{throw Error('should not call')}});
 assert.equal((await handler(new Request(origin+path))).status,405);
 assert.equal((await handler(new Request(origin+path+'?x=1',{method:'POST',headers:{origin,authorization:'Bearer long-token-123'},body:'{}'}))).status,404);
});


test('direct standing activation uses the generic consent relay, without an additional route allowlist',async()=>{
 const path='/api/cop/principal-consent/standing-apply';
 let dispatched=0;
 const handler=createLocalConsentProxy({fetchImpl:async(url,opts)=>{
   dispatched++;
   assert.equal(url,'http://127.0.0.1:8796'+path);
   assert.equal(opts.headers.host,'jhn.baronsmariani.org');
   assert.equal(opts.headers.origin,origin);
   assert.equal(opts.body,'{}');
   return Response.json({ok:true,mandate_amendment_applied:true,
     mandate_version:'v5'}, {status:200});
 }});
 assert.equal((await handler(new Request(origin+path))).status,405);
 assert.equal((await handler(new Request(origin+path,{method:'POST',
   headers:{origin},body:'{}'}))).status,401);
 assert.equal((await handler(new Request(origin+path,{method:'POST',
   headers:{origin:'https://evil.invalid',authorization:'Bearer owner-long-token'},
   body:'{}'}))).status,403);
 const reply=await handler(new Request(origin+path,{method:'POST',
   headers:{origin,authorization:'Bearer owner-long-token'},
   body:'{}'}));
 assert.equal(reply.status,200);
 assert.equal((await reply.json()).mandate_version,'v5');
 assert.equal(dispatched,1);
});

test('work observation relays GET only to the existing canonical Principal transport',async()=>{
 let calls=0;const path='/api/cop/principal-consent/work-observation';
 const handler=createLocalConsentProxy({fetchImpl:async(url,opts)=>{
  calls++;assert.equal(url,'http://127.0.0.1:8796'+path);assert.equal(opts.method,'GET');
  assert.equal(opts.headers.authorization,'Bearer owner-long-token');return Response.json({schema:'cogentia.nasa.work/v1',items:[]});
 }});
 assert.equal((await handler(new Request(origin+path))).status,401);
 const headers={authorization:'Bearer owner-long-token',origin};
 assert.equal((await handler(new Request(origin+path,{method:'POST',headers}))).status,405);
 assert.equal((await handler(new Request(origin+path+'?x=1',{headers}))).status,404);
 assert.equal(calls,0);
 assert.equal((await handler(new Request(origin+path,{headers}))).status,200);assert.equal(calls,1);
});

test('notebook GET preserves the query; the canonical service owns its semantics',async()=>{
 const path='/api/cop/principal-consent/work-observation',headers={authorization:'Bearer owner-long-token'};
 let calls=0;
 const handler=createLocalConsentProxy({fetchImpl:async(url,opts)=>{
  calls++;assert.equal(url,'http://127.0.0.1:8796'+path+'?notebook=orders');
  assert.equal(opts.method,'GET');assert.equal(opts.headers.host,'jhn.baronsmariani.org');
  return Response.json({schema:'cogentia.nasa.work/v1',notebook:'orders',items:[]});
 }});
 assert.equal((await handler(new Request(origin+path+'?notebook=orders'))).status,401);
 for(const q of ['?notebook=orders&identity_ref=agent:jhn','?notebook=orders&notebook=work','?x=1'])
  assert.equal((await handler(new Request(origin+path+q,{headers}))).status,404);
 assert.equal((await handler(new Request(origin+path+'?notebook=orders',{headers}))).status,200);
 assert.equal(calls,1);
});
