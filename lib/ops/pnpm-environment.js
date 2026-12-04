import {readFile, realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import YAML from 'yaml';

const json = async file => JSON.parse(await readFile(file,'utf8'));
const within = (root,target) => target===root || target.startsWith(root+path.sep);
const namePattern = /^(?:@[a-zA-Z0-9._-]+\/)?[a-zA-Z0-9._-]+$/;
const fields=['dependencies','devDependencies','optionalDependencies'];

export async function inspectPnpmEnvironment({repo,profile,allowProjectScripts=false}={}) {
  if(!repo || !['production','development','test'].includes(profile)) throw Error('repo_and_explicit_profile_required');
  const cwd=await realpath(repo);
  const manifest=await json(path.join(cwd,'package.json'));
  if(!/^pnpm@\d/.test(manifest.packageManager||'')) throw Error('explicit_pnpm_version_required');
  const bytes=await readFile(path.join(cwd,'pnpm-lock.yaml'));
  const docs=YAML.parseAllDocuments(bytes.toString());
  if(docs.some(d=>d.errors.length))throw Error('invalid_pnpm_lockfile_yaml');
  const sections=docs.map(d=>d.toJS());
  let toolchain=null,lock;
  if(sections.length===1){[lock]=sections;}
  else if(sections.length===2){
    const [tools,dependencies]=sections;
    const pin=tools?.importers?.['.']?.packageManagerDependencies?.pnpm;
    const expected=manifest.packageManager.slice(5);
    if(String(tools?.lockfileVersion)!=='9.0'||pin?.specifier!==expected||pin?.version!==expected)
      throw Error('pnpm_toolchain_lock_mismatch');
    lock=dependencies;
    toolchain={package_manager:'pnpm',version:pin.version,locked:true};
  }else throw Error('unsupported_pnpm_lockfile_document_count');
  if(String(lock.lockfileVersion)!=='9.0'||!lock.importers?.['.']) throw Error('pnpm_lockfile_v9_required');
  const checks=[], projects=[];
  for(const [key,importer] of Object.entries(lock.importers)){
    const dir=await realpath(path.resolve(cwd,key));
    if(!within(cwd,dir))throw Error('importer_outside_workspace');
    const m=await json(path.join(dir,'package.json'));
    const test=typeof m.scripts?.test==='string'&&!!m.scripts.test.trim();
    projects.push({importer:key,project:m.name??null,test_script_declared:test});
    for(const field of fields){
      const declared={...m[field]}, locked=importer[field]||{};
      // pnpm collapses duplicate dev declarations into runtime dependencies,
      // and autoInstallPeers may materialize peer dependencies in the importer.
      if(field==='devDependencies')for(const [n,s] of Object.entries(declared))
        if(m.dependencies?.[n]===s && importer.dependencies?.[n])delete declared[n];
      if(field==='dependencies'&&lock.settings?.autoInstallPeers)
        for(const [n,s] of Object.entries(m.peerDependencies||{}))
          if(!Object.hasOwn(declared,n)&&Object.hasOwn(locked,n))declared[n]=s;
      if(Object.keys(declared).length!==Object.keys(locked).length||
        Object.entries(declared).some(([n,s])=>locked[n]?.specifier!==(lock.overrides?.[n]??s)))
        throw Error('manifest_lockfile_mismatch:'+key+':'+field);
      if(field==='optionalDependencies'||(field==='devDependencies'&&profile==='production'))continue;
      for(const [name,record] of Object.entries(locked)){
        if(Object.hasOwn(m.optionalDependencies||{},name))continue;
        if(!namePattern.test(name)||name.split('/').some(s=>s==='.'||s==='..'))throw Error('invalid_dependency_name');
        const installed=path.join(dir,'node_modules',name);
        const pin=record.version;
        let expected,actual=null;
        if(typeof pin==='string'&&pin.startsWith('link:')){
          expected=await realpath(path.resolve(dir,pin.slice(5)));
          if(!within(cwd,expected))throw Error('workspace_link_outside_root');
          try{actual=await realpath(installed);}catch(e){if(e.code!=='ENOENT')throw e;}
          if(actual!==null)await json(path.join(actual,'package.json'));
        }else{
          const match=typeof pin==='string'&&pin.match(/^(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)(?:\(|$)/);
          if(!match)throw Error('unsupported_pnpm_pin:'+key+':'+name);
          expected=match[1];
          try{actual=(await json(path.join(installed,'package.json'))).version??null;}catch(e){if(e.code!=='ENOENT')throw e;}
        }
        checks.push({importer:key,name,expected,actual,state:actual===null?'missing':actual===expected?'matching':'version_mismatch'});
      }
    }
  }
  const install=['pnpm','install','--frozen-lockfile',...(profile==='production'?['--prod']:['--prod=false'])];
  if(!allowProjectScripts)install.push('--ignore-scripts');
  const test=projects.some(p=>p.test_script_declared);
  const ready=checks.every(c=>c.state==='matching');
  return {schema:'operium.pnpm-environment.v1',repository:cwd,project:manifest.name??null,
    package_manager:manifest.packageManager,toolchain,profile,node_version:process.version,
    lockfile_sha256:createHash('sha256').update(bytes).digest('hex'),
    scope:'direct_locked_package_versions_and_workspace_links_only',projects,checks,
    direct_dependencies_ready:ready,test_script_declared:test,ok:ready&&(profile!=='test'||test),
    plan:{cwd,install_argv:install,test_argv:profile==='test'&&test?['pnpm','-r','test']:null,
      project_scripts_requested:allowProjectScripts,execution:'not_performed',
      prerequisites:['authorized_disposable_or_inactive_workspace','adequate_storage_and_resource_budget','trusted_lockfile_and_project','declared_package_manager_version']}};
}
