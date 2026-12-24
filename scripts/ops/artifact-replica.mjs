// Operium #21: bounded Store & Forward for existing flat COP artifact bindings.
// The receiver's verified inventory is the acknowledgement, not a second DB.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { gzipSync,gunzipSync } from 'node:zlib';
import { execFile,execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
const exec=promisify(execFile);
const kinds=['objects','refs'];
const hex=/^[a-f0-9]{64}$/;
const stageName='.incoming-cop-artifacts.json.gz';
const workspace=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const sha=b=>createHash('sha256').update(b).digest('hex');
const sshOptions=['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=8','-o','ServerAliveInterval=10','-o','ServerAliveCountMax=2'];
const quote=s=>"'"+s.replaceAll("'","'\"'\"'")+"'";
const psQuote=s=>"'"+s.replaceAll("'","''")+"'";
function assertPrivateRoot(root){
  const stat=fs.lstatSync(root);
  if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('artifact_root_not_directory');
  if(process.platform!=='win32'){
    if((stat.mode&0o077)!==0||stat.uid!==process.getuid())throw Error('artifact_root_not_private');
  }else{
    const script=`$ErrorActionPreference='Stop';$a=Get-Acl -LiteralPath ${psQuote(root)};$s=[System.Security.Principal.WindowsIdentity]::GetCurrent().User;if(-not $a.AreAccessRulesProtected -or @($a.Access).Count -ne 1 -or $a.Access[0].IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -ne $s.Value){exit 1}`;
    execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,stdio:'ignore',timeout:15000});
  }
  for(const kind of kinds){const s=fs.lstatSync(path.join(root,kind));if(!s.isDirectory()||s.isSymbolicLink())throw Error('artifact_binding_not_directory');}
  try {const s=fs.lstatSync(path.join(root,stageName));if(!s.isFile()||s.isSymbolicLink())throw Error('invalid_stage');}catch(e){if(e.code!=='ENOENT')throw e;}
}
export async function bindings(root,repoRoot=workspace){
  assertPrivateRoot(root);
  const {createFsArtifactStore}=await import(pathToFileURL(path.join(repoRoot,'inseme/packages/cop-core/src/cop-event-artifacts.js')).href);
  return Object.fromEntries(kinds.map(kind=>[kind,createFsArtifactStore({rootDir:path.join(root,kind),layout:'flat',suffix:kind==='objects'?'.json.gz':'.json',compression:kind==='objects'?'gzip':'none',sidecars:false,contentType:'application/json'})]));
}
const ref=h=>'artifact:file:sha256:'+h;
export function inventory(root,stores){
  const result={objects:[],refs:[]};
  // Snapshot references before objects: a concurrently captured new reference
  // can only name objects published before that reference.
  for(const kind of ['refs','objects']){
    const re=kind==='objects'?/^([a-f0-9]{64})\.json\.gz$/:/^([a-f0-9]{64})\.json$/;
    for(const entry of fs.readdirSync(path.join(root,kind),{withFileTypes:true})){
      const m=entry.name.match(re);if(!m)continue;
      if(!entry.isFile()||entry.isSymbolicLink()||!stores[kind].get(ref(m[1])))throw Error('artifact_inventory_invalid');
      result[kind].push(m[1]);
    }
    result[kind].sort();
  }
  return result;
}
function validInventory(value){
  return value&&kinds.every(k=>Array.isArray(value[k])&&value[k].every(h=>typeof h==='string'&&hex.test(h))&&new Set(value[k]).size===value[k].length);
}
export function missing(local,remote){
  if(!validInventory(local)||!validInventory(remote))throw Error('invalid_inventory');
  return kinds.flatMap(kind=>{const have=new Set(remote[kind]);return local[kind].filter(h=>!have.has(h)).map(h=>({kind,sha256:h}));});
}
export function makePack(stores,items){
  return gzipSync(Buffer.from(JSON.stringify({schema:'cop.artifact-replica/v1',entries:items.map(i=>({...i,body:stores[i.kind].get(ref(i.sha256)).body.toString('base64')}))}))); 
}
export function importPack(stores,bytes,expected){
  if(!hex.test(expected)||sha(bytes)!==expected)throw Error('transfer_digest_mismatch');
  const p=JSON.parse(gunzipSync(bytes,{maxOutputLength:64*1024*1024}));
  if(p.schema!=='cop.artifact-replica/v1'||!Array.isArray(p.entries)||p.entries.length>32)throw Error('invalid_transfer_pack');
  const entries=p.entries.map(e=>{if(!kinds.includes(e.kind)||!hex.test(e.sha256)||typeof e.body!=='string')throw Error('invalid_transfer_entry');const body=Buffer.from(e.body,'base64');if(sha(body)!==e.sha256)throw Error('transfer_object_mismatch');return {...e,body};});
  if(new Set(entries.map(e=>e.kind+':'+e.sha256)).size!==entries.length)throw Error('duplicate_transfer_entry');
  // Validate all contents before any writes. Objects precede manifests.
  for(const kind of kinds)for(const e of entries.filter(x=>x.kind===kind)){
    const p=stores[kind].put(e.body);if(p.payload_hash!=='sha256:'+e.sha256||!stores[kind].get(ref(e.sha256)))throw Error('artifact_import_failed');
  }
  return {ack:expected,objects:entries.filter(e=>e.kind==='objects').length,refs:entries.filter(e=>e.kind==='refs').length};
}
function validatePeer(p){
  if(!p||!/^[-a-zA-Z0-9_.]+$/.test(p.host)||p.host.startsWith('-')||!['unix','windows'].includes(p.platform)||![p.root,p.repo_root].every(s=>typeof s==='string'&&/^[a-zA-Z0-9_./:-]+$/.test(s)&&!s.split('/').includes('..')&&(s.startsWith('/')||/^[A-Z]:\//.test(s))))throw Error('invalid_replica_peer');
}
async function remote(peer,op,arg=''){
  const script=peer.repo_root+'/operium/scripts/ops/artifact-replica.mjs';
  const argv=[script,op,peer.root,peer.repo_root,...(arg?[arg]:[])];
  const command=peer.platform==='windows'?'powershell.exe -NoProfile -NonInteractive -EncodedCommand '+Buffer.from(`$ErrorActionPreference='Stop'; & node ${argv.map(psQuote).join(' ')}; exit $LASTEXITCODE`,'utf16le').toString('base64'):'node '+argv.map(quote).join(' ');
  const r=await exec('ssh',[...sshOptions,peer.host,command],{timeout:45000,maxBuffer:4*1024*1024});return JSON.parse(r.stdout);
}
// Only fixed categories cross the diagnostic boundary. SSH stderr may
// contain private addresses, paths, or credentials and is never retained.
export function replicaFailure(error){
  if(error?.killed===true||error?.code==='ETIMEDOUT')return 'timeout';
  if(error?.code==='ENOENT')return 'executable_unavailable';
  if(error?.code===255)return 'ssh_failed';
  if(typeof error?.code==='number')return 'remote_exit_nonzero';
  if(error instanceof SyntaxError)return 'invalid_response';
  const known=new Set(['invalid_replica_peer','invalid_inventory','transfer_pack_too_large',
    'invalid_peer_ack','replica_incomplete','artifact_inventory_invalid','transfer_digest_mismatch',
    'invalid_transfer_pack','invalid_transfer_entry','transfer_object_mismatch','duplicate_transfer_entry',
    'artifact_import_failed']);
  return known.has(error?.message)?error.message:'unclassified_failure';
}
export async function forwardPeer({root,stores,local,peer,remoteCall=remote,send,onPhase=()=>{}}){
  onPhase('validate_peer');validatePeer(peer);
  onPhase('initial_inventory');const planned=missing(local,await remoteCall(peer,'inventory'));
  const sendPack=send|| (async bytes=>{
    const tmp=await fsp.mkdtemp(path.join(path.dirname(root),'.replica-send-'));
    try{const file=path.join(tmp,'pack.gz');await fsp.writeFile(file,bytes,{mode:0o600});await exec('scp',['-q',...sshOptions,file,peer.host+':'+peer.root+'/'+stageName],{timeout:45000,maxBuffer:64*1024});}
    finally{await fsp.rm(tmp,{recursive:true,force:true});}
  });
  let transferred=0,bytes=0;
  for(let i=0;i<planned.length;i+=32){
    onPhase('pack');const items=planned.slice(i,i+32);const pack=makePack(stores,items),digest=sha(pack);
    if(pack.length>64*1024*1024)throw Error('transfer_pack_too_large');
    onPhase('transfer');await sendPack(pack,peer);onPhase('import_receipt');const ack=await remoteCall(peer,'import',digest);
    if(ack.ack!==digest||ack.objects!==items.filter(x=>x.kind==='objects').length||ack.refs!==items.filter(x=>x.kind==='refs').length)throw Error('invalid_peer_ack');
    transferred+=items.length;bytes+=pack.length;
  }
  onPhase('final_inventory');if(missing(local,await remoteCall(peer,'inventory')).length)throw Error('replica_incomplete');
  return {transferred,bytes};
}
export async function forward(root,repoRoot,peers,{remoteCall=remote,send}={}){
  const stores=await bindings(root,repoRoot),local=inventory(root,stores);
  const results=await Promise.all(peers.map(async (peer,index)=>{
    let phase='validate_peer';
    try{return {peer_index:index,ok:true,...await forwardPeer({root,stores,local,peer,remoteCall,send,onPhase:p=>{phase=p;}})};}
    catch(error){return {peer_index:index,ok:false,phase,reason:replicaFailure(error),transferred:0,bytes:0};}
  }));
  return {ok:results.every(r=>r.ok),peers:results.length,verified:results.filter(r=>r.ok).length,failed:results.filter(r=>!r.ok).length,transferred:results.reduce((n,r)=>n+r.transferred,0),bytes:results.reduce((n,r)=>n+r.bytes,0),objects:local.objects.length,refs:local.refs.length,
    failures:results.filter(r=>!r.ok).map(({peer_index,phase,reason})=>({peer_index,phase,reason}))};
}
async function main(){
  const [op,root,repoRoot,arg]=process.argv.slice(2);if(!path.isAbsolute(root)||!path.isAbsolute(repoRoot))throw Error('absolute_paths_required');
  const stores=await bindings(root,repoRoot);
  if(op==='inventory')console.log(JSON.stringify(inventory(root,stores)));
  else if(op==='import'){
    const p=path.join(root,stageName),s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.size>64*1024*1024)throw Error('invalid_stage');
    const ack=importPack(stores,fs.readFileSync(p),arg);fs.unlinkSync(p);console.log(JSON.stringify(ack));
  }else throw Error('invalid_operation');
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e.code||e.message);process.exitCode=1;});
