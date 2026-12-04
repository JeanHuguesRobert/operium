import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inspectNpmEnvironment } from '../lib/ops/npm-environment.js';
const cli = fileURLToPath(new URL('../bin/operium.js', import.meta.url));
async function fixture(t, changes={}) {
  const repo = await mkdtemp(path.join(tmpdir(),'operium-npm-env-'));
  t.after(()=>rm(repo,{recursive:true,force:true}));
  const manifest={name:'fixture',version:'1.0.0',dependencies:{runtime:'^1.0.0'},devDependencies:{runner:'^2.0.0'},scripts:{test:'exit 99'},...changes};
  const lock={lockfileVersion:3,packages:{'':{...manifest},'node_modules/runtime':{version:'1.1.0'},'node_modules/runner':{version:'2.2.0',dev:true}}};
  const save=async(name,value)=>{await mkdir(path.dirname(path.join(repo,name)),{recursive:true});await writeFile(path.join(repo,name),JSON.stringify(value));};
  await save('package.json',manifest);await save('package-lock.json',lock);
  return {repo,manifest,lock,save,install:(name,version)=>save('node_modules/'+name+'/package.json',{name,version})};
}
test('production dependencies can pass while development and test are missing',async t=>{
  const f=await fixture(t);await f.install('runtime','1.1.0');
  const prod=await inspectNpmEnvironment({...f,profile:'production'});
  assert(prod.ok);assert.deepEqual(prod.plan.install_argv,['npm','ci','--omit=dev','--no-audit','--no-fund','--ignore-scripts']);
  for(const profile of ['development','test']){
    const result=await inspectNpmEnvironment({...f,profile});assert(!result.ok);assert.equal(result.checks.find(c=>c.name==='runner').state,'missing');assert(result.plan.install_argv.includes('--include=dev'));
  }
});
test('exact lock pin rather than compatible range; test script not executed',async t=>{
  const f=await fixture(t);await f.install('runtime','1.1.0');await f.install('runner','2.3.0');
  let r=await inspectNpmEnvironment({...f,profile:'test'});assert(!r.ok);assert.equal(r.checks.find(c=>c.name==='runner').state,'version_mismatch');
  await f.install('runner','2.2.0');r=await inspectNpmEnvironment({...f,profile:'test'});assert(r.ok);assert.deepEqual(r.plan.test_argv,['npm','test']);assert.equal(r.plan.execution,'not_performed');
});
test('test profile requires declared test script',async t=>{
  const f=await fixture(t,{scripts:{}});await f.install('runtime','1.1.0');await f.install('runner','2.2.0');
  const r=await inspectNpmEnvironment({...f,profile:'test'});assert(r.direct_dependencies_ready);assert(!r.ok);assert.equal(r.plan.test_argv,null);
});
test('reject inconsistent manifest and lock, including changed dev spec in production',async t=>{
  const f=await fixture(t);f.manifest.devDependencies.runner='^3.0.0';await f.save('package.json',f.manifest);
  await assert.rejects(inspectNpmEnvironment({...f,profile:'production'}),/manifest_lockfile_mismatch:devDependencies/);
});
test('reject unsupported package manager/workspace and missing explicit profile',async t=>{
  const f=await fixture(t,{packageManager:'pnpm@10.0.0'});
  await assert.rejects(inspectNpmEnvironment({...f,profile:'test'}),/standalone_npm_project_required/);
  await assert.rejects(inspectNpmEnvironment({repo:f.repo}),/explicit_profile/);
  f.manifest.packageManager='npm@12.0.0';f.manifest.workspaces=['packages/*'];await f.save('package.json',f.manifest);
  await assert.rejects(inspectNpmEnvironment({...f,profile:'test'}),/standalone_npm_project_required/);
});
test('optional package not falsely treated as required, scripts explicitly opt in',async t=>{
  const f=await fixture(t,{optionalDependencies:{runtime:'^1.0.0'}});await f.install('runner','2.2.0');
  const r=await inspectNpmEnvironment({...f,profile:'test',allowProjectScripts:true});assert(r.ok);assert.equal(r.checks.length,1);assert(!r.plan.install_argv.includes('--ignore-scripts'));
});
test('CLI returns typed JSON and distinct readiness/argument exit codes; no writes',async t=>{
  const f=await fixture(t);const original=await readFile(path.join(f.repo,'package-lock.json'));
  const run=args=>spawnSync(process.execPath,[cli,'environment','inspect','--repo',f.repo,...args],{encoding:'utf8'});
  const missing=run(['--profile','test']);assert.equal(missing.status,1,missing.stderr);assert.equal(JSON.parse(missing.stdout).schema,'operium.npm-environment.v1');
  const bad=run([]);assert.equal(bad.status,2,bad.stderr);
  await f.install('runtime','1.1.0');const ready=run(['--profile','production','--human']);assert.equal(ready.status,0,ready.stderr);assert.match(ready.stdout,/direct checks passed/);
  assert.deepEqual(await readFile(path.join(f.repo,'package-lock.json')),original);
});

