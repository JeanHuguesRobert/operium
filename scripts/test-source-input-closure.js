import test from 'node:test';
import assert from 'node:assert/strict';
import {projectStaticSourceInputs,compareStaticSourceInputs} from '../lib/ops/source-input-closure.js';
const revisions={a:'a'.repeat(40),b:'b'.repeat(40)};
const entries=[{repo:'a',file:'src/start.js'}];
const fixture={
 'a/package.json':'{"type":"module"}','b/package.json':'{"type":"module"}',
 'a/src/start.js':"import 'node:fs'; export * from '../../b/x.js'; import './local.js';",
 'a/src/local.js':"export const value = 1; const lazy = () => import('./future.js');",
 'b/x.js':'export * from "./nested.js";','b/nested.js':'export const n=1;',
 'b/unrelated.js':'export const other=1;'
};
const project=files=>projectStaticSourceInputs({entries,revisions,read:(repo,file)=>
  Object.hasOwn(files,repo+'/'+file)?Buffer.from(files[repo+'/'+file]):null});
test('native parser follows imports and reexports across declared repositories without executing',()=>{
 const r=project({...fixture,'b/nested.js':'throw Error("must not run"); export const n=1;'});
 assert.equal(r.inputs.filter(x=>x.kind==='module').length,4);
 assert.ok(r.edges.some(e=>e.to==='b/nested.js'));
 assert.ok(r.edges.some(e=>e.to==='node:fs'));
 assert.equal(r.dynamicInputsQualified,false);
 assert.equal(r.executionClosureQualified,false);
});
test('independent source delta is distinct from changed static input or package scope',()=>{
 const a=project(fixture);
 assert.equal(compareStaticSourceInputs(a,project({...fixture,'b/unrelated.js':'changed'})).sameStaticInputs,true);
 assert.deepEqual(compareStaticSourceInputs(a,project({...fixture,'b/nested.js':'export const n=2;'})).changed,['b/nested.js']);
 assert.deepEqual(compareStaticSourceInputs(a,project({...fixture,'a/src/package.json':'{"type":"module"}'})).changed,['a/package.json','a/src/package.json']);
});
test('missing static input cannot yield positive evidence; external specifiers remain explicit',()=>{
 const missing={...fixture};delete missing['b/nested.js'];
 assert.throws(()=>project(missing),/source_closure_missing_blob/);
 const r=project({...fixture,'b/x.js':"import 'external-package'; import '../../../outside.js';"});
 assert.equal(r.frontiers.length,2);
 assert.equal(r.executionClosureQualified,false);
});

test('JSON import attributes preserve resource identity rather than hiding data inputs',()=>{
 const files={...fixture,'b/x.js':"import data from './data.json' with {type:'json'};",'b/data.json':'{"v":1}'};
 const a=project(files);
 assert.ok(a.edges.some(e=>e.kind==='static_json_import'&&e.to==='b/data.json'));
 assert.deepEqual(compareStaticSourceInputs(a,project({...files,'b/data.json':'{"v":2}'})).changed,['b/data.json']);
 assert.equal(a.executionClosureQualified,false);
});
