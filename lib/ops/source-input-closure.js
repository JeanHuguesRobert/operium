// M3: immutable static source-input evidence, not an execution admission.
// Node's own ESM parser discovers import/export requests without evaluating
// any of the inspected code. Dynamic imports, external packages, filesystem
// reads, command dispatch, package scope and runtime configuration require
// additional evidence before a consumer can be declared independent.
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isBuiltin} from 'node:module';
import {execFileSync} from 'node:child_process';
import * as vm from 'node:vm';
import {isDeepStrictEqual} from 'node:util';
import {lstatSync,fstatSync,realpathSync,readdirSync,openSync,readSync,closeSync,constants} from 'node:fs';

const sha=/^[a-f0-9]{40}$/;
const repoName=/^[A-Za-z0-9_.-]+$/;
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const validFile=file=>typeof file==='string'&&file.length<=4096&&
 !file.startsWith('/')&&!file.includes('\\')&&!file.includes('\0')&&
 !file.split('/').some(s=>!s||s==='.'||s==='..');
const requireInput=(condition,error)=>{if(!condition)throw Error('source_closure_'+error)};
export function gitBlobReader(root,revisions){
 requireInput(revisions&&Object.entries(revisions).length&&
  Object.entries(revisions).every(([name,rev])=>repoName.test(name)&&name!=='.'&&name!=='..'&&sha.test(rev)),'invalid_revisions');
 const env={PATH:process.env.PATH,HOME:process.env.HOME,LC_ALL:'C',GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1'};
 const trees=new Map();
 const git=(repo,args)=>execFileSync('git',['-C',path.join(root,repo),...args],
  {env,timeout:20000,maxBuffer:32*1024*1024});
 return (repo,file)=>{
  requireInput(Object.hasOwn(revisions,repo)&&validFile(file),'invalid_path');
  if(!trees.has(repo)){
   const records=git(repo,['ls-tree','-r','-z',revisions[repo]]).toString('utf8').split('\0').filter(Boolean);
   trees.set(repo,new Map(records.map(row=>{
    const i=row.indexOf('\t'),[mode,type,id]=row.slice(0,i).split(' ');
    return [row.slice(i+1),{mode,type,id}];
   })));
  }
  const entry=trees.get(repo).get(file);
  if(!entry)return null;
  requireInput(['100644','100755'].includes(entry.mode)&&entry.type==='blob'&&
   sha.test(entry.id),'non_regular_blob');
  const bytes=git(repo,['cat-file','blob',entry.id]);
  requireInput(bytes.length<=2*1024*1024,'blob_budget');
  return bytes;
 };
}
// Narrow exact workspace package resolution. Unrecognized conditional
// exports, patterns and generated outputs remain explicit boundaries.
export function qualifyWorkspaceSourceLink({caller,importer,dependency,subpath,committed,installed,target,observed}){
 requireInput(validFile(importer)&&typeof dependency==='string'&&
  /^@[^/]+\/[^/]+$/.test(dependency),'workspace_name');
 const declared=caller?.dependencies?.[dependency];
 requireInput(declared==='workspace:*','workspace_declaration');
 const edge=committed?.resolved?.importers?.[importer]?.dependencies?.[dependency];
 const actual=installed?.resolved?.importers?.[importer]?.dependencies?.[dependency];
 requireInput(edge?.specifier===declared&&typeof edge.version==='string'&&edge.version.startsWith('link:')&&
  isDeepStrictEqual(edge,actual)&&committed.policy&&installed.policy&&isDeepStrictEqual(committed.policy,installed.policy),'workspace_lock_link');
 const directory=path.posix.normalize(path.posix.join(importer,edge.version.slice(5)));
 requireInput(validFile(directory)&&directory===target.directory&&target.manifest?.name===dependency,'workspace_target');
 const manifest=target.manifest;
 let entry;
 if(Object.hasOwn(manifest,'exports')){
  const exports=manifest.exports;
  // Only exact, unconditional string exports in this evidence adapter.
  requireInput(exports&&typeof exports==='object'&&!Array.isArray(exports)&&
   Object.hasOwn(exports,subpath)&&typeof exports[subpath]==='string','workspace_export_unknown');
  entry=exports[subpath];
  requireInput(entry.startsWith('./'),'workspace_export_target');
 }else if(subpath!=='.'){
  requireInput(subpath.startsWith('./'),'workspace_subpath');entry=subpath;
 }else{
  requireInput(typeof manifest.main==='string','workspace_main_unknown');entry=manifest.main;
 }
 requireInput(!entry.split('/').includes('..')&&!entry.split('/').includes('node_modules'),'workspace_entry_path');
 const file=path.posix.join(directory,entry);
 requireInput(validFile(file)&&file.startsWith(directory+'/')&&
  /\.(?:js|mjs)$/.test(file)&&observed===file,'workspace_resolution_mismatch');
 return {file,manifest:directory+'/package.json',importer,dependency,subpath,
  lock_link:edge.version};
}
export function projectStaticSourceInputs({entries,revisions,read,maxFiles=600,resolveWorkspace}){
 requireInput(typeof vm.SourceTextModule==='function','native_parser_unavailable');
 requireInput(Array.isArray(entries)&&entries.length&&entries.length<=100&&
  Number.isSafeInteger(maxFiles)&&maxFiles>=1&&maxFiles<=2000,'entry_budget');
 const inputs=new Map(),edges=[],frontiers=[],visited=new Set();
 const workspaceLinks=[];
 let totalBytes=0;
 const readInput=(repo,file,kind,optional=false)=>{
  requireInput(Object.hasOwn(revisions,repo)&&validFile(file),'invalid_path');
  const key=repo+'/'+file;
  if(inputs.has(key)){
   const cached=inputs.get(key).bytes;
   requireInput(cached!==null||optional,'missing_blob');return cached;
  }
  requireInput(inputs.size<maxFiles,'graph_budget');
  const bytes=read(repo,file);
  if(bytes===null&&optional){inputs.set(key,{repo,file,kind,sha256:null,bytes:null});return null;}
  requireInput(Buffer.isBuffer(bytes),'missing_blob');
  totalBytes+=bytes.length;requireInput(totalBytes<=32*1024*1024,'byte_budget');
  inputs.set(key,{repo,file,kind,sha256:digest(bytes),bytes});return bytes;
 };
 const boundary=(from,specifier,reason)=>frontiers.push({from,specifier,reason});
 function visit(repo,file){
  const from=repo+'/'+file;
  if(visited.has(from))return;
  visited.add(from);
  const bytes=readInput(repo,file,'module');
  // Node ESM resolution also depends on package scope; record the nearest
  // package.json and absence of closer scopes. Ancestors above the repo are
  // outside this Git evidence and remain an explicit frontier.
  let dir=path.posix.dirname(file),scopeFile=null;
  for(;;){
   const scope=dir==='.'?'package.json':dir+'/package.json';
   const manifest=readInput(repo,scope,'package_scope',true);
   if(manifest!==null){scopeFile=scope;break;}
   if(dir==='.') {boundary(from,null,'external_package_scope');break;}
   dir=path.posix.dirname(dir);
  }
  if(!/\.(?:mjs|js)$/.test(file)){boundary(from,null,'non_esm_input');return;}
  const source=bytes.toString('utf8');
  requireInput(Buffer.from(source,'utf8').equals(bytes),'non_utf8_source');
  let module;
  try{module=new vm.SourceTextModule(source,{identifier:from});}
  catch{boundary(from,null,'parse_failed');return;}
  const requests=module.moduleRequests;
  requireInput(Array.isArray(requests),'native_parser_contract_unknown');
  for(const request of requests){
   const specifier=request.specifier;
   const attrs=request.attributes;
   const jsonImport=Object.keys(attrs).length===1&&attrs.type==='json';
   if(request.phase!=='evaluation'||(Object.keys(attrs).length&&!jsonImport)){
    boundary(from,specifier,'nonstandard_import');continue;
   }
   if(isBuiltin(specifier)){edges.push({from,to:specifier,kind:'node_builtin'});continue;}
   if(!/^\.\.?\//.test(specifier)||/[?#%\\]/.test(specifier)){
    if(resolveWorkspace&&scopeFile&&!jsonImport&&/^@[^/]+\/[^/]+(?:\/.*)?$/.test(specifier)){
     let proof;
     try{proof=resolveWorkspace({repo,file,scopeFile,specifier});}
     catch{boundary(from,specifier,'workspace_resolution_unqualified');continue;}
     if(proof){
      readInput(repo,proof.manifest,'package_scope');
      workspaceLinks.push({from,specifier,...proof});
      if(read(repo,proof.file)===null){
       boundary(from,specifier,'workspace_generated_or_untracked');continue;
      }
      edges.push({from,to:repo+'/'+proof.file,kind:'workspace_import'});
      visit(repo,proof.file);continue;
     }
    }
    boundary(from,specifier,'external_or_nonliteral_resolution');continue;
   }
   const target=path.posix.normalize(path.posix.join(path.posix.dirname(from),specifier));
   const slash=target.indexOf('/'),nextRepo=target.slice(0,slash),nextFile=target.slice(slash+1);
   if(slash<1||!Object.hasOwn(revisions,nextRepo)||!validFile(nextFile)){
    boundary(from,specifier,'outside_declared_repositories');continue;
   }
   if(jsonImport){
    if(!nextFile.endsWith('.json')){boundary(from,specifier,'unsupported_json_import');continue;}
    const data=readInput(nextRepo,nextFile,'json_module');
    try{JSON.parse(data.toString('utf8'));}catch{boundary(from,specifier,'invalid_json');}
    edges.push({from,to:target,kind:'static_json_import'});
   }else{
    edges.push({from,to:target,kind:'static_import'});
    visit(nextRepo,nextFile);
   }
  }
 }
 for(const entry of entries){
  requireInput(entry&&typeof entry.repo==='string'&&validFile(entry.file),'invalid_entry');
  visit(entry.repo,entry.file);
 }
 return {schema:'operium.static-source-inputs/v1',revisions,entries,
  inputs:[...inputs.values()].map(({bytes,...v})=>v).sort((a,b)=>(a.repo+'/'+a.file).localeCompare(b.repo+'/'+b.file)),
  edges:edges.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),
  workspaceLinks:workspaceLinks.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),
  frontiers:frontiers.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),
  // SourceTextModule enumerates static requests only. Even a zero-frontier
  // result does not prove that dynamic execution and data access are closed.
  dynamicInputsQualified:false,executionClosureQualified:false};
}
// Compare a bounded resource surface independently of repository revision.
 // A directory is one Git tree identity, not a list of all its descendants.
 // Selection of the roots remains a consumer contract, not an inference
 // that these are all runtime inputs. No worktree reads or module execution.
