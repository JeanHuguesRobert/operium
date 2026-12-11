import test from 'node:test';
import assert from 'node:assert/strict';
import {projectConvergence,projectPeerConvergence,latestReceipt,readNodeConvergence} from '../lib/node-agent/convergence-view.js';
const now=Date.parse('2026-12-11T10:40:00Z');
const detail={state:'current',converged:true,observed_at:new Date(now-3000).toISOString(),desired_version:'1.0.22',installed_version:'1.0.22',loaded_version:'1.0.22',desired_revision:'a'.repeat(40),installed_revision:'a'.repeat(40),secret:'do-not-project'};
const project=d=>projectConvergence(d,{component:'navigation-extension',source:'test',now});
test('fresh evidence requires all three versions and revision; stale is not convergence',()=>{
 assert.equal(project(detail).converged,true);
 assert.equal(project({...detail,loaded_version:'1.0.21'}).converged,false);
 assert.equal(project({...detail,state:'reload_requested'}).converged,false);
 assert.equal(project({...detail,observed_at:new Date(now-601000).toISOString()}).state,'stale');
 assert.equal(project({...detail,observed_at:new Date(now+1000).toISOString()}).converged,null);
 assert.equal(project(null).state,'unconfirmed');
 assert.equal(Object.hasOwn(project(detail),'secret'),false);
});
test('read only typed observations and retain last valid receipt',()=>{
 const line=JSON.stringify({event:'operium.convergence.observed.v1',detail});
 assert.deepEqual(latestReceipt('noise\n'+line+'\n{"event":"other"}'),detail);
});
test('local identity selects only its enrolled source',async()=>{
 const db={prepare:()=>({get:()=>undefined})};
 const reads=[];
 const result=await readNodeConvergence({hostname:'i7-thinkpad-jhr'},db,{now,readOwnerReceipt:async s=>{reads.push(s);return detail}});
 assert.deepEqual(reads,['windows-owner-receipt']);assert.equal(result.items[0].converged,true);
 assert.equal((await readNodeConvergence({hostname:'other'},db,{now})).items.length,0);
});

test('fleet rechecks freshness and never forwards arbitrary peer fields',()=>{
 const c={...projectConvergence(detail,{component:'navigation-extension',source:'windows-owner-receipt',now}),secret:'hidden'};
 const view={schema:'operium.node.convergence.v1',items:[c]};
 assert.equal(projectPeerConvergence(view,now).items[0].converged,true);
 assert.equal(projectPeerConvergence(view,now+700000).items[0].converged,null);
 assert.equal(Object.hasOwn(projectPeerConvergence(view,now).items[0],'secret'),false);
});
