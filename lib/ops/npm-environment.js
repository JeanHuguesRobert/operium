import { readFile, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { inspectPnpmEnvironment } from './pnpm-environment.js';

const profiles = ['production', 'development', 'test'];
const dependencyName = /^(?:@[a-zA-Z0-9._-]+\/)?[a-zA-Z0-9._-]+$/;
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const sameMap = (a={}, b={}) => {
  const entries = Object.entries(a);
  return entries.length === Object.keys(b).length && entries.every(([name, value]) => b[name] === value);
};

export async function inspectProjectEnvironment(options={}) {
  if(!options.repo)throw Error('repo_and_explicit_profile_required');
  const manifest=await json(path.join(options.repo,'package.json'));
  return manifest.packageManager?.startsWith('pnpm@')
    ? inspectPnpmEnvironment(options) : inspectNpmEnvironment(options);
}

// Read-only evidence. Never install, import project code, or execute scripts.
// Direct package manifests are not a proof of transitive/runtime readiness.
export async function inspectNpmEnvironment({repo, profile, allowProjectScripts=false}={}) {
  if (!repo || !profiles.includes(profile)) throw Error('repo_and_explicit_profile_required');
  const cwd = await realpath(repo);
  const manifest = await json(path.join(cwd, 'package.json'));
  if (manifest.workspaces || (manifest.packageManager && !manifest.packageManager.startsWith('npm@')))
    throw Error('standalone_npm_project_required');
  const lockBytes = await readFile(path.join(cwd, 'package-lock.json'));
  const lock = JSON.parse(lockBytes);
  const root = lock.packages?.[''];
  if (![2,3].includes(lock.lockfileVersion) || !root) throw Error('npm_lockfile_v2_or_v3_required');
  for (const field of ['dependencies','devDependencies','optionalDependencies','peerDependencies']) {
    if (!sameMap(manifest[field], root[field])) throw Error('manifest_lockfile_mismatch:'+field);
  }
  if (manifest.name !== root.name || manifest.version !== root.version)
    throw Error('manifest_lockfile_identity_mismatch');
  const required = {...manifest.dependencies, ...(profile === 'production' ? {} : manifest.devDependencies)};
  for (const name of Object.keys(manifest.optionalDependencies || {})) delete required[name];
  const checks = [];
  for (const name of Object.keys(required).sort()) {
    if (!dependencyName.test(name) || name.split('/').some(s=>s==='.'||s==='..')) throw Error('invalid_dependency_name');
    const locked = lock.packages['node_modules/'+name];
    if (!locked?.version || locked.link) throw Error('unsupported_direct_dependency:'+name);
    let actual=null;
    try { actual=(await json(path.join(cwd,'node_modules',name,'package.json'))).version ?? null; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    checks.push({name, expected:locked.version, actual,
      state:actual===null?'missing':actual===locked.version?'matching':'version_mismatch'});
  }
  const install=['npm','ci',profile==='production'?'--omit=dev':'--include=dev','--no-audit','--no-fund'];
  if (!allowProjectScripts) install.push('--ignore-scripts');
  const test = typeof manifest.scripts?.test==='string' && manifest.scripts.test.trim()!=='';
  const directReady = checks.every(c=>c.state==='matching');
  return {
    schema:'operium.npm-environment.v1', repository:cwd, project:manifest.name??null,
    profile, node_version:process.version, lockfile_sha256:createHash('sha256').update(lockBytes).digest('hex'),
    scope:'direct_locked_package_versions_only', checks,
    direct_dependencies_ready:directReady, test_script_declared:test,
    ok:directReady && (profile!=='test'||test),
    plan:{cwd, install_argv:install, test_argv:profile==='test'&&test?['npm','test']:null,
      project_scripts_requested:allowProjectScripts, execution:'not_performed',
      prerequisites:['authorized_disposable_or_inactive_workspace','adequate_storage_and_resource_budget','trusted_lockfile_and_project']}
  };
}

export function formatNpmEnvironment(result){
  const counts=result.checks.reduce((out,c)=>(out[c.state]++,out),{matching:0,missing:0,version_mismatch:0});
  const lines=[`${result.project??result.repository} — ${result.profile}: ${result.ok?'direct checks passed':'not ready'}`,
    `Direct dependencies: ${counts.matching} matching, ${counts.missing} missing, ${counts.version_mismatch} version mismatch`,
    ...result.checks.filter(c=>c.state!=='matching').map(c=>`  ${c.importer ? c.importer + ':' : ''}${c.name}: ${c.state} (expected ${c.expected}, installed ${c.actual??'none'})`),
    `Install plan: ${result.plan.install_argv.join(' ')}`,
    ...(result.plan.test_argv?[`Validation plan: ${result.plan.test_argv.join(' ')}`]:[]),
    'Read-only: no installation or test executed; direct package checks are not runtime validation.'];
  if(result.profile==='test'&&!result.test_script_declared)lines.push('Missing test script.');
  return lines.join('\n');
}
