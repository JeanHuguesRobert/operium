import test from 'node:test';import assert from 'node:assert/strict';
import {createDenoLoopback} from './deno-local-adapter.js';
import {createServer} from 'node:http';
test('missing Deno worker fails closed; cross-origin denied',async()=>{
 const f=createDenoLoopback({port:45999});
 assert.equal((await f(new Request('https://wrong.example/api/corsica/context'))).status,403);
 const r=await f(new Request('https://jhn.baronsmariani.org/api/corsica/context'));
 assert.equal(r.status,503);assert.equal((await r.json()).error,'deno_runtime_unavailable');
});

test('GitHub signed request bytes and headers traverse loopback unaltered',async()=>{
 const bytes=Buffer.from('{"action":"completed","name":"é"}','utf8');
 const signature='sha256='+'a'.repeat(64);
 let observed;
 const server=createServer(async(req,res)=>{
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   observed={headers:req.headers,body:Buffer.concat(chunks)};
   res.writeHead(202,{'content-type':'application/json'});res.end('{"durable":"appended"}');
 });
 await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
 try{
   const f=createDenoLoopback({port:server.address().port});
   const result=await f(new Request('https://jhn.baronsmariani.org/api/webhooks/github',{
     method:'POST',body:bytes,headers:{'content-type':'application/json','x-github-delivery':'delivery-test',
      'x-github-event':'workflow_run','x-hub-signature-256':signature}
   }));
   assert.equal(result.status,202);
   assert.deepEqual(observed.body,bytes);
   assert.equal(observed.headers['x-github-delivery'],'delivery-test');
   assert.equal(observed.headers['x-github-event'],'workflow_run');
   assert.equal(observed.headers['x-hub-signature-256'],signature);
 }finally{await new Promise(ok=>server.close(ok))}
});