test('pnpm workspace: pins, peer auto-installation, duplicate dev and override',async t=>{
  const {inspectPnpmEnvironment}=await import('../lib/ops/pnpm-environment.js');
  const {symlink}=await import('node:fs/promises');
  const f=await fixture(t,{packageManager:'pnpm@10.28.2',dependencies:{runtime:'^1'},devDependencies:{runtime:'^1',runner:'^2'},peerDependencies:{peer:'^3'}});
  await f.save('packages/lib/package.json',{name:'lib',version:'1.0.0',dependencies:{root:'workspace:*'}});
  await f.save('pnpm-lock.yaml',{lockfileVersion:'9.0',settings:{autoInstallPeers:true},overrides:{runner:'2.2.0'},importers:{
    '.':{dependencies:{runtime:{specifier:'^1',version:'1.1.0'},peer:{specifier:'^3',version:'3.0.0'}},devDependencies:{runner:{specifier:'2.2.0',version:'2.2.0(peer@3.0.0)'}}},
    'packages/lib':{dependencies:{root:{specifier:'workspace:*',version:'link:../..'}}}
  }});
  await f.install('runtime','1.1.0');await f.install('peer','3.0.0');await f.install('runner','2.1.0');
  await mkdir(path.join(f.repo,'packages/lib/node_modules'),{recursive:true});
  await symlink(f.repo,path.join(f.repo,'packages/lib/node_modules/root'),'dir');
  let r=await inspectPnpmEnvironment({repo:f.repo,profile:'test'});
  assert.equal(r.schema,'operium.pnpm-environment.v1');assert.equal(r.checks.length,4);assert(!r.ok);
  assert.equal(r.checks.find(c=>c.name==='runner').state,'version_mismatch');
  await f.install('runner','2.2.0');r=await inspectPnpmEnvironment({repo:f.repo,profile:'test'});assert(r.ok);
  assert.equal(r.plan.execution,'not_performed');assert(r.plan.install_argv.includes('--frozen-lockfile'));
  assert((await inspectPnpmEnvironment({repo:f.repo,profile:'production'})).ok);
  f.manifest.dependencies.runtime='^9';await f.save('package.json',f.manifest);
  await assert.rejects(inspectPnpmEnvironment({repo:f.repo,profile:'test'}),/manifest_lockfile_mismatch/);
});

test('pnpm 12 multi-document lock: validate toolchain separately from application pins',async t=>{
  const {inspectPnpmEnvironment}=await import('../lib/ops/pnpm-environment.js');
  const f=await fixture(t,{packageManager:'pnpm@12.26.0'});
  const lock={lockfileVersion:'9.0',importers:{'.':{dependencies:{runtime:{specifier:'^1.0.0',version:'1.1.0'}},devDependencies:{runner:{specifier:'^2.0.0',version:'2.2.0'}}}}};
  const tools={lockfileVersion:'9.0',importers:{'.':{packageManagerDependencies:{pnpm:{specifier:'12.26.0',version:'12.26.0'}}}}};
  const save=()=>writeFile(path.join(f.repo,'pnpm-lock.yaml'),'---\n'+JSON.stringify(tools)+'\n---\n'+JSON.stringify(lock)+'\n');
  await save();await f.install('runtime','1.1.0');await f.install('runner','2.2.0');
  const r=await inspectPnpmEnvironment({repo:f.repo,profile:'test'});
  assert(r.ok);assert.equal(r.toolchain.version,'12.26.0');assert.equal(r.checks.length,2);
  tools.importers['.'].packageManagerDependencies.pnpm.version='12.25.0';await save();
  await assert.rejects(inspectPnpmEnvironment({repo:f.repo,profile:'test'}),/pnpm_toolchain_lock_mismatch/);
});
