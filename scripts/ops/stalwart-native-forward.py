#!/usr/bin/env python3
"""Forward completed Stalwart SQLite native backups; retain source until policy says otherwise.

The source's native manifest is the durable queue. SSH is the existing transport;
the receiver acknowledges only a verified content-addressed reference.
No message decoding, credentials, backup database, or source pruning.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import stat
import subprocess
import tempfile

NAME = re.compile(r"backup-\d{8}T\d{6}Z(?:-\d+)?")
HEX = re.compile(r"[0-9a-f]{64}")
SSH_OPTIONS = ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
               "-o", "ConnectTimeout=8", "-o", "ServerAliveInterval=10",
               "-o", "ServerAliveCountMax=2"]

RECEIVER = r"""
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
const {name,files}=spec.ref;
const hash=b=>createHash('sha256').update(b).digest('hex');
const hex=/^[a-f0-9]{64}$/;
const root=spec.testRoot || path.join(os.homedir(),'operium-handoffs',...spec.destination.split('/'));
function directory(p) {
  const s=fs.lstatSync(p); assert(s.isDirectory()&&!s.isSymbolicLink(),'not a real directory');
}
function regular(p) {
  const s=fs.lstatSync(p); assert(s.isFile()&&!s.isSymbolicLink(),'not a regular file'); return s;
}
function verified(p,f) {
  if(!fs.existsSync(p)) return false;
  return regular(p).size===f.bytes && hash(fs.readFileSync(p))===f.sha256;
}
function exactFiles(a,b) {
  return Array.isArray(a)&&a.length===b.length&&b.every((f,i)=>['path','sha256','object','bytes'].every(k=>a[i]?.[k]===f[k]));
}
assert(/^backup-\d{8}T\d{6}Z(?:-\d+)?$/.test(name));
assert(files.length>1&&files[0].path==='manifest.json');
for(const f of files) {
  assert(hex.test(f.sha256)&&f.object===f.sha256+'.native');
  assert(Number.isSafeInteger(f.bytes)&&f.bytes>0);
  assert(f.path==='manifest.json'||/^data\/database\.sqlite\/\d{6}$/.test(f.path));
}
directory(root);
for(const d of ['objects','refs','inbox']) directory(path.join(root,d));
const manifest=files[0].sha256;
const stage=path.join(root,'inbox','forward-'+manifest);
const obj=f=>path.join(root,'objects',f.object);
const staged=f=>path.join(stage,f.object);
const refBytes=Buffer.from(JSON.stringify(spec.ref,null,2)+'\n');
const refName=hash(refBytes)+'.json';
const refs=path.join(root,'refs');
function existing() {
  for(const n of fs.readdirSync(refs).filter(n=>/^[a-f0-9]{64}\.json$/.test(n))) {
    const p=path.join(refs,n);regular(p);const b=fs.readFileSync(p);
    assert(hash(b)+'.json'===n,'reference hash mismatch');
    const r=JSON.parse(b);
    if(r.format===spec.ref.format&&r.name===name&&exactFiles(r.files,files)) {
      for(const f of files) assert(verified(obj(f),f),'acknowledged object damaged');
      return n;
    }
  }
  return null;
}
function finish(ref) {
  if(fs.existsSync(stage)) {directory(stage);fs.rmSync(stage,{recursive:true});}
  console.log(JSON.stringify({ack:ref,manifest,objects:files.length}));
}
const old=existing();
if(old) finish(old);
else if(spec.mode==='plan') {
  if(!fs.existsSync(stage)) fs.mkdirSync(stage);
  directory(stage);
  const missing=[];
  for(const f of files) {
    if(fs.existsSync(obj(f))) assert(verified(obj(f),f),'stored object damaged');
    else if(!verified(staged(f),f)) missing.push(f.object);
  }
  console.log(JSON.stringify({manifest,missing:[...new Set(missing)],stage:stage.replaceAll('\\','/')}));
} else if(spec.mode==='commit') {
  directory(stage);
  for(const f of files) {
    if(fs.existsSync(obj(f))) assert(verified(obj(f),f),'stored object damaged');
    else assert(verified(staged(f),f),'incomplete or damaged transfer');
  }
  for(const f of files) {
    if(!fs.existsSync(obj(f))) fs.renameSync(staged(f),obj(f));
    assert(verified(obj(f),f),'published object damaged');
  }
  const dst=path.join(refs,refName);
  if(!fs.existsSync(dst)) {
    const tmp=dst+'.tmp-'+randomBytes(8).toString('hex');
    fs.writeFileSync(tmp,refBytes,{flag:'wx'});
    fs.renameSync(tmp,dst);
  }
  assert(hash(fs.readFileSync(dst))+'.json'===refName,'reference mismatch');
  finish(refName);
} else throw Error('unknown mode');
"""

def regular(path):
    if not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError(f"Not a regular file: {path.name}")
    return path

def directory(path):
    if not stat.S_ISDIR(path.lstat().st_mode):
        raise ValueError(f"Not a real directory: {path.name}")
    return path

def digest(path):
    regular(path)
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()

def inventory(path):
    directory(path)
    mpath = regular(path / "manifest.json")
    m = json.loads(mpath.read_bytes())
    if m["version"] != 1 or m["name"] != path.name or m["backend"] != "sqlite":
        raise ValueError("Unsupported native manifest")
    if len(m["files"]) != 1 or m["files"][0]["name"] != "database.sqlite":
        raise ValueError("Unexpected SQLite backup file layout")
    f = m["files"][0]
    directory(path / "data")
    directory(path / "data" / "database.sqlite")
    entries = [("manifest.json", mpath.stat().st_size)]
    if not f["chunks"] or sum(c["len"] for c in f["chunks"]) != f["size"]:
        raise ValueError("Invalid native chunk lengths")
    for i, c in enumerate(f["chunks"]):
        if not HEX.fullmatch(c["hash"]) or not 0 < c["len"] <= 8 * 1024 * 1024:
            raise ValueError("Invalid native chunk metadata")
        entries.append((f"data/database.sqlite/{i:06}", c["stored"]))
    files = []
    for rel, size in entries:
        p = regular(path / rel)
        if p.stat().st_size != size or size <= 0:
            raise ValueError("Incomplete native backup")
        sha = digest(p)
        files.append(dict(path=rel, sha256=sha, object=sha+".native", bytes=size))
    return dict(format="operium.stalwart-native-backup/v1", name=path.name,
                files=files, verification=dict(transport_sha256=True))

def receiver_input(ref, mode, destination, test_root=None):
    spec = dict(ref=ref, mode=mode, destination=destination)
    if test_root is not None:
        spec["testRoot"] = str(test_root)
    return "const spec="+json.dumps(spec)+";\n"+RECEIVER

def command(args, code=None, timeout=90):
    return subprocess.run(args, input=code, text=True, capture_output=True,
                          check=True, timeout=timeout).stdout

def as_user(user):
    if user == pwd.getpwuid(os.geteuid()).pw_name:
        return []
    if os.geteuid() != 0:
        raise PermissionError("Transport user requires owner execution")
    return ["/usr/sbin/runuser", "-u", user, "--"]

def remote(args, ref, mode):
    output = command(as_user(args.transport_user)+["ssh",*SSH_OPTIONS,
                     args.ssh_target,"node","--input-type=module","-"],
                     receiver_input(ref,mode,args.destination))
    r = json.loads(output)
    if r.get("manifest") != ref["files"][0]["sha256"]:
        raise ValueError("Receiver manifest identity mismatch")
    return r

def forward(args, path):
    ref = inventory(path)
    plan = remote(args,ref,"plan")
    if not plan.get("ack"):
        by_object = {f["object"]:f for f in ref["files"]}
        missing = plan["missing"]
        if not isinstance(missing,list) or not set(missing)<=set(by_object):
            raise ValueError("Unexpected receiver object request")
        # No shell interpolation or arbitrary remote path from the receiver.
        remote_stage = plan["stage"]
        suffix = "/operium-handoffs/"+args.destination+"/inbox/forward-"+ref["files"][0]["sha256"]
        if not re.fullmatch(r"[A-Za-z]:/[A-Za-z0-9_./-]+",remote_stage) or not remote_stage.endswith(suffix):
            raise ValueError("Unexpected receiver staging path")
        if missing:
            owner = pwd.getpwnam(args.transport_user)
            with tempfile.TemporaryDirectory(prefix="stalwart-forward-") as tmp:
                root = Path(tmp)
                for obj in missing:
                    f = by_object[obj]
                    p = root / obj
                    shutil.copyfile(regular(path / f["path"]),p)
                    p.chmod(0o600)
                    if digest(p) != f["sha256"]:
                        raise ValueError("Native backup changed during transfer")
                    os.chown(p,owner.pw_uid,owner.pw_gid)
                os.chown(root,owner.pw_uid,owner.pw_gid)
                command(as_user(args.transport_user)+["scp","-q",*SSH_OPTIONS,
                        *[str(root/o) for o in missing],
                        args.ssh_target+":"+remote_stage+"/"],timeout=300)
        plan = remote(args,ref,"commit")
    ack = plan.get("ack")
    if not isinstance(ack,str) or not re.fullmatch(r"[a-f0-9]{64}\.json",ack):
        raise ValueError("No verified receiver acknowledgment")
    print(json.dumps(dict(backup=path.name,ack=ack,source_retained=True)),flush=True)

def self_test():
    with tempfile.TemporaryDirectory(prefix="stalwart-forward-test-") as tmp:
        base=Path(tmp); root=base/"receiver";root.mkdir()
        for d in ("objects","refs","inbox"): (root/d).mkdir()
        path=base/"backup-20261220T074416Z"; path.mkdir()
        d=path/"data"/"database.sqlite";d.mkdir(parents=True)
        chunk=b"synthetic native encoded bytes"
        (d/"000000").write_bytes(chunk)
        m=dict(version=1,name=path.name,backend="sqlite",key=None,
               files=[dict(name="database.sqlite",size=5,
               chunks=[dict(len=5,stored=len(chunk),hash="a"*64)])])
        (path/"manifest.json").write_text(json.dumps(m))
        ref=inventory(path)
        def run(mode,r=ref):
            return json.loads(command(["node","--input-type=module","-"],
                receiver_input(r,mode,"unused",root)))
        p=run("plan"); assert len(p["missing"])==2
        stage=Path(p["stage"])
        f=ref["files"][0];shutil.copyfile(path/f["path"],stage/f["object"])
        try: run("commit")
        except subprocess.CalledProcessError: pass
        else: raise AssertionError("Partial transfer accepted")
        p=run("plan");assert p["missing"]==[ref["files"][1]["object"]]
        f=ref["files"][1];shutil.copyfile(path/f["path"],stage/f["object"])
        a=run("commit");assert a["ack"]==run("plan")["ack"]
        assert not stage.exists() and len(list((root/"objects").iterdir()))==2
        # A second native manifest with the same encoded chunk reuses the object.
        path2=base/"backup-20261221T030000Z";shutil.copytree(path,path2)
        m["name"]=path2.name;(path2/"manifest.json").write_text(json.dumps(m))
        ref2=inventory(path2);p=run("plan",ref2)
        assert p["missing"]==[ref2["files"][0]["object"]]
        f=ref2["files"][0];shutil.copyfile(path2/f["path"],Path(p["stage"])/f["object"])
        assert run("commit",ref2)["ack"]!=a["ack"]
        assert len(list((root/"objects").iterdir()))==3
        assert path.exists() and path2.exists()
        (root/"objects"/ref["files"][1]["object"]).write_bytes(b"corrupt")
        try: run("plan")
        except subprocess.CalledProcessError: pass
        else: raise AssertionError("Damaged acknowledged object accepted")
    print("PASS: incomplete transfer, retry, ACK replay, cross-backup dedup, corruption rejection, source retention")

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--self-test",action="store_true")
    p.add_argument("--source",type=Path)
    p.add_argument("--ssh-target")
    p.add_argument("--transport-user")
    p.add_argument("--destination")
    args=p.parse_args()
    if args.self_test:
        self_test();return
    if not all((args.source,args.ssh_target,args.transport_user,args.destination)):
        p.error("source, ssh-target, transport-user and destination are required")
    if not re.fullmatch(r"[a-zA-Z0-9_.-]+",args.ssh_target) or args.ssh_target.startswith("-"):
        p.error("invalid SSH alias")
    if not all(re.fullmatch(r"[a-zA-Z0-9_-]+",s) for s in args.destination.split("/")):
        p.error("destination must be a relative handoff directory")
    directory(args.source)
    # A missing manifest is not a completed native snapshot.
    complete=[d for d in sorted(args.source.iterdir()) if NAME.fullmatch(d.name)
              and (d/"manifest.json").is_file()]
    if not complete:
        print("NO_COMPLETE_BACKUP");return
    for d in complete:
        forward(args,d)

if __name__=="__main__":
    main()
