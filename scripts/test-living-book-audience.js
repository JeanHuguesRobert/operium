import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {gzipSync} from 'node:zlib';import {readPublicSurfaceAudience} from '../lib/node-agent/public-surface-audience-view.js';
import {observeBook,runScheduledHeartbeat,validateAudienceEnrollment} from './ops/observe-living-book-audience.mjs';
const now=Date.parse('2026-12-26T12:00:00Z');const p={schema:'living-book.audience-enrollment/v1',book_id:'fixture',canonical_host:'fixture.example'};
const row=(uri,status=200,method='GET',host=p.canonical_host)=>JSON.stringify({ts:now/1000-1,status,request:{host,uri,method}})+'\n';
test('safe counts across active and rotated files; assets and unsuccessful requests excluded',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'audience-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'access-2026-12-26.jsonl.gz'),gzipSync(row('/')+row('.pdf',206)+row('.epub',304)));
 fs.writeFileSync(path.join(dir,'access.jsonl'),row('.html')+row('')+row('.pdf',404)+row('.epub',200,'HEAD')+row('.html',200,'GET','other.example'));
 const r=observeBook(p,dir,{now});assert.equal(r.state,'partial');assert.deepEqual(r.counts,{pages:2,pdf:1,epub:1});assert.equal(r.canonical_url,'https://fixture.example/');assert.equal(r.history_durable,false);assert.equal(r.days.length,1);assert.doesNotMatch(JSON.stringify(r),/other.example|request.*uri/);
});
test('no evidence is unavailable, bad profile rejected, output budget bounded',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'audience-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'access.jsonl'),'');assert.equal(observeBook(p,dir,{now}).counts,null);assert.throws(()=>observeBook({...p,book_id:'../oops'},dir,{now}));
 fs.writeFileSync(path.join(dir,'access.jsonl'),row('/'));assert.equal(observeBook(p,dir,{now,maxBytes:1}).state,'unavailable');
});
test('one worker publishes independently for enrolled books, never raw request records',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'audience-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const configDir=path.join(root,'config'),logsDir=path.join(root,'logs'),stateDir=path.join(root,'state');fs.mkdirSync(configDir);fs.mkdirSync(path.join(logsDir,'fixture'),{recursive:true});fs.writeFileSync(path.join(configDir,'fixture.json'),JSON.stringify(p));fs.writeFileSync(path.join(logsDir,'fixture','access.jsonl'),JSON.stringify({ts:Date.now()/1000-1,status:200,request:{host:p.canonical_host,uri:'/',method:'GET',headers:{secret:'PRIVATE'}}})+'\n');
 const result=await runScheduledHeartbeat({configDir,logsDir,stateDir});assert.equal(result.ok,true);const raw=fs.readFileSync(path.join(stateDir,'fixture.json'),'utf8');assert.equal(JSON.parse(raw).counts.pages,1);assert.doesNotMatch(raw,/PRIVATE|headers/);
});


test('one observer and NASA federation accept book and exact-page contracts without relabeling',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'surfaces-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const configDir=path.join(root,'config'),logsDir=path.join(root,'logs'),stateDir=path.join(root,'state');fs.mkdirSync(configDir);const surface={schema:'public-surface.audience-enrollment/v1',surface_id:'nasa-public',canonical_host:'nasa.example',canonical_path:'/ops/dashboard'};
const rootSurface={schema:'public-surface.audience-enrollment/v1',surface_id:'oleole-public',canonical_host:'oleole.example',canonical_path:'/'};
 for(const [id,profile,uri] of [['fixture',p,'/'],['nasa-public',surface,'.html']]){fs.mkdirSync(path.join(logsDir,id),{recursive:true});fs.writeFileSync(path.join(configDir,id+'.json'),JSON.stringify(profile));fs.writeFileSync(path.join(logsDir,id,'access.jsonl'),JSON.stringify({ts:Date.now()/1000-1,status:200,request:{host:profile.canonical_host,uri,method:'GET'}})+'\n');}
 const r=await runScheduledHeartbeat({configDir,logsDir,stateDir});assert.equal(r.ok,true);const a=JSON.parse(fs.readFileSync(path.join(stateDir,'nasa-public.json'),'utf8'));assert.equal(a.schema,'public-surface.audience/v1');assert.equal(a.canonical_url,'https://nasa.example/ops/dashboard');assert.equal(a.counts.pages,1);assert.equal(a.book_id,undefined);
 const view=readPublicSurfaceAudience({hostname:'fracta2',configDir,stateDir});assert.equal(view.state,'observed');assert.deepEqual(view.items.map(x=>[x.kind,x.id,x.counts.pages]),[['book','fixture',1],['surface','nasa-public',1]]);
assert.equal(validateAudienceEnrollment(rootSurface).canonical_url,'https://oleole.example/');
 fs.unlinkSync(path.join(stateDir,'nasa-public.json'));const partial=readPublicSurfaceAudience({hostname:'fracta2',configDir,stateDir});assert.equal(partial.state,'partial');assert.equal(partial.items[1].counts,null);
 assert.equal(readPublicSurfaceAudience({hostname:'other',configDir,stateDir}).state,'remote_source');
});


test('activities and declared agent categories preserve historical uncertainty and separate probes',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'audience-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const entry=(method,status,agent,uri='/')=>JSON.stringify({ts:now/1000-1,status,request:{host:p.canonical_host,uri,method},...(agent===undefined?{}:{audience_agent:agent})})+'\n';
 fs.writeFileSync(path.join(dir,'access.jsonl'),entry('GET',200)+entry('GET',206,'synthetic_probe')+entry('HEAD',200,'synthetic_probe')+entry('GET',304,'claimed_gptbot')+entry('GET',404,'PRIVATE_TEST')+entry('GET',200,'unclassified',''));
 const r=observeBook(p,dir,{now});assert.equal(r.traffic.requests,5);assert.deepEqual(r.traffic.activities,{get_complete:1,get_partial:1,get_not_modified:1,head:1,other:1});assert.equal(r.traffic.agents.historical_unknown,2);assert.equal(r.traffic.agents.synthetic_probe,2);assert.equal(r.traffic.synthetic_activities.head,1);assert.equal(r.traffic.agents.claimed_gptbot,1);assert.equal(r.counts.pages,3);assert.doesNotMatch(JSON.stringify(r),/PRIVATE_TEST/);
});
