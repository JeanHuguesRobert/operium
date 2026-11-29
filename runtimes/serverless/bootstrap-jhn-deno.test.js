import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,writeFileSync,chmodSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {readJhnBootstrap,buildJhnDenoCommand} from './bootstrap-jhn-deno.js';
test('reads exactly the existing JHN bootstrap trio, passes no unrelated secrets',()=>{
 const d=mkdtempSync(join(tmpdir(),'ff-bootstrap-'));const f=join(d,'bootstrap.env');
 try{
  writeFileSync(f,'SUPABASE_URL=https://example.supabase.co/\nSUPABASE_SERVICE_ROLE_KEY=test-service-secret\nSUPABASE_ANON_KEY=test-anon\nOPENAI_API_KEY=should-not-leak\n');chmodSync(f,0o600);
  const b=readJhnBootstrap(f);const command=buildJhnDenoCommand({bootstrap:b,probe:true});
  assert.equal(b.urlHost,'example.supabase.co');
  assert.equal(command.env.SUPABASE_ANON_KEY,'test-anon');
  assert.equal(Object.hasOwn(command.env,'OPENAI_API_KEY'),false);
  assert.equal(command.args.at(-1).endsWith('probe-jhn-vault.ts'),true);
  assert.equal(command.args.some(a=>a.includes('test-service-secret')),false);
  assert.equal(command.env.NASA_OBSERVER_URL,'http://127.0.0.1:8794');
  assert.ok(command.args.some(a=>a.includes('127.0.0.1:8794')));
  assert.ok(command.args.some(a=>a.includes('NASA_OBSERVER_URL')));
  assert.equal(command.env.NASA_COGENTIA_URL,'http://127.0.0.1:8790');
  assert.ok(command.args.some(a=>a.includes('127.0.0.1:8790')));
  assert.ok(command.args.some(a=>a.includes('NASA_COGENTIA_URL')));
  chmodSync(f,0o644);assert.throws(()=>readJhnBootstrap(f),/permissions_too_open/);
 }finally{rmSync(d,{recursive:true,force:true})}
});


test('explicit wake opt-in derives only a scoped relay credential, never passes the peer token',()=>{
 const oldEnabled=process.env.FRACTAFUNCTION_GITHUB_WAKE_ENABLED;
 const oldPeer=process.env.ONA_PEER_TOKEN;
 const bootstrap={urlHost:'example.supabase.co',env:{SUPABASE_URL:'https://example.supabase.co/',SUPABASE_SERVICE_ROLE_KEY:'test-service',SUPABASE_ANON_KEY:'test-anon'}};
 try{
  process.env.FRACTAFUNCTION_GITHUB_WAKE_ENABLED='1';
  delete process.env.ONA_PEER_TOKEN;
  assert.throws(()=>buildJhnDenoCommand({bootstrap}),/github_wake_peer_token_missing/);
  process.env.ONA_PEER_TOKEN='fixture-peer';
  const command=buildJhnDenoCommand({bootstrap});
  assert.equal(command.env.FRACTAFUNCTION_GITHUB_WAKE_ENABLED,'1');
  assert.match(command.env.FRACTAFUNCTION_GITHUB_WAKE_TOKEN,/^[a-f0-9]{64}$/);
  assert.equal(Object.hasOwn(command.env,'ONA_PEER_TOKEN'),false);
  assert.equal(command.args.some(a=>a.includes('fixture-peer')),false);
  assert.ok(command.args.some(a=>a.includes('FRACTAFUNCTION_GITHUB_WAKE_TOKEN')));
  delete process.env.FRACTAFUNCTION_GITHUB_WAKE_ENABLED;
  assert.equal(Object.hasOwn(buildJhnDenoCommand({bootstrap}).env,'FRACTAFUNCTION_GITHUB_WAKE_TOKEN'),false);
 }finally{
  if(oldEnabled===undefined)delete process.env.FRACTAFUNCTION_GITHUB_WAKE_ENABLED;else process.env.FRACTAFUNCTION_GITHUB_WAKE_ENABLED=oldEnabled;
  if(oldPeer===undefined)delete process.env.ONA_PEER_TOKEN;else process.env.ONA_PEER_TOKEN=oldPeer;
 }
});
