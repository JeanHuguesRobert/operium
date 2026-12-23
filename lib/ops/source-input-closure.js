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
export function projectStaticSourceInputs({entries,revisions,read,maxFiles=600}){
 requireInput(typeof vm.SourceTextModule==='function','native_parser_unavailable');
 requireInput(Array.isArray(entries)&&entries.length&&entries.length<=100&&
  Number.isSafeInteger(maxFiles)&&maxFiles>=1&&maxFiles<=2000,'entry_budget');
 const inputs=new Map(),edges=[],frontiers=[],visited=new Set();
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
  let dir=path.posix.dirname(file);
  for(;;){
   const scope=dir==='.'?'package.json':dir+'/package.json';
   const manifest=readInput(repo,scope,'package_scope',true);
   if(manifest!==null)break;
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
  frontiers:frontiers.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),
  // SourceTextModule enumerates static requests only. Even a zero-frontier
  // result does not prove that dynamic execution and data access are closed.
  dynamicInputsQualified:false,executionClosureQualified:false};
}
export function compareStaticSourceInputs(before,after){
 requireInput(isDeepStrictEqual(before.entries,after.entries),'entrypoints_changed');
 const key=v=>v.repo+'/'+v.file;
 const a=new Map(before.inputs.map(v=>[key(v),v])),b=new Map(after.inputs.map(v=>[key(v),v]));
 const changed=[...new Set([...a.keys(),...b.keys()])].sort()
  .filter(k=>!isDeepStrictEqual(a.get(k),b.get(k)));
 return {sameStaticInputs:changed.length===0&&isDeepStrictEqual(before.edges,after.edges)&&
  isDeepStrictEqual(before.frontiers,after.frontiers),changed,
  beforeFiles:a.size,afterFiles:b.size,beforeFrontiers:before.frontiers.length,afterFrontiers:after.frontiers.length,
  dynamicInputsQualified:false,executionClosureQualified:false};
}
