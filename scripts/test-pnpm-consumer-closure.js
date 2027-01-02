import test from 'node:test';
import assert from 'node:assert/strict';
import {stringify} from 'yaml';
import {comparePnpmConsumerLocks,projectPnpmConsumerLock} from '../lib/ops/pnpm-consumer-closure.js';
const dep=version=>({specifier:'*',version});
const fixture=()=>({lockfileVersion:'9.0',settings:{autoInstallPeers:true},overrides:{},
 importers:{
  'packages/a':{dependencies:{b:dep('link:../b'),x:dep('1.0.0(p@2.0.0)')},devDependencies:{dev:dep('1.0.0')}},
  'packages/b':{dependencies:{y:dep('1.0.0')}},
  'apps/unrelated':{dependencies:{z:dep('1.0.0')}}
 },
 packages:Object.fromEntries(['x@1.0.0','p@2.0.0','y@1.0.0','dev@1.0.0','z@1.0.0'].map(k=>[k,{resolution:{integrity:k}}])),
 snapshots:{'x@1.0.0(p@2.0.0)':{dependencies:{p:'2.0.0'}},'p@2.0.0':{},'y@1.0.0':{},'dev@1.0.0':{},'z@1.0.0':{}}
});
const roots=['packages/a'];
const compare=(a,b,o)=>comparePnpmConsumerLocks(stringify(a),stringify(b),roots,o);
test('unrelated importer and package change does not change selected resolved graph',()=>{
 const a=fixture(),b=structuredClone(a);b.packages['z@1.0.0'].resolution.integrity='new';
 b.importers['apps/unrelated'].dependencies.z.specifier='^1';
 const r=compare(a,b);assert.equal(r.sameResolvedClosure,true);assert.equal(r.policyEqual,true);
 assert.equal(r.executionClosureQualified,false);assert.equal(r.counts.after,3);
});
test('workspace and transitive peer changes affect the consumer',()=>{
 const a=fixture(),b=structuredClone(a);b.packages['p@2.0.0'].resolution.integrity='new';
 b.importers['packages/b'].dependencies.y.specifier='^1';
 const r=compare(a,b);assert.equal(r.sameResolvedClosure,false);
 assert.deepEqual(r.changedImporters,['packages/b']);assert.deepEqual(r.changedPackages,['p@2.0.0']);
});
test('dev graph explicitly selected for build; global policy remains distinct',()=>{
 const a=fixture(),b=structuredClone(a);b.packages['dev@1.0.0'].resolution.integrity='new';b.overrides.x='1.0.0';
 assert.equal(compare(a,b).sameResolvedClosure,true);assert.equal(compare(a,b).policyEqual,false);
 assert.equal(compare(a,b,{includeDev:true}).sameResolvedClosure,false);
});
test('unknown link, missing snapshot and unresolved peer context cannot prove a graph',()=>{
 for(const edit of [
  b=>b.importers['packages/a'].dependencies.b.version='link:../unknown',
  b=>delete b.snapshots['p@2.0.0'],
  b=>b.importers['packages/a'].dependencies.x.version='1.0.0(hash)',
  b=>b.importers['packages/a'].dependencies.x.version='npm:other@1.0.0'
 ]){const b=fixture();edit(b);assert.throws(()=>projectPnpmConsumerLock(stringify(b),roots),/pnpm_consumer_/)}
});

test('optional transitive dependency remains in scope even when not loaded',()=>{
 const a=fixture();
 a.snapshots['y@1.0.0'].optionalDependencies={z:'1.0.0'};
 const b=structuredClone(a);b.packages['z@1.0.0'].resolution.integrity='new';
 assert.deepEqual(compare(a,b).changedPackages,['z@1.0.0']);
});
test('manager identity is not inferred from installed graph alone',()=>{
 const a=fixture(),graph=stringify(a);
 const manager=stringify({importers:{'.':{packageManagerDependencies:{pnpm:dep('12.26.0')}}}});
 const committed=manager+'---\n'+graph;
 assert.equal(comparePnpmConsumerLocks(committed,committed,roots).managerEqual,true);
 const r=comparePnpmConsumerLocks(committed,graph,roots);
 assert.equal(r.sameResolvedClosure,true);assert.equal(r.managerEqual,false);
});
test('a build selects its actual development tool, not unrelated test tools or workspace dev dependencies',()=>{
 const a=fixture();
 a.importers['packages/a'].devDependencies.runner=dep('1.0.0');
 a.importers['packages/b'].devDependencies={runner:dep('1.0.0')};
 a.packages['runner@1.0.0']={resolution:{integrity:'runner'}};
 a.snapshots['runner@1.0.0']={};
 a.snapshots['dev@1.0.0'].optionalDependencies={z:'1.0.0'};
 a.snapshots['z@1.0.0'].optional=true;
 const opts={rootDevDependencies:['dev']},b=structuredClone(a);
 b.packages['runner@1.0.0'].resolution.integrity='new';
 const r=projectPnpmConsumerLock(stringify(a),roots,opts);
 assert.deepEqual(Object.keys(r.resolved.importers['packages/a'].devDependencies),['dev']);
 assert.equal(r.resolved.importers['packages/b'].devDependencies,undefined);
 assert.ok(r.resolved.snapshots['z@1.0.0'].optional);
 assert.equal(compare(a,b,opts).sameResolvedClosure,true);
 assert.equal(compare(a,b,{includeDev:true}).sameResolvedClosure,false);
 b.packages['z@1.0.0'].resolution.integrity='new';
 assert.equal(compare(a,b,opts).sameResolvedClosure,false);
 assert.throws(()=>compare(a,b,{rootDevDependencies:['missing']}),/missing_dev_root/);
 assert.throws(()=>compare(a,b,{includeDev:true,...opts}),/invalid_dev_selection/);
 b.snapshots['z@1.0.0'].optional='yes';
 assert.throws(()=>compare(a,b,opts),/unsupported_snapshot/);
});
