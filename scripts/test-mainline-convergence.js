import test from 'node:test';
import assert from 'node:assert/strict';
import {convergenceDecision} from './ops/mainline-convergence.js';
import {resolveNodeJobs} from '../lib/node-agent/job-registry.js';
const a='a'.repeat(40),b='b'.repeat(40);
test('current, changed and invalid revisions',()=>{
  assert.equal(convergenceDecision(a,a),'current');assert.equal(convergenceDecision(a,b),'deploy');
  assert.throws(()=>convergenceDecision('main',a),/invalid_revision/);
});
test('pilot is explicitly enabled on the owning node only',()=>{
  const node={resource_id:'resource://fracta2',mainline_convergence:{enabled:true,services:['mcp-cogentia.service']}};
  const jobs=(catalogueNode,hostname,env={})=>resolveNodeJobs({catalogueNode,hostname,env});
  assert.equal(jobs(node,'fracta2').find(j=>j.job_id==='convergence:mcp-cogentia').interval_ms,180000);
  assert.equal(jobs(node,'other').length,0);
  assert.equal(jobs({...node,mainline_convergence:{enabled:false}},'fracta2').length,0);
  assert.equal(jobs(node,'fracta2',{ONA_JOBS:'0'}).length,0);
});