export function projectGitResourceSurface(root,repo,revision,paths){
 requireInput(repoName.test(repo)&&repo!=='.'&&repo!=='..'&&sha.test(revision),'invalid_revisions');
 requireInput(Array.isArray(paths)&&paths.length>0&&paths.length<=100&&
  paths.every(validFile)&&new Set(paths).size===paths.length,'resource_roots');
 const env={PATH:process.env.PATH,HOME:process.env.HOME,LC_ALL:'C',GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1'};
 const git=args=>execFileSync('git',['-C',path.join(root,repo),...args],
  {env,timeout:10000,maxBuffer:2*1024*1024}).toString('utf8');
 // Require the supplied SHA to name a commit, not a floating reference.
 requireInput(git(['cat-file','-t',revision]).trim()==='commit','resource_commit');
 const resources=paths.slice().sort().map(file=>{
  const rows=git(['--literal-pathspecs','ls-tree','-z',revision,'--',file]).split('\0').filter(Boolean);
  requireInput(rows.length===1,'resource_missing');
  const i=rows[0].indexOf('\t'),[mode,type,id]=rows[0].slice(0,i).split(' ');
  requireInput(rows[0].slice(i+1)===file&&sha.test(id)&&
   ((mode==='040000'&&type==='tree')||(['100644','100755'].includes(mode)&&type==='blob')),
   'resource_object');
  return {file,mode,type,id};
 });
 return {schema:'operium.git-resource-surface/v1',repo,revision,resources,
  surface_sha256:digest(Buffer.from(JSON.stringify(resources))),executionClosureQualified:false};
}
// Compare selected committed resources with their actual filesystem bytes.
// No Git index, ignore rules, stat cache or clean/smudge filters are trusted.
// Bounded point-in-time evidence only: neither an atomic filesystem snapshot
// nor proof of loaded code, future reads, or all execution dependencies.
export function observeGitResourceWorktree(root,repo,revision,paths){
 const surface=projectGitResourceSurface(root,repo,revision,paths);
 const base=path.resolve(root,repo);
 requireInput(realpathSync(base)===base,'resource_worktree_root');
 const env={PATH:process.env.PATH,HOME:process.env.HOME,LC_ALL:'C',GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1'};
 const git=args=>execFileSync('git',['-C',base,...args],
  {env,timeout:10000,maxBuffer:2*1024*1024}).toString('utf8');
 const expected=new Map(),dirs=new Set(),seen=new Set(),issues=[],stamps=new Map();
 let bytes=0,files=0,entries=0;
 const issue=(file,reason)=>{if(issues.length<100)issues.push({file,reason});};
 const stamp=s=>[s.dev,s.ino,s.mode,s.size,s.mtimeNs,s.ctimeNs].join(':');
 const stat=file=>lstatSync(file,{bigint:true});
 for(const r of surface.resources){
  const rows=git(['--literal-pathspecs','ls-tree','-r','-z',revision,'--',r.file]).split('\0').filter(Boolean);
  for(const row of rows){
   const i=row.indexOf('\t'),[mode,type,id]=row.slice(0,i).split(' '),file=row.slice(i+1);
   requireInput(validFile(file)&&(file===r.file||file.startsWith(r.file+'/'))&&sha.test(id),'resource_entry');
   requireInput(expected.size<2000||expected.has(file),'resource_file_budget');
   expected.set(file,{mode,type,id});
   if(!['100644','100755'].includes(mode)||type!=='blob')issue(file,'unsupported_committed_entry');
   for(let d=path.posix.dirname(file);d!=='.';d=path.posix.dirname(d))dirs.add(d);
  }
  if(r.type==='tree')dirs.add(r.file);
 }
 const visit=file=>{
  if(seen.has(file))return;
  seen.add(file);
  requireInput(++entries<=4000,'resource_entry_budget');
  const absolute=path.join(base,file);
  let s;
  try{s=stat(absolute);}catch(e){if(e.code==='ENOENT'){issue(file,'missing');return;}throw e;}
  if(s.isSymbolicLink()||realpathSync(absolute)!==absolute){issue(file,'non_regular_path');return;}
  stamps.set(file,stamp(s));
  if(s.isDirectory()){
   if(!dirs.has(file)){issue(file,'unexpected_directory');return;}
   for(const name of readdirSync(absolute).sort()){
    requireInput(validFile(name)&&!name.includes('/'),'resource_entry');
    visit(file+'/'+name);
   }
   return;
  }
  const e=expected.get(file);
  if(!s.isFile()||!e||e.type!=='blob'){issue(file,'unexpected_or_nonregular_file');return;}
  const size=Number(s.size);
  requireInput(Number.isSafeInteger(size)&&size<=2*1024*1024&&bytes+size<=32*1024*1024,'resource_byte_budget');
  const fd=openSync(absolute,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
   const first=fstatSync(fd,{bigint:true});
   if(!first.isFile()||stamp(first)!==stamp(s)){issue(file,'unstable_file');return;}
   const b=Buffer.alloc(size+1);let n=0;
   while(n<b.length){const count=readSync(fd,b,n,b.length-n,null);if(!count)break;n+=count;}
   if(n!==size||stamp(fstatSync(fd,{bigint:true}))!==stamp(first)){issue(file,'unstable_file');return;}
   bytes+=n;files++;
   const mode=(Number(s.mode)&0o100)?'100755':'100644';
   const id=createHash('sha1').update('blob '+n+'\0').update(b.subarray(0,n)).digest('hex');
   if(id!==e.id||mode!==e.mode)issue(file,'content_or_mode_changed');
  }finally{closeSync(fd);}
 };
 // Inspect ancestors without scanning their unrelated siblings.
 for(const r of surface.resources){
  let d=path.posix.dirname(r.file),safe=true;
  while(d!=='.'){
   const absolute=path.join(base,d);
   try{if(!stat(absolute).isDirectory()||realpathSync(absolute)!==absolute){safe=false;break;}}
   catch{safe=false;break;}
   d=path.posix.dirname(d);
  }
  if(safe)visit(r.file);else issue(r.file,'non_regular_ancestor');
 }
 for(const file of expected.keys())if(!seen.has(file))issue(file,'not_observed');
 for(const [file,before] of stamps){
  try{if(stamp(stat(path.join(base,file)))!==before)issue(file,'changed_during_observation');}
  catch{issue(file,'changed_during_observation');}
 }
 const head=git(['rev-parse','HEAD']).trim();
 return {schema:'operium.git-resource-worktree/v1',repo,revision,head,
  surface_sha256:surface.surface_sha256,files,bytes,issues,
  matchesCommittedResources:issues.length===0&&files===expected.size,
  headMatchesRevision:head===revision,executionClosureQualified:false};
}

export function compareGitResourceSurfaces(before,after){
 requireInput(before.repo===after.repo&&
  isDeepStrictEqual(before.resources.map(r=>r.file),after.resources.map(r=>r.file)),'resource_contract_changed');
 const changed=before.resources.filter((r,i)=>!isDeepStrictEqual(r,after.resources[i])).map(r=>r.file);
 return {sameResources:changed.length===0,changed,before:before.surface_sha256,after:after.surface_sha256,
  executionClosureQualified:false};
}

export function compareStaticSourceInputs(before,after){
 requireInput(isDeepStrictEqual(before.entries,after.entries),'entrypoints_changed');
 const key=v=>v.repo+'/'+v.file;
 const a=new Map(before.inputs.map(v=>[key(v),v])),b=new Map(after.inputs.map(v=>[key(v),v]));
 const changed=[...new Set([...a.keys(),...b.keys()])].sort()
  .filter(k=>!isDeepStrictEqual(a.get(k),b.get(k)));
 return {sameStaticInputs:changed.length===0&&isDeepStrictEqual(before.edges,after.edges)&&
  isDeepStrictEqual(before.frontiers,after.frontiers)&&isDeepStrictEqual(before.workspaceLinks,after.workspaceLinks),changed,
  beforeFiles:a.size,afterFiles:b.size,beforeFrontiers:before.frontiers.length,afterFrontiers:after.frontiers.length,
  dynamicInputsQualified:false,executionClosureQualified:false};
}
