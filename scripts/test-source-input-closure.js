import test from 'node:test';
import assert from 'node:assert/strict';
import {projectStaticSourceInputs,compareStaticSourceInputs,qualifyWorkspaceSourceLink,projectGitResourceSurface,compareGitResourceSurfaces,observeGitResourceWorktree} from '../lib/ops/source-input-closure.js';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,symlinkSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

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

const workspaceFixture=()=>{
 const graph={resolved:{importers:{'packages/a':{dependencies:{'@x/b':{specifier:'workspace:*',version:'link:../b'}}}}},policy:{lockfileVersion:'9.0'}};
 return {caller:{dependencies:{'@x/b':'workspace:*'}},importer:'packages/a',dependency:'@x/b',subpath:'./api',
  committed:structuredClone(graph),installed:structuredClone(graph),
  target:{directory:'packages/b',manifest:{name:'@x/b',exports:{'./api':'./src/api.js'}}},
  observed:'packages/b/src/api.js'};
};
test('workspace source link requires manifest, exact lock edge, export and observed resolution',()=>{
 const f=workspaceFixture();
 assert.equal(qualifyWorkspaceSourceLink(f).file,'packages/b/src/api.js');
 for(const change of [
  f=>f.caller.dependencies['@x/b']='*',
  f=>f.installed.resolved.importers['packages/a'].dependencies['@x/b'].version='link:../c',
  f=>f.installed.policy.lockfileVersion='8.0',
  f=>f.target.manifest.name='@x/c',
  f=>f.target.manifest.exports['./api']={import:'./src/api.js'},
  f=>f.observed='packages/b/src/other.js',
  f=>{f.target.manifest.exports['./api']='./src/../other.js';f.observed='packages/b/other.js';}
 ]){const x=workspaceFixture();change(x);assert.throws(()=>qualifyWorkspaceSourceLink(x),/source_closure_workspace_/);}
 const main=workspaceFixture();main.subpath='.';main.target.manifest={name:'@x/b',main:'dist/index.js'};main.observed='packages/b/dist/index.js';
 assert.equal(qualifyWorkspaceSourceLink(main).file,'packages/b/dist/index.js');
});
test('workspace source traversal retains generated output as a distinct boundary',()=>{
 const files={...fixture,'a/src/start.js':"import '@x/b/api';"};
 const run=(file)=>projectStaticSourceInputs({entries,revisions,read:(repo,p)=>
  Object.hasOwn(files,repo+'/'+p)?Buffer.from(files[repo+'/'+p]):null,
  resolveWorkspace:()=>({file,manifest:'package.json',importer:'src',dependency:'@x/b'})});
 files['a/api.js']='export const x=1;';
 const a=run('api.js');assert.equal(a.workspaceLinks.length,1);assert.ok(a.edges.some(e=>e.kind==='workspace_import'));
 const b=run('dist/index.js');assert.equal(b.frontiers[0].reason,'workspace_generated_or_untracked');
 assert.equal(b.executionClosureQualified,false);
});

test('resource surface compares immutable trees and blobs, not repository revision or dirty worktree',()=>{
 const root=mkdtempSync(path.join(tmpdir(),'operium-resource-surface-')),repo='fixture',dir=path.join(root,repo);
 mkdirSync(dir);mkdirSync(path.join(dir,'runtime'));
 const git=args=>execFileSync('git',['-C',dir,...args],{encoding:'utf8'}).trim();
 const write=(f,v)=>writeFileSync(path.join(dir,f),v);
 const commit=message=>{git(['add','--all']);git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm',message]);return git(['rev-parse','HEAD']);};
 try{
  git(['init','-q']);write('runtime/module.js','export const x=1;');write('package.json','{"type":"module"}');write('other.txt','a');
  const a=commit('first'),paths=['runtime','package.json'];
  const first=projectGitResourceSurface(root,repo,a,paths);
  write('other.txt','b');const b=commit('unrelated');
  const second=projectGitResourceSurface(root,repo,b,paths.slice().reverse());
  assert.equal(compareGitResourceSurfaces(first,second).sameResources,true);
  assert.notEqual(first.revision,second.revision);
  write('runtime/module.js','export const x=2;');
  assert.equal(compareGitResourceSurfaces(second,projectGitResourceSurface(root,repo,b,paths)).sameResources,true);
  const c=commit('runtime');
  const changed=compareGitResourceSurfaces(second,projectGitResourceSurface(root,repo,c,paths));
  assert.deepEqual(changed.changed,['runtime']);assert.equal(changed.executionClosureQualified,false);
  write('package.json','{"type":"commonjs"}');const d=commit('scope');
  assert.deepEqual(compareGitResourceSurfaces(projectGitResourceSurface(root,repo,c,paths),projectGitResourceSurface(root,repo,d,paths)).changed,['package.json']);
  assert.throws(()=>projectGitResourceSurface(root,repo,d,['missing']),/resource_missing/);
  assert.throws(()=>compareGitResourceSurfaces(first,projectGitResourceSurface(root,repo,d,['runtime'])),/resource_contract_changed/);
  symlinkSync('runtime',path.join(dir,'alias'));const e=commit('alias');
  assert.throws(()=>projectGitResourceSurface(root,repo,e,['alias']),/resource_object/);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('resource worktree evidence checks bytes, modes, ignored files and links without requiring unrelated cleanliness',()=>{
 const root=mkdtempSync(path.join(tmpdir(),'operium-resource-worktree-')),repo='fixture',dir=path.join(root,repo);
 mkdirSync(dir);mkdirSync(path.join(dir,'runtime'));mkdirSync(path.join(dir,'runtime/sub'));
 const git=args=>execFileSync('git',['-C',dir,...args],{encoding:'utf8'}).trim();
 const write=(f,v)=>writeFileSync(path.join(dir,f),v);
 try{
  git(['init','-q']);git(['config','core.filemode','false']);
  write('runtime/sub/module.js','export const x=1;');write('package.json','{"type":"module"}');
  write('.gitignore','*.cache\n');write('other.txt','a');
  git(['add','--all']);git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture']);
  const rev=git(['rev-parse','HEAD']),paths=['runtime','package.json'];
  const observe=()=>observeGitResourceWorktree(root,repo,rev,paths);
  assert.equal(observe().matchesCommittedResources,true);
  write('other.txt','changed');write('outside.cache','ignored');
  assert.equal(observe().matchesCommittedResources,true);
  write('runtime/sub/module.js','export const x=2;');
  assert.equal(observe().matchesCommittedResources,false);
  write('runtime/sub/module.js','export const x=1;');
  chmodSync(path.join(dir,'runtime/sub/module.js'),0o755);
  assert.equal(observe().matchesCommittedResources,false);
  chmodSync(path.join(dir,'runtime/sub/module.js'),0o644);
  write('runtime/hidden.cache','ignored');
  assert.ok(observe().issues.some(x=>x.file==='runtime/hidden.cache'));
  rmSync(path.join(dir,'runtime/hidden.cache'));
  rmSync(path.join(dir,'runtime/sub/module.js'));
  symlinkSync('../../other.txt',path.join(dir,'runtime/sub/module.js'));
  assert.ok(observe().issues.some(x=>x.reason==='non_regular_path'));
  rmSync(path.join(dir,'runtime/sub/module.js'));
  assert.ok(observe().issues.some(x=>x.reason==='missing'||x.reason==='not_observed'));
  assert.equal(observe().executionClosureQualified,false);
 }finally{rmSync(root,{recursive:true,force:true});}
});
