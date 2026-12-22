import test from 'node:test'
import assert from 'node:assert/strict'
import { probe } from './ops/check-public-web.mjs'
const url='https://example.test/guide/health'
const expected={status:200,json_equals:{ok:true,'context.daemon.ok':true}}
const run=(body,status=200)=>probe(url,expected,async()=>new Response(JSON.stringify(body),{status}))
test('semantic health success',async()=>assert.equal((await run({ok:true,context:{daemon:{ok:true}}})).ok,true))
test('HTTP 200 negative health fails',async()=>assert.equal((await run({ok:true,context:{daemon:{ok:false}}})).ok,false))
test('missing nested field fails',async()=>assert.equal((await run({ok:true})).ok,false))
test('wrong HTTP status fails',async()=>assert.equal((await run({ok:true,context:{daemon:{ok:true}}},503)).ok,false))
test('non JSON response fails',async()=>assert.equal((await probe(url,expected,async()=>new Response('<html>'))).ok,false))
test('no full response body retained',async()=>{const r=await run({ok:true,context:{daemon:{ok:true}},private:'fixture'});assert.equal(JSON.stringify(r).includes('fixture'),false)})

test('Public Web resolves the canonical peer contract and rejects negative health',async()=>{
  const { readFile } = await import('node:fs/promises');
  const profile=JSON.parse(await readFile(new URL('../profiles/public-web.json',import.meta.url)));
  const endpoint='https://cogentia.fractavolta.com/guide/health';
  const ref=profile.endpoints[endpoint];
  assert.deepEqual(ref,{contract:'peer-health.json'});
  const body={service:'fractavolta-guide',ok:true,context:{daemon:{service:'cogentia-context-gateway',ok:true}}};
  const check=()=>probe(endpoint,ref,async()=>new Response(JSON.stringify(body)));
  assert.equal((await check()).ok,true);
  body.context.daemon.ok=false;
  assert.equal((await check()).ok,false);
  body.context.daemon.ok=true;
  body.service='wrong';
  assert.equal((await check()).ok,false);
  await assert.rejects(probe(endpoint,{contract:'unknown.json'}),/Unknown endpoint contract/);
  await assert.rejects(probe('https://example.test/other',ref),/endpoint path/);
});

test('pending reachability is separate from publication and captures transport errors', async()=>{
  const {observePending}=await import('./ops/check-public-web.mjs');
  const host='pending.example.test';
  assert.deepEqual(await observePending(host,async()=>new Response('ok')),{url:'https://'+host+'/',reachable:true,observed:{status:200}});
  assert.equal((await observePending(host,async()=>new Response('',{status:503}))).reachable,false);
  const error=new TypeError('fetch failed',{cause:{code:'ENOTFOUND'}});
  assert.deepEqual((await observePending(host,async()=>{throw error})).observed,{error:'ENOTFOUND'});
});


test('hosted browser edge success does not imply enabled backend availability',async()=>{
  const {observeHostedBrowserBackends}=await import('./ops/check-public-web.mjs');
  const registry={version:1,workspaces:[{enabled:true,host:'127.0.0.1',port:8444,id:'private-id',bcrypt_hash:'private-hash'}, {enabled:true,host:'127.0.0.1',port:8445}, {enabled:false,host:'127.0.0.1',port:8446}]};
  const ports=[];
  const result=await observeHostedBrowserBackends({loadRegistry:async()=>registry,probeListener:async({port})=>{ports.push(port);return {status:port===8444?'failed':'responsive'}}});
  assert.deepEqual(result,{state:'unavailable',enabled:2,responsive:1,unavailable:1,unverified:0,functional_session:'unverified'});
  assert.deepEqual(ports,[8444,8445]);
  assert.ok(!JSON.stringify(result).includes('private'));
  assert.equal((await observeHostedBrowserBackends({loadRegistry:async()=>{throw Error('missing')}})).state,'unknown');
  assert.equal((await observeHostedBrowserBackends({loadRegistry:async()=>({version:1,workspaces:[{enabled:true,host:'example.test',port:8444}]}),probeListener:()=>assert.fail('nonloopback')})).state,'unknown');
  assert.equal((await observeHostedBrowserBackends({loadRegistry:async()=>registry,probeListener:async()=>({status:'responsive'})})).state,'listener_responsive');
});
