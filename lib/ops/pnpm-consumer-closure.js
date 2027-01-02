// M3: read-only projection of an explicitly declared pnpm consumer graph.
// A package-lock projection is NOT a complete execution-input proof.
// Never use this alone to admit a deployment or ignore workspace policy.
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {parseAllDocuments} from 'yaml';

const map=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const own=(o,k)=>map(o)&&Object.hasOwn(o,k);
const fail=reason=>{throw Error('pnpm_consumer_'+reason)};
function parseLock(text){
 const docs=parseAllDocuments(text);
 if(docs.some(d=>d.errors.length))fail('invalid_yaml');
 const objects=docs.map(d=>d.toJS());
 const graph=objects.at(-1);
 if(![1,2].includes(objects.length)||String(graph?.lockfileVersion)!=='9.0'||
    !map(graph.importers)||!map(graph.packages)||!map(graph.snapshots))fail('unsupported_lock');
 return {graph,manager:objects.length===2?objects[0]:null};
}
const fields=['dependencies','optionalDependencies','devDependencies'];
const namePattern=/^(?:@[^/@()]+\/)?[^/@()]+$/;
const versionPattern=/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.+-]+)?$/;
function snapshotKey(key){
 const base=key.split('(')[0],at=base.lastIndexOf('@');
 if(at<=0||!namePattern.test(base.slice(0,at))||!versionPattern.test(base.slice(at+1)))
  fail('unsupported_resolution');
 // Peer contexts are preserved and followed, not stripped from identity.
 const peers=[];
 let i=base.length;
 while(i<key.length){
  if(key[i]!=='(')fail('unsupported_peer_context');
  const begin=++i;let depth=1;
  for(;i<key.length&&depth;i++){
   if(key[i]==='(')depth++;
   else if(key[i]===')')depth--;
  }
  if(depth||i-1===begin)fail('unsupported_peer_context');
  peers.push(key.slice(begin,i-1));
 }
 return {base,peers};
}
export function projectPnpmConsumerLock(text,roots,{includeDev=false,rootDevDependencies=[]}={}){
 const {graph,manager}=parseLock(text);
 if(!Array.isArray(roots)||!roots.length||roots.length>128||
    roots.some(r=>typeof r!=='string'||!own(graph.importers,r)))fail('missing_root');
 if(typeof includeDev!=='boolean'||!Array.isArray(rootDevDependencies)||
    rootDevDependencies.length>128||rootDevDependencies.some(n=>typeof n!=='string'||!namePattern.test(n))||
    new Set(rootDevDependencies).size!==rootDevDependencies.length||(includeDev&&rootDevDependencies.length))
  fail('invalid_dev_selection');
 const rootSet=new Set(roots);
 const selectedDev=[...rootDevDependencies].sort();
 for(const root of rootSet)
  if(selectedDev.some(n=>!own(graph.importers[root].devDependencies,n)))fail('missing_dev_root');
 const importers=Object.create(null),packages=Object.create(null),snapshots=Object.create(null);
 const seenI=new Set(),seenS=new Set();
 const charge=()=>{if(seenI.size+seenS.size>20000)fail('graph_budget')};
 function visitImporter(id){
  if(seenI.has(id))return;
  seenI.add(id);charge();
  const entry=graph.importers[id];
  if(!map(entry)||Object.keys(entry).some(k=>!fields.includes(k)))
   fail('unsupported_importer');
  const selected=fields.filter(k=>k!=='devDependencies'||includeDev||(rootSet.has(id)&&selectedDev.length));
  importers[id]=Object.fromEntries(selected.filter(k=>own(entry,k)).map(k=>{
   if(!map(entry[k]))fail('invalid_dependencies');
   return [k,k==='devDependencies'&&!includeDev?
    Object.fromEntries(selectedDev.map(n=>[n,entry[k][n]])):entry[k]];
  }));
  for(const field of selected){
   if(!own(importers[id],field))continue;
   for(const [name,dep] of Object.entries(importers[id][field])){
    if(!namePattern.test(name)||!map(dep)||typeof dep.specifier!=='string'||
       typeof dep.version!=='string')fail('invalid_importer_edge');
    if(dep.version.startsWith('link:')){
     const rel=dep.version.slice(5);
     const target=path.posix.normalize(path.posix.join(id,rel));
     if(!rel||path.posix.isAbsolute(rel)||target==='..'||target.startsWith('../')||
        !own(graph.importers,target))fail('unknown_workspace_link');
     visitImporter(target);
    }else visitSnapshot(name+'@'+dep.version);
   }
  }
 }
 function visitSnapshot(key){
  if(seenS.has(key))return;
  seenS.add(key);charge();
  const {base,peers}=snapshotKey(key);
  if(!own(graph.snapshots,key)||!own(graph.packages,base))fail('missing_snapshot');
  const snap=graph.snapshots[key],pkg=graph.packages[base];
  if(!map(snap)||!map(pkg)||
     Object.keys(snap).some(k=>!['dependencies','optionalDependencies','transitivePeerDependencies','optional'].includes(k))||
     (own(snap,'optional')&&typeof snap.optional!=='boolean'))
   fail('unsupported_snapshot');
  snapshots[key]=snap;packages[base]=pkg;
  for(const peer of peers)visitSnapshot(peer);
  for(const field of ['dependencies','optionalDependencies']){
   if(!own(snap,field))continue;
   if(!map(snap[field]))fail('invalid_dependencies');
   for(const [name,version] of Object.entries(snap[field])){
    if(!namePattern.test(name)||typeof version!=='string')fail('invalid_snapshot_edge');
    visitSnapshot(name+'@'+version);
   }
  }
 }
 for(const root of [...new Set(roots)].sort())visitImporter(root);
 const policy=Object.fromEntries(Object.entries(graph).filter(([k])=>!['importers','packages','snapshots'].includes(k)));
 return {schema:'operium.pnpm-consumer-lock/v1',roots:[...new Set(roots)].sort(),includeDev,rootDevDependencies:selectedDev,
  resolved:{importers,packages,snapshots},policy,manager};
}
export function comparePnpmConsumerLocks(before,after,roots,options={}){
 const a=projectPnpmConsumerLock(before,roots,options),b=projectPnpmConsumerLock(after,roots,options);
 const sameResolvedClosure=isDeepStrictEqual(a.resolved,b.resolved);
 // Installed locks omit the package-manager document. Do not equate that
 // absence with a verified manager version; qualify it through the worker.
 const policyEqual=isDeepStrictEqual(a.policy,b.policy);
 const managerEqual=a.manager!==null&&b.manager!==null&&isDeepStrictEqual(a.manager,b.manager);
 const changed=(x,y)=>[...new Set([...Object.keys(x),...Object.keys(y)])].sort()
  .filter(k=>!own(x,k)||!own(y,k)||!isDeepStrictEqual(x[k],y[k]));
 return {schema:a.schema,roots:a.roots,includeDev:a.includeDev,rootDevDependencies:a.rootDevDependencies,sameResolvedClosure,policyEqual,managerEqual,
  changedImporters:changed(a.resolved.importers,b.resolved.importers),
  changedPackages:changed(a.resolved.packages,b.resolved.packages),
  changedSnapshots:changed(a.resolved.snapshots,b.resolved.snapshots),
  counts:{before:Object.keys(a.resolved.snapshots).length,after:Object.keys(b.resolved.snapshots).length},
  // Even an identical lock slice does not establish source/build/runtime closure.
  executionClosureQualified:false};
}
