import test from 'node:test';
import assert from 'node:assert/strict';
import {readCorpusTraffic,renderCorpusTraffic} from '../lib/node-agent/corpus-traffic-view.js';
import {handleNasaPortal} from '../lib/node-agent/nasa-portal.js';
const now=Date.parse('2026-12-26T12:00:00Z');
const fixture={updated_at:new Date(now-30000).toISOString(),days:{'2026-12-25':{requests:5,methods:{GET:4,HEAD:1,other:0},agents:{claimed_gptbot:5},representations:{raw:5},responses:{success:5},routes:{corpus_resource:5},referrals:{none:5}},'2026-12-26':{requests:4,methods:{GET:4,HEAD:0,other:0},agents:{unclassified:4},representations:{html:4},responses:{success:4},routes:{corpus_resource:4},referrals:{none:4},documents:{counts:{'/repo/a.md':3},other:1}}}};
test('canonical source, unknown days, exact totals and partial document coverage',async()=>{
 const r=await readCorpusTraffic({hostname:'fracta2',now,readReport:(file,opts)=>{assert.equal(file,'/var/lib/cogentia/state/public-corpus/discovery-counts.json');assert.equal(opts.strict,true);return fixture;}});
 assert.equal(r.state,'observed');assert.equal(r.totals.requests,9);assert.deepEqual(r.totals.methods,{GET:8,HEAD:1,other:0});assert.equal(r.days.length,30);assert.equal(r.days[0].requests,null);assert.equal(r.document_summary.observed_days,1);assert.deepEqual(r.document_summary.top_tracked,[{path:'/repo/a.md',requests:3}]);assert.equal(r.document_summary.other_requests,1);assert.match(renderCorpusTraffic(r),/9 requêtes observées/);assert.match(renderCorpusTraffic(r),/https:\/\/corpus\.fractavolta\.com\/repo\/a\.md/);
 assert.equal((await readCorpusTraffic({hostname:'fracta2',now:now+600000,readReport:()=>fixture})).state,'stale');
 assert.equal((await readCorpusTraffic({hostname:'other',now,readReport:()=>assert.fail()})).state,'remote_source');
 assert.equal((await readCorpusTraffic({hostname:'fracta2',now,readReport:()=>{throw Error('secret file');}})).state,'unavailable');
});
test('NASA traffic routes use existing read boundary and no-store',async()=>{
 for(const [canRead,status] of [[false,401],[true,200]]){
  const res={writeHead(s,h){this.status=s;this.headers=h;},end(v){this.body=String(v);}};
  assert.equal(await handleNasaPortal({method:'GET'},res,new URL('http://localhost/nasa/traffic.json'),{config:{hostname:'other',bind:'0.0.0.0'},hasReadAuth:()=>canRead}),true);
  assert.equal(res.status,status);if(canRead){assert.equal(res.headers['Cache-Control'],'no-store');assert.equal(JSON.parse(res.body).state,'remote_source');}
 }
});
