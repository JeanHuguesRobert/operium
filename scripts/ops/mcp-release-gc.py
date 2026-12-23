#!/usr/bin/env python3
"""Bounded collection of source-only, unreferenced MCP release copies.

Ordinary release owner only. Plan is read-only. Collection requires the
protected broker deployment lock and the owner-local lifecycle flock.
Preserve unique material and shared runtime trees.
"""
import argparse
import base64
import hashlib
import fcntl
import json
import os
import platform
import tempfile
from pathlib import Path
import re
import shutil
import signal
import stat
import sys
import subprocess
import tarfile
import time
from urllib.request import urlopen

BASE = Path('/srv/cogentia/releases/mcp-cogentia')
ONA_BASE = BASE.parent/'operium-node-agent'
ONA_RUNTIME = BASE.parent/'shared-runtime'/'ona-npm'
MCP_EVENTS_RUNTIME = BASE.parent/'shared-runtime'/'mcp-events-npm'
EVENTS_MODULES = 'deploy/mcp-events-runtime/node_modules'
TARGET = 'mcp-cogentia'
COLLECTOR_SHA256 = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
REPOS = Path('/srv/cogentia/repos')
RECEIPTS = Path('/srv/cogentia/state/maintenance')
LIFECYCLE_LOCK = RECEIPTS/'mcp-release-lifecycle.lock'
SHA = re.compile(r'[a-f0-9]{40}\Z')
SERVICES = ('mcp-cogentia.service', 'cogentia-jhn-consent.service',
            'operium-node-agent.service')
HEALTH = {8791: ('mcp', 'cogentia-mcp'),
          8796: ('service', 'cogentia-jhn-consent'),
          8794: ('service', 'operium-node-agent'),
          8765: ('instance', 'fracta2')}


def canonical(value):
    return (json.dumps(value, sort_keys=True, ensure_ascii=False,
                       separators=(',', ':'))+'\n').encode()


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def git(repo, *args):
    return subprocess.check_output(['git', '-C', str(repo), *args],
                                   stderr=subprocess.DEVNULL,timeout=30)


def archive_equal(repo, revision, directory, extras, verified_tree=None, *, projection=None):
    require(not directory.is_symlink() and directory.is_dir(), 'Invalid source root')
    expected = set()
    proc = subprocess.Popen(['git', '-C', str(repo), 'archive', revision, *([projection] if projection else [])],
                            stdout=subprocess.PIPE)
    try:
        with tarfile.open(fileobj=proc.stdout, mode='r|*') as tar:
            for entry in tar:
                if entry.isdir():
                    continue
                require(all(x not in ('', '.', '..') for x in entry.name.split('/')),
                        'Invalid archive path')
                expected.add(entry.name)
                file = directory / entry.name
                if entry.isfile():
                    data = tar.extractfile(entry).read()
                    require(not file.is_symlink() and file.is_file()
                            and file.resolve().is_relative_to(directory.resolve())
                            and file.read_bytes() == data
                            and bool(file.stat().st_mode & 0o111) == bool(entry.mode & 0o111),
                            'Source differs: '+entry.name)
                elif entry.issym():
                    require(file.is_symlink() and os.readlink(file) == entry.linkname,
                            'Source link differs: '+entry.name)
                else:
                    raise ValueError('Unsupported archive entry')
        require(proc.wait() == 0, 'Git archive failed')
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        proc.stdout.close()
    actual = set()
    for root, dirs, files in os.walk(directory, followlinks=False):
        if verified_tree and Path(root)==(directory/verified_tree).parent:
            leaf=Path(verified_tree).name
            require(leaf in dirs and not (directory/verified_tree).is_symlink()
                    and not any(x==verified_tree or x.startswith(verified_tree+'/') for x in expected),
                    'Invalid verified dependency subtree')
            dirs.remove(leaf)
            actual.add(verified_tree)
        for name in dirs + files:
            p = Path(root) / name
            if p.is_symlink() or not p.is_dir():
                actual.add(str(p.relative_to(directory)))
    require(expected <= actual and actual - expected == set(extras)
            and (not verified_tree or verified_tree in actual), 'Unexpected source extras')


def incoming(base, roots, units=(), proc_root=None, *, name_pattern=r'[a-f0-9]{40}'):
    pat = re.compile(re.escape(str(base))+r'/('+name_pattern+r')(?:/|$)')
    refs = set()

    def add(value, source=None):
        for rev in pat.findall(str(value)):
            if source is None or not str(source).startswith(str(base/rev)+'/'):
                refs.add(rev)

    # DirEntry retains directory-entry type information. Avoid a separate
    # lstat and Path allocation for every ordinary file in every runtime.
    # Do not follow directory symlinks; retain both the immediate and fully
    # resolved target of every link, including links inside dependency trees.
    for root_path in roots:
        pending = [os.fspath(root_path)]
        while pending:
            root = pending.pop()
            try:
                entries = os.scandir(root)
            except OSError:
                continue
            with entries:
                for entry in entries:
                    if entry.is_symlink():
                        p = Path(entry.path)
                        add(os.path.normpath(os.path.join(root, os.readlink(p))), p)
                        try:
                            add(p.resolve(), p)
                        except (OSError, RuntimeError):
                            pass
                    elif entry.is_dir(follow_symlinks=False):
                        pending.append(entry.path)
    for root_path in units:
        for p in root_path.rglob('*'):
            if p.is_file() and p.suffix in ('.service', '.conf', '.timer'):
                try:
                    add(p.read_text(errors='replace'))
                except OSError:
                    pass
    if proc_root is not None:
        for p in proc_root.iterdir():
            if not p.name.isdigit():
                continue
            for attr in ('cwd', 'exe', 'root'):
                try:
                    add(os.readlink(p/attr))
                except OSError:
                    pass
            try:
                add((p/'cmdline').read_bytes().decode(errors='replace').replace('\0','/'))
            except OSError:
                pass
            try:
                add((p/'maps').read_text(errors='replace'))
            except OSError:
                pass
            try:
                for f in (p/'fd').iterdir():
                    try:
                        add(os.readlink(f))
                    except OSError:
                        pass
            except OSError:
                pass
    return refs


def live_refs(name_pattern=r'[a-f0-9]{40}'):
    refs = incoming(BASE, [BASE.parent, REPOS, Path('/srv/cogentia/work'),
                          Path('/srv/cogentia/services'), Path('/srv/cogentia/worktrees'),
                          Path('/home/ubuntu/.cache/cogentia'), Path('/opt/operium'), Path('/tmp'),
                          Path('/srv/cogentia/state'), Path('/var/lib/cogentia')],
                    [Path('/etc/systemd/system')], Path('/proc'), name_pattern=name_pattern)
    # Effective service configuration, not just the static drop-in files.
    data = subprocess.check_output(['systemctl', 'show', *SERVICES,
                                    '-p', 'WorkingDirectory', '-p', 'ExecStart'], text=True)
    refs.update(re.findall(re.escape(str(BASE))+r'/('+name_pattern+r')(?:/|$)', data))
    return refs


def verify_published_source(repos, name, revision, directory, extras, verified_tree=None, *, projection=None):
    branch = 'origin/master' if name == 'Inox' else 'origin/main'
    require(isinstance(revision,str) and SHA.fullmatch(revision), 'Invalid source revision')
    marker = directory/'REVISION'
    require(not directory.is_symlink() and not marker.is_symlink() and
            marker.read_bytes() == (revision+'\n').encode(), 'Revision marker differs')
    require(subprocess.run(['git','-C',str(repos/name),'merge-base','--is-ancestor',
                            revision,branch],stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL).returncode == 0,
            'Source is not in published history')
    archive_equal(repos/name,revision,directory,extras,verified_tree,projection=projection)


def preserved_release_evidence(release, rev, relative):
    # A retirement receipt may refer to a private, byte-exact historical
    # record, never to an arbitrary extra or a replacement runtime.
    require(release.name==rev and SHA.fullmatch(rev) and relative in
            ('test-release.log','cogentia/.cogentia/accounting/spend.ndjson',
             'cogentia/node_modules/.modules.yaml',
             'cogentia/node_modules/.pnpm-workspace-state-v1.json'),
            'Unexpected historical evidence')
    original=release/relative
    root=RECEIPTS/'living-code-retired-evidence'
    preserved=root/rev/relative
    require(original.is_file() and not original.is_symlink() and
            original.resolve()==original and preserved.is_file() and
            not preserved.is_symlink() and preserved.resolve()==preserved,
            'Historical evidence not preserved')
    st=preserved.stat()
    require(root.is_dir() and root.stat().st_uid==os.getuid() and
            stat.S_IMODE(root.stat().st_mode)==0o700 and
            st.st_uid==os.getuid() and stat.S_IMODE(st.st_mode)==0o600 and
            st.st_size<=1024*1024 and original.stat().st_size==st.st_size,
            'Historical evidence not private or bounded')
    raw=preserved.read_bytes()
    require(original.read_bytes()==raw,'Historical evidence differs')
    return {'path':str(preserved),'sha256':digest(raw),'bytes':len(raw)}


def qualify_historical(base,repos,rev,p):
    names=set(q.name for q in p.iterdir())
    evidence={}
    if p.name==rev and 'test-release.log' in names:
        evidence['test-release.log']=preserved_release_evidence(p,rev,'test-release.log')
        names.remove('test-release.log')
    require({'cogentia','inseme'} <= names <= {'cogentia','Inox','inseme','operium'},
            'Unexpected historical release entries')
    links={}
    app=p/'cogentia'
    for name in names-{'cogentia'}:
        q=p/name
        if name=='Inox' and not q.is_symlink():
            marker=q/'REVISION'
            require(not marker.is_symlink(),'Invalid revision marker')
            dep=marker.read_text().strip()
            projection=None
            if (p.name==rev and {f.name for f in q.iterdir()}=={'REVISION','experiments'}
                and (q/'experiments').is_dir() and not (q/'experiments').is_symlink()
                and {f.name for f in (q/'experiments').iterdir()}=={'javascript-inox'}):
                projection='experiments/javascript-inox'
            verify_published_source(repos,name,dep,q,{'REVISION'},projection=projection)
        else:
            require(q.is_symlink() and q.is_dir(),'Not a thin release: '+name)
            links[name]=os.readlink(q)
    link=app/'node_modules'
    require(link.is_symlink() and link.is_dir(),'Not a thin release: cogentia/node_modules')
    links['cogentia/node_modules']=os.readlink(link)
    events=events_runtime_proof(app)
    extras={'REVISION','node_modules'}
    spend='.cogentia/accounting/spend.ndjson'
    if p.name==rev and os.path.lexists(app/spend):
        evidence['cogentia/'+spend]=preserved_release_evidence(p,rev,'cogentia/'+spend)
        extras.add(spend)
    if events:
        extras.add(EVENTS_MODULES)
        if not events['owned_duplicate']:links[EVENTS_MODULES]=os.readlink(app/EVENTS_MODULES)
    verify_published_source(repos,'cogentia',rev,app,extras,
                            EVENTS_MODULES if events and events['owned_duplicate'] else None)
    st=p.stat()
    return {'revision':rev,'device':st.st_dev,'inode':st.st_ino,'mtime_ns':st.st_mtime_ns,
            'manifest_sha256':None,'manifest':{'schema':'operium.historical-source-only/v1','desired':rev},
            'links':links,**({'events_runtime':events} if events else {}),
            **({'preserved_evidence':evidence} if evidence else {})}


def dependency_tree_digest(root):
    """Fingerprint a relocatable npm tree, including modes and internal links.
    Never follow symlinks or accept workspace/external links."""
    require(root.is_dir() and not root.is_symlink(),'Invalid dependency tree')
    root=root.resolve()
    result=hashlib.sha256()
    for p in sorted(root.rglob('*')):
        st=p.lstat()
        entry={'path':str(p.relative_to(root)),'mode':st.st_mode}
        if stat.S_ISLNK(st.st_mode):
            link=os.readlink(p)
            require(not os.path.isabs(link) and p.resolve(strict=True).is_relative_to(root),
                    'Nonrelocatable dependency link')
            entry['link']=link
        elif stat.S_ISREG(st.st_mode):
            with p.open('rb') as f:entry['sha256']=hashlib.file_digest(f,'sha256').hexdigest()
        else:require(stat.S_ISDIR(st.st_mode),'Unsupported dependency entry')
        result.update(canonical(entry))
    return result.hexdigest()


def ona_runtime_identity(app, modules, node):
    require(isinstance(node,str) and re.fullmatch(r'v[0-9]+\.[0-9]+\.[0-9]+',node),'Invalid Node identity')
    return {'schema':'operium.ona-npm-runtime/v1','lock_sha256':digest((app/'package-lock.json').read_bytes()),
            'node':node,'platform':platform.system(),'machine':platform.machine(),
            'tree_sha256':dependency_tree_digest(modules)}


def verify_shared_npm_runtime(root, identity):
    dest=root/digest(canonical(identity))
    require(root.is_dir() and not root.is_symlink() and dest.is_dir() and not dest.is_symlink(),
            'Shared npm runtime unavailable')
    require(set(p.name for p in dest.iterdir())=={'manifest.json','node_modules'},'Unexpected shared npm runtime')
    manifest=dest/'manifest.json'
    require(not manifest.is_symlink() and manifest.read_bytes()==canonical(identity),'Shared npm manifest differs')
    require(dependency_tree_digest(dest/'node_modules')==identity['tree_sha256'],'Shared npm tree differs')
    return dest/'node_modules'


def verify_ona_runtime(root,identity):
    return verify_shared_npm_runtime(root,identity)


def prepare_shared_npm_runtime(app,root,node,identity_for,stage_prefix):
    modules=(app/'node_modules').resolve(strict=True)
    identity=identity_for(app,modules,node)
    root.mkdir(exist_ok=True)
    require(not root.is_symlink() and root.stat().st_uid==os.getuid(),'Invalid shared runtime root')
    dest=root/digest(canonical(identity))
    if not dest.exists() and not dest.is_symlink():
        stage=Path(tempfile.mkdtemp(prefix=stage_prefix,dir=root))
        try:
            shutil.copytree(modules,stage/'node_modules',symlinks=True)
            require(dependency_tree_digest(stage/'node_modules')==identity['tree_sha256'] and
                    identity_for(app,modules,node)==identity,'Shared npm copy differs')
            (stage/'manifest.json').write_bytes(canonical(identity))
            # The caller holds the ordinary lifecycle lock. Never overwrite
            # an already published dependency resource.
            require(not dest.exists() and not dest.is_symlink(),'Shared npm runtime appeared concurrently')
            stage.rename(dest)
        finally:
            if stage.exists():shutil.rmtree(stage)
    return verify_shared_npm_runtime(root,identity)


def prepare_ona_runtime(app,root,node):
    return prepare_shared_npm_runtime(app,root,node,ona_runtime_identity,'.ona-runtime-')


def events_runtime_identity(app,modules,node,tree=None):
    require(isinstance(node,str) and re.fullmatch(r'v[0-9]+\.[0-9]+\.[0-9]+',node),
            'Invalid Node identity')
    return {'schema':'operium.mcp-events-npm-runtime/v1',
            'package_sha256':digest((app/'package.json').read_bytes()),
            'lock_sha256':digest((app/'package-lock.json').read_bytes()),
            'node':node,'platform':platform.system(),'machine':platform.machine(),
            'tree_sha256':tree if tree is not None else dependency_tree_digest(modules)}


def prepare_events_runtime(release_name,node):
    # Called by the existing owner-local preparation worker while it holds
    # the lifecycle flock. No writes into the source release or live runtime.
    require(SHA.fullmatch(release_name) or re.fullmatch(PREPARATION_PATTERN,release_name),
            'Invalid Events source release')
    release=BASE/release_name;app=release/'cogentia'
    events=app/'deploy/mcp-events-runtime'
    require(release.is_dir() and not release.is_symlink() and app.is_dir()
            and not app.is_symlink() and events.is_dir() and events.resolve()==events,
            'Invalid Events source root')
    marker=app/'REVISION'
    require(not marker.is_symlink(),'Invalid Events source revision marker')
    rev=marker.read_text().strip()
    require(SHA.fullmatch(rev) and (not SHA.fullmatch(release_name) or rev==release_name),
            'Invalid Events source revision')
    for f in ('package.json','package-lock.json'):
        require(not (events/f).is_symlink() and (events/f).read_bytes()==
                git(REPOS/'cogentia','show',rev+':deploy/mcp-events-runtime/'+f),
                'Events package source differs')
    return prepare_shared_npm_runtime(events,MCP_EVENTS_RUNTIME,node,
                                      events_runtime_identity,'.events-runtime-')


def events_runtime_proof(app):
    modules=app/EVENTS_MODULES
    if not os.path.lexists(modules):return None
    events=modules.parent
    require(events.resolve()==events and events.is_dir() and modules.is_dir()
            and all((events/f).is_file() and not (events/f).is_symlink()
                    for f in ('package.json','package-lock.json')),
            'Invalid Events dependency subtree')
    require(MCP_EVENTS_RUNTIME.is_dir() and not MCP_EVENTS_RUNTIME.is_symlink(),
            'Shared Events runtime unavailable')
    owned=not modules.is_symlink()
    resolved=modules.resolve(strict=True)
    if not owned:
        require(resolved.name=='node_modules' and resolved.parent.parent==MCP_EVENTS_RUNTIME,
                'Events dependency link is not a shared runtime')
        candidates=[resolved.parent]
    else:
        candidates=sorted(p for p in MCP_EVENTS_RUNTIME.iterdir()
                          if re.fullmatch(r'[a-f0-9]{64}',p.name) and not p.is_symlink() and p.is_dir())
    tree=dependency_tree_digest(resolved)
    for candidate in candidates:
        try:
            manifest=candidate/'manifest.json'
            require(not manifest.is_symlink() and manifest.is_file(),'Invalid Events manifest')
            identity=json.loads(manifest.read_bytes())
            expected=events_runtime_identity(events,resolved,identity.get('node'),tree)
            if identity!=expected:continue
            replacement=verify_shared_npm_runtime(MCP_EVENTS_RUNTIME,identity)
            require(replacement.parent==candidate,'Events runtime identity differs')
            if not owned:require(replacement==resolved,'Events runtime target differs')
            return {'identity':identity,'replacement':str(replacement),'owned_duplicate':owned}
        except (ValueError,OSError):continue
    raise ValueError('Shared Events runtime unavailable or differs')


def verify_living_events_runtime(node):
    """Read-only qualification of the existing canonical shared resource."""
    app=REPOS/'cogentia'
    require(app.is_dir() and app.resolve()==app,'Invalid canonical Events root')
    proof=events_runtime_proof(app)
    require(proof is not None and proof['identity']['node']==node,
            'Canonical Events runtime Node identity differs or unavailable')
    return proof


def qualify_ona(base,repos,rev,protected):
    require(SHA.fullmatch(rev) is not None and rev not in protected,'Referenced or invalid revision')
    p=base/rev
    require(not p.is_symlink() and p.is_dir() and p.resolve().parent==base.resolve(),
            'Unexpected release root')
    require(set(q.name for q in p.iterdir())=={'operium','cogentia','inseme','release-manifest.json'},
            'Unexpected ONA release entries')
    mp=p/'release-manifest.json'
    require(not mp.is_symlink() and mp.is_file(),'Invalid manifest')
    raw=mp.read_bytes();m=json.loads(raw)
    require(isinstance(m,dict) and m.get('operium')==rev and
            set(m)=={'operium','cogentia','inseme','package_lock_sha256','node'},
            'Invalid ONA manifest identity')
    links={}
    for name in ('cogentia','inseme'):
        q=p/name;revision=m.get(name)
        require(isinstance(revision,str) and SHA.fullmatch(revision) and
                q.is_symlink() and q.is_dir() and
                (q/'REVISION').read_bytes()==(revision+'\n').encode(),
                'ONA dependency differs: '+name)
        links[name]=os.readlink(q)
    app=p/'operium'
    link=app/'node_modules'
    require(digest((app/'package-lock.json').read_bytes())==m.get('package_lock_sha256'),
            'ONA dependency lock differs')
    owned_duplicate=None
    if link.is_symlink() and link.is_dir():
        links['operium/node_modules']=os.readlink(link)
        if link.resolve().is_relative_to(ONA_RUNTIME):
            identity=ona_runtime_identity(app,link.resolve(),m.get('node'))
            require(verify_ona_runtime(ONA_RUNTIME,identity)==link.resolve(),'Shared npm target differs')
    elif link.is_dir() and not link.is_symlink():
        identity=ona_runtime_identity(app,link,m.get('node'))
        replacement=verify_ona_runtime(ONA_RUNTIME,identity)
        require(not replacement.is_relative_to(p),'Duplicate replacement belongs to retired release')
        owned_duplicate={'identity':identity,'replacement':str(replacement)}
    else:raise ValueError('Not a thin ONA release')
    verify_published_source(repos,'operium',rev,app,{'REVISION','node_modules'},
                            'node_modules' if owned_duplicate else None)
    st=p.stat()
    return {'revision':rev,'device':st.st_dev,'inode':st.st_ino,'mtime_ns':st.st_mtime_ns,
            'manifest_sha256':digest(raw),'manifest':m,'links':links,
            **({'owned_duplicate':owned_duplicate} if owned_duplicate else {})}


COP_BUILD_OUTPUT='packages/cop-core/dist'


def cop_build_tree(root):
    require(root.is_dir() and not root.is_symlink() and root.resolve()==root,
            'Invalid COP build output')
    entries=list(root.rglob('*'))
    require(all(stat.S_ISREG(p.lstat().st_mode) or stat.S_ISDIR(p.lstat().st_mode)
                for p in entries),'Unexpected COP build output entry')
    count=sum(p.is_file() for p in entries)
    require(count>0,'Empty COP build output')
    return {'files':count,'tree_sha256':dependency_tree_digest(root)}


def historical_cop_build_identity(source, revision):
    require(SHA.fullmatch(source.parent.name) and SHA.fullmatch(revision)
            and source.name=='inseme','Invalid historical COP build identity')
    lockraw=(source/'.runtime-deps/package-lock.json').read_bytes()
    compiler=json.loads(lockraw)['packages']['node_modules/typescript']['version']
    require(json.loads((source/'.runtime-deps/node_modules/typescript/package.json').read_bytes())['version']==compiler,
            'Historical compiler differs from lock')
    return {'schema':'operium.historical-cop-build/v1','release':source.parent.name,
            'inseme_revision':revision,'runtime_lock_sha256':digest(lockraw),
            'compiler':compiler,**cop_build_tree(source/COP_BUILD_OUTPUT)}


def verify_reproduced_cop_build(source, revision):
    identity=historical_cop_build_identity(source,revision)
    root=RECEIPTS/'living-code-retired-evidence'
    p=root/source.parent.name/'cop-core-build.json'
    require(root.is_dir() and root.resolve()==root and root.stat().st_uid==os.getuid()
            and stat.S_IMODE(root.stat().st_mode)==0o700 and p.is_file()
            and p.resolve()==p and p.stat().st_uid==os.getuid()
            and stat.S_IMODE(p.stat().st_mode)==0o600 and p.stat().st_size<=65536,
            'COP build reproduction not preserved')
    raw=p.read_bytes()
    require(json.loads(raw)=={**identity,'rebuild_tree_sha256':identity['tree_sha256']},
            'COP build reproduction differs')
    return {**identity,'receipt':str(p),'receipt_sha256':digest(raw)}


def qualify_borrowed_inseme_source(repos, revision, source, derived=None):
    # This historical generator copied published source, but borrowed
    # every dependency. Only its exact generated links are admissible.
    runtime=source/'.runtime-deps'
    require(runtime.is_symlink() and runtime.is_dir() and
            not runtime.resolve().is_relative_to(source.resolve()),
            'Inseme runtime is not borrowed')
    modules=runtime/'node_modules'
    require(modules.is_dir(),'Borrowed Inseme modules missing')
    links={'.runtime-deps':os.readlink(runtime),
           'apps/platform/node_modules':'../../.runtime-deps/node_modules'}
    for entry in modules.iterdir():
        if not entry.name.startswith('.') and entry.name!='@inseme':
            links['node_modules/'+entry.name]='../.runtime-deps/node_modules/'+entry.name
    for entry in (source/'packages').iterdir():
        if not entry.is_dir() or not (entry/'package.json').is_file():continue
        name=json.loads((entry/'package.json').read_bytes()).get('name','')
        if re.fullmatch(r'@inseme/[a-z0-9-]+',name):
            links['node_modules/'+name]='../../packages/'+entry.name
    for rel,target in links.items():
        link=source/rel
        require(link.is_symlink() and os.readlink(link)==target and link.exists(),
                'Inseme generated link differs: '+rel)
    extras={'REVISION',*links}
    verified_tree=None
    if os.path.lexists(source/COP_BUILD_OUTPUT):
        require(derived is not None,'COP build proof required')
        derived['inseme/cop-core']=verify_reproduced_cop_build(source,revision)
        extras.add(COP_BUILD_OUTPUT)
        verified_tree=COP_BUILD_OUTPUT
    verify_published_source(repos,'inseme',revision,source,extras,verified_tree)
    return links


PNPM_METADATA=('.modules.yaml','.pnpm-workspace-state-v1.json')


def pnpm_duplicate_tree(root, *, observe_file=None):
    # Compare exact payloads, modes and link texts, not a package-name list.
    # The only excluded bytes are the two separately preserved metadata files.
    require(root.is_dir() and not root.is_symlink() and root.resolve()==root,
            'Invalid pnpm tree')
    result=hashlib.sha256()
    counts={'files':0,'links':0,'directories':0}
    workspace_links={'.pnpm/node_modules/@cogentia/'+name:root.parent/'apps'/name
                     for name in ('commons','contributive-service','personal')}
    for p in sorted(root.rglob('*')):
        rel=str(p.relative_to(root))
        st=p.lstat()
        if rel in PNPM_METADATA:
            require(stat.S_ISREG(st.st_mode),'Invalid pnpm metadata')
            if observe_file is not None:observe_file(p,rel,st)
            continue
        row={'path':rel,'mode':st.st_mode}
        if stat.S_ISLNK(st.st_mode):
            target=p.resolve(strict=True)
            require(target.is_relative_to(root) or
                    (rel in workspace_links and target==workspace_links[rel]),
                    'Unexpected pnpm external link')
            row['link']=os.readlink(p);counts['links']+=1
        elif stat.S_ISREG(st.st_mode):
            if observe_file is None:
                with p.open('rb') as f:row['sha256']=hashlib.file_digest(f,'sha256').hexdigest()
            else:row['sha256']=observe_file(p,rel,st)
            counts['files']+=1
        elif stat.S_ISDIR(st.st_mode):
            counts['directories']+=1
        else:raise ValueError('Unexpected pnpm tree entry')
        result.update(canonical(row))
    require(counts['files']>0,'Empty pnpm tree')
    return {'tree_sha256':result.hexdigest(),**counts}


PNPM_STORE_FILES=Path.home()/'.local/share/pnpm/store/v11/files'
PNPM_RESIDUAL_METADATA=(*PNPM_METADATA,'.pnpm/lock.yaml')
PNPM_JS_YAML_SHIM='.pnpm/js-yaml@5.4.2/node_modules/js-yaml/bin/js-yaml.mjs'


def pnpm_store_evidence(release):
    # The store is independent of every release. Verify payload bytes
    # directly, not just filenames or link counts. Retain the bounded
    # generated residue as private documentary bytes, never executable code.
    rev=release.name
    require(SHA.fullmatch(rev),'Invalid pnpm release')
    root=release/'cogentia/node_modules'
    store=PNPM_STORE_FILES
    require(store.is_dir() and store.resolve()==store,'Invalid pnpm store')
    meta=root/'.modules.yaml'
    require(meta.is_file() and not meta.is_symlink() and meta.stat().st_size<=65536,
            'Invalid pnpm store metadata')
    metadata=json.loads(meta.read_bytes())
    require(metadata.get('storeDir')==str(store.parent) and
            metadata.get('packageManager')=='pnpm@12.26.0' and
            metadata.get('layoutVersion')==5 and metadata.get('virtualStoreDir')=='.pnpm' and
            metadata.get('nodeLinker')=='isolated','Unknown pnpm store layout')
    residue={};store_files=0;residue_bytes=0
    def observe(p,rel,st):
        nonlocal store_files,residue_bytes
        raw=p.read_bytes()
        h=hashlib.sha512(raw).hexdigest()
        candidate=store/h[:2]/(h[2:]+('-exec' if st.st_mode&0o111 else ''))
        if os.path.lexists(candidate):
            require(candidate.is_file() and candidate.resolve()==candidate,
                    'Invalid pnpm store entry')
            witness=candidate.stat()
            require((witness.st_dev,witness.st_ino)==(st.st_dev,st.st_ino) or
                    candidate.read_bytes()==raw,'pnpm store content differs')
            store_files+=1
        else:
            shim=(p.parent.name=='.bin' and raw.startswith(b'#!/bin/sh') and
                  b'# cmd-shim-target=' in raw and len(raw)<=16384)
            require(rel in PNPM_RESIDUAL_METADATA or rel==PNPM_JS_YAML_SHIM or shim,
                    'Unknown pnpm residue: '+rel)
            require(len(raw)<=256*1024 and len(residue)<128 and
                    residue_bytes+len(raw)<=512*1024,'pnpm residue exceeds budget')
            residue[rel]={'mode':stat.S_IMODE(st.st_mode),
                          'sha256':digest(raw),'base64':base64.b64encode(raw).decode('ascii')}
            residue_bytes+=len(raw)
        return digest(raw)
    observed=pnpm_duplicate_tree(root,observe_file=observe)
    require(store_files>0,'No pnpm store payload verified')
    return {'schema':'operium.historical-pnpm-store/v1','release':rev,
            'store':str(store),**observed,'store_files':store_files,
            'residue_bytes':residue_bytes,'residue':residue}


def verify_pnpm_store_evidence(release):
    root=RECEIPTS/'living-code-retired-evidence'
    p=root/release.name/'pnpm-store.json'
    require(root.is_dir() and root.resolve()==root and root.stat().st_uid==os.getuid()
            and stat.S_IMODE(root.stat().st_mode)==0o700 and p.is_file()
            and p.resolve()==p and p.stat().st_uid==os.getuid()
            and stat.S_IMODE(p.stat().st_mode)==0o600 and p.stat().st_size<=1024*1024,
            'Not a thin release: pnpm store proof missing')
    raw=p.read_bytes()
    expected=pnpm_store_evidence(release)
    require(json.loads(raw)==expected,'pnpm store proof differs')
    return {k:v for k,v in expected.items() if k!='residue'}| {
            'residue_files':len(expected['residue']),'receipt':str(p),
            'receipt_sha256':digest(raw)}


def verify_pnpm_duplicate(base, release, protected):
    rev=release.name
    require(SHA.fullmatch(rev) and release.parent==base,'Invalid pnpm release')
    root=RECEIPTS/'living-code-retired-evidence'
    p=root/rev/'pnpm-duplicate.json'
    require(root.is_dir() and root.resolve()==root and root.stat().st_uid==os.getuid()
            and stat.S_IMODE(root.stat().st_mode)==0o700 and p.is_file()
            and p.resolve()==p and p.stat().st_uid==os.getuid()
            and stat.S_IMODE(p.stat().st_mode)==0o600 and p.stat().st_size<=65536,
            'Not a thin release: pnpm duplicate proof missing')
    raw=p.read_bytes()
    receipt=json.loads(raw);witness=receipt.get('witness')
    require(isinstance(witness,str) and SHA.fullmatch(witness) and witness!=rev
            and witness in protected,'pnpm witness must remain protected')
    source=release/'cogentia/node_modules';other=base/witness/'cogentia/node_modules'
    observed=pnpm_duplicate_tree(source)
    require(pnpm_duplicate_tree(other)==observed,'pnpm duplicate differs')
    metadata={rel:preserved_release_evidence(release,rev,'cogentia/node_modules/'+rel)
              for rel in PNPM_METADATA}
    expected={'schema':'operium.historical-pnpm-duplicate/v1','release':rev,
              'witness':witness,**observed,
              'metadata_sha256':{k:v['sha256'] for k,v in metadata.items()}}
    require(receipt==expected,'pnpm duplicate proof differs')
    return {**expected,'receipt':str(p),'receipt_sha256':digest(raw)}


def qualify(base, repos, rev, protected):
    if TARGET=='operium-node-agent':return qualify_ona(base,repos,rev,protected)
    require(SHA.fullmatch(rev) is not None and rev not in protected, 'Referenced or invalid revision')
    p = base/rev
    require(not p.is_symlink() and p.is_dir() and p.resolve().parent == base.resolve(),
            'Unexpected release root')
    if not (p/'convergence.json').exists() and not (p/'convergence.json').is_symlink():
        return qualify_historical(base,repos,rev,p)
    require(set(x.name for x in p.iterdir()) ==
            {'cogentia','Inox','inseme','operium','convergence.json'}, 'Unexpected release entries')
    mpath = p/'convergence.json'
    require(not mpath.is_symlink() and mpath.is_file(), 'Invalid manifest')
    raw = mpath.read_bytes()
    manifest = json.loads(raw)
    require(isinstance(manifest,dict) and manifest.get('desired') == rev, 'Invalid manifest identity')
    v2 = manifest.get('schema') == 'operium.mcp-release/v2'
    links = {}
    derived = {}
    if v2:
        revisions = manifest.get('revisions')
        require(isinstance(revisions, dict) and set(revisions) == {'Inox','inseme','operium'}
                and all(isinstance(v,str) and SHA.fullmatch(v) for v in revisions.values()),
                'Invalid v2 dependency revisions')
        lockraw = git(repos/'cogentia','show',rev+':mcp-release-dependencies.json')
        lock = json.loads(lockraw)
        require(lock.get('schema') == 'operium.mcp-release-dependencies/v1'
                and lock.get('revisions') == revisions
                and lock.get('inseme_runtime_lock_sha256') == manifest.get('inseme_runtime_lock_sha256'),
                'Manifest differs from published dependency lock')
        for name, revision in revisions.items():
            link = p/name
            if name=='inseme' and not link.is_symlink():
                links.update({'inseme/'+rel:target for rel,target in
                              qualify_borrowed_inseme_source(repos,revision,link,derived).items()})
            elif name=='operium' and not link.is_symlink():
                # Historical source copy with a borrowed dependency tree.
                # Git must account for every other byte in the source.
                modules=link/'node_modules'
                require(modules.is_symlink() and modules.is_dir()
                        and not modules.resolve().is_relative_to(link.resolve()),
                        'Not a thin release: operium')
                verify_published_source(repos,name,revision,link,{'REVISION','node_modules'})
                links['operium/node_modules']=os.readlink(modules)
            else:
                require(link.is_symlink() and link.is_dir(), 'Not a thin release: '+name)
                require((link/'REVISION').read_bytes() == (revision+'\n').encode(),
                        'Dependency revision differs: '+name)
                links[name] = os.readlink(link)
        require(digest((p/'inseme/.runtime-deps/package-lock.json').read_bytes())
                == lock['inseme_runtime_lock_sha256'], 'Runtime lock differs')
        sources = [('cogentia', rev, 'origin/main', {'REVISION','node_modules'})]
    else:
        require(isinstance(manifest.get('inox'),str) and SHA.fullmatch(manifest['inox']), 'Invalid manifest identity')
        for rel in ('inseme','operium'):
            link = p/rel
            require(link.is_symlink() and link.is_dir(), 'Not a thin release: '+rel)
            require(str(link.resolve()) == manifest.get(rel), 'Manifest link differs: '+rel)
            links[rel] = os.readlink(link)
        sources = [('cogentia', rev, 'origin/main', {'REVISION','node_modules'}),
                   ('Inox', manifest['inox'], 'origin/master', {'REVISION'})]
    link = p/'cogentia/node_modules'
    if link.is_symlink():
        require(link.is_dir(), 'Not a thin release: cogentia/node_modules')
        links['cogentia/node_modules'] = os.readlink(link)
    else:
        store_proof=RECEIPTS/'living-code-retired-evidence'/rev/'pnpm-store.json'
        has_store_proof=os.path.lexists(store_proof)
        require(link.is_dir() and (v2 or has_store_proof),
                'Not a thin release: cogentia/node_modules')
        derived['cogentia/pnpm']=(verify_pnpm_store_evidence(p) if has_store_proof
                                else verify_pnpm_duplicate(base,p,protected))
    events=events_runtime_proof(p/'cogentia')
    if events and not events['owned_duplicate']:
        links[EVENTS_MODULES]=os.readlink(p/'cogentia'/EVENTS_MODULES)
    for name, revision, branch, extras in sources:
        directory = p/name
        verified_tree=None
        if name=='cogentia' and 'cogentia/pnpm' in derived:
            verified_tree='node_modules'
        if name=='cogentia' and events:
            extras=extras|{EVENTS_MODULES}
            if events['owned_duplicate']:
                require(verified_tree is None,'Multiple owned dependency trees')
                verified_tree=EVENTS_MODULES
        require(not directory.is_symlink(), 'Source directory is a link')
        marker = directory/'REVISION'
        require(not marker.is_symlink() and marker.read_bytes() == (revision+'\n').encode(),
                'Revision marker differs')
        require(subprocess.run(['git','-C',str(repos/name),'merge-base','--is-ancestor',
                                revision,branch],stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL).returncode == 0,
                'Source is not in published history')
        archive_equal(repos/name, revision, directory, extras, verified_tree)
    st = p.stat()
    return {'revision':rev, 'device':st.st_dev, 'inode':st.st_ino,
            'mtime_ns':st.st_mtime_ns, 'manifest_sha256':digest(raw),
            'manifest':manifest, 'links':links,**({'events_runtime':events} if events else {}),
            **({'derived_builds':derived} if derived else {})}


def health():
    result = {}
    for port, (key, value) in HEALTH.items():
        with urlopen(f'http://127.0.0.1:{port}/health', timeout=5) as response:
            d = json.load(response)
            require(response.status == 200 and d.get('ok') is True and d.get(key) == value,
                    'Health check failed: '+str(port))
            result[str(port)] = True
    return result


def free_bytes(base):
    s = os.statvfs(base)
    return s.f_bavail*s.f_frsize


def plan_schema():
    return 'operium.ona-thin-release-gc/v1' if TARGET=='operium-node-agent' else 'operium.mcp-thin-release-gc/v1'


def receipt_prefix():
    return 'ona-self-gc-' if TARGET=='operium-node-agent' else 'mcp-gc-'


def qualify_ona_deployment(revision):
    """Verify a deployment candidate, without preparing any deletion.

    Source, manifest and dependency checks are identical to the collector's
    qualifier. Incoming references forbid retirement, not deployment.
    The separate owner broker still owns deployment admission and effects.
    """
    return qualify_ona(ONA_BASE, REPOS, revision, set())


def plan(revisions, pins):
    require(len(revisions) == len(set(revisions)) and 0 < len(revisions) <= 64,
            'Invalid batch size')
    require(all(SHA.fullmatch(p) for p in pins), 'Invalid protected pin')
    protected = set(pins) | live_refs()
    return {'schema':plan_schema(),
            'pins': sorted(set(pins)),
            'releases':[qualify(BASE, REPOS, rev, protected) for rev in revisions]}


class ScanBudgetExhausted(Exception):
    """Deadline before any deletion journal or deletion is initiated."""


class ScanBudget:
    def __init__(self, seconds=65):
        self.seconds=seconds
        self.armed=False
    def __enter__(self):
        self.previous=signal.signal(signal.SIGALRM,self.expired)
        signal.setitimer(signal.ITIMER_REAL,self.seconds)
        self.armed=True
        return self
    @staticmethod
    def expired(signum,frame):
        raise ScanBudgetExhausted('pre-deletion scan budget exhausted')
    def finish(self):
        if self.armed:
            signal.setitimer(signal.ITIMER_REAL,0)
            self.armed=False
    def __exit__(self,*args):
        self.finish()
        signal.signal(signal.SIGALRM,self.previous)


def broker_phase_gate(request_id, expected):
    # The protected broker fsyncs its effect boundary before granting it.
    # Older brokers use the unchanged legacy path; a new broker explicitly
    # requires this protocol through a command-line option.
    print(json.dumps({'phase':'delete','request_id':request_id,'plan_sha256':expected}),flush=True)
    require(sys.stdin.readline(128) == 'DELETE '+expected+'\n',
            'Protected broker did not acknowledge deletion boundary')


RETIRED_PATTERN = r'\.retired-[a-f0-9]{40}-[a-f0-9]{64}'


def retired_name(revision, plan_hash):
    require(SHA.fullmatch(revision) and re.fullmatch(r'[a-f0-9]{64}',plan_hash),
            'Invalid retirement identity')
    return '.retired-'+revision+'-'+plan_hash


def sync_directory(directory):
    fd=os.open(directory,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)


def exact_directory(path, proof, *, check_mtime=True):
    st=path.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid==os.getuid() and
            (st.st_dev,st.st_ino)==(proof['device'],proof['inode']) and
            (not check_mtime or st.st_mtime_ns==proof['mtime_ns']),
            'Release changed')


def retire_one(proof, plan_hash, record):
    original=BASE/proof['revision']
    target=BASE/retired_name(proof['revision'],plan_hash)
    exact_directory(original,proof)
    require(not os.path.lexists(target),'Retirement name already exists')
    record({'event':'remove_intent','revision':proof['revision'],'retired':target.name})
    # Same parent and same filesystem: the old canonical path disappears
    # atomically. No copy, rollback or new dependency is created.
    original.rename(target)
    sync_directory(BASE)
    exact_directory(target,proof)
    record({'event':'retired','revision':proof['revision'],'retired':target.name})
    return target


def destroy_retired(target, proof):
    # The inode survives an interrupted recursive deletion; its mtime need not.
    # Never follow a symlink or remove a replacement at this pathname.
    exact_directory(target,proof,check_mtime=False)
    require(shutil.rmtree.avoids_symlink_attacks,'No safe directory removal implementation')
    shutil.rmtree(target)
    require(not os.path.lexists(target),'Retired release still exists')
    sync_directory(BASE)


def retirement_proofs():
    """Recover only detached inodes backed by a durable original plan/intent.
    Unknown names, duplicate proofs or a recreated original are not swept.
    The existing broker must separately authorize any new deletion attempt.
    """
    pending={p.name:p for p in BASE.glob('.retired-*')}
    if not pending:return []
    for name in pending:require(re.fullmatch(RETIRED_PATTERN,name),'Unknown retirement name')
    matches={name:[] for name in pending}
    for path in sorted(RECEIPTS.glob(receipt_prefix()+'*.jsonl')):
        require(not path.is_symlink() and path.is_file(),'Invalid collection journal')
        require(path.stat().st_size<=1024*1024,'Collection journal too large')
        # A final incomplete line can only be an uncommitted record. The
        # preceding fsynced intent must exist before a rename can occur.
        lines=path.read_bytes().splitlines(keepends=True)
        rows=[json.loads(line) for line in lines if line.endswith(b'\n')]
        if not rows or rows[0].get('event')!='plan':continue
        first=rows[0];plan_value=first.get('plan',{})
        if plan_value.get('schema')!=plan_schema():continue
        h=first.get('sha256')
        if not isinstance(h,str) or digest(canonical(plan_value))!=h:continue
        if rows[-1].get('event')=='verified':continue
        for proof in plan_value['releases']:
            name=retired_name(proof['revision'],h)
            if name not in pending:continue
            if any(row.get('event')=='remove_intent' and row.get('revision')==proof['revision'] and row.get('retired')==name for row in rows):
                matches[name].append({'revision':proof['revision'],'device':proof['device'],
                    'inode':proof['inode'],'retired':name,'original_plan_sha256':h,
                    'original_receipt':path.name})
    result=[]
    for name,proofs in sorted(matches.items()):
        require(len(proofs)==1,'Retirement evidence missing or ambiguous: '+name)
        proof=proofs[0]
        require(not os.path.lexists(BASE/proof['revision']),'Original release recreated')
        exact_directory(pending[name],proof,check_mtime=False)
        result.append(proof)
    return result


def resume_retirements(proofs, *, budget=None, gate=None, request_id=None):
    require(0<len(proofs)<=4,'Invalid retirement recovery batch')
    require(retirement_proofs()[:len(proofs)]==proofs,'Retirement evidence changed')
    protected=current_pins()|live_refs()
    require(not {p['revision'] for p in proofs}&protected,'Retired original is referenced or desired')
    require(not {p['retired'] for p in proofs}&live_refs(RETIRED_PATTERN),'Retired directory is referenced')
    value={'schema':'operium.release-retirement-recovery/v1','target':TARGET,'releases':proofs}
    h=digest(canonical(value))
    before=free_bytes(BASE);prehealth=health()
    if budget is not None:budget.finish()
    if gate is not None:gate(h)
    path=RECEIPTS/(receipt_prefix()+time.strftime('%Y%m%dT%H%M%SZ',time.gmtime())+'-'+str(os.getpid())+'.jsonl')
    with path.open('x') as out:
        def record(row):
            out.write(json.dumps(row,sort_keys=True)+'\n');out.flush();os.fsync(out.fileno())
        record({'event':'plan','sha256':h,'plan':value,'request_id':request_id,'free_before':before,'health_before':prehealth})
        sync_directory(RECEIPTS)
        for proof in proofs:
            record({'event':'resume_intent','revision':proof['revision'],'retired':proof['retired']})
            destroy_retired(BASE/proof['retired'],proof)
            record({'event':'removed','revision':proof['revision']})
        after=free_bytes(BASE)
        result={'event':'verified','removed':len(proofs),'free_before':before,'free_after':after,
                'reclaimed_bytes':after-before,'health_after':health()}
        record(result)
    return {**result,'receipt':str(path)}


def apply(raw, expected, *, budget=None, gate=None, request_id=None):
    require(digest(raw) == expected, 'Plan hash differs')
    p = json.loads(raw)
    require(p.get('schema') == plan_schema(), 'Invalid plan')
    revisions = [r['revision'] for r in p['releases']]
    require(plan(revisions, p['pins']) == p, 'Plan no longer matches live state')
    require(shutil.rmtree.avoids_symlink_attacks, 'No safe directory removal implementation')
    # Caller must hold existing owner deployment exclusion; no privilege
    # or authority is minted by this unprivileged program.
    before = free_bytes(BASE)
    prehealth = health()
    # All slow qualification and health probes are still read-only. Move the
    # last reference scan before the journal so a deadline can defer cleanly.
    require(not set(revisions) & live_refs(), 'A new reference appeared')
    if budget is not None:budget.finish()
    if gate is not None:gate(expected)
    path = RECEIPTS/(receipt_prefix()+time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())+'-'+str(os.getpid())+'.jsonl')
    with path.open('x') as out:
        def record(value):
            out.write(json.dumps(value,sort_keys=True)+'\n')
            out.flush()
            os.fsync(out.fileno())
        record({'event':'plan','sha256':expected,'plan':p,'request_id':request_id,
                'free_before':before,'health_before':prehealth})
        sync_directory(RECEIPTS)
        for r in p['releases']:
            target=retire_one(r,expected,record)
            destroy_retired(target,r)
            record({'event':'removed','revision':r['revision']})
        after = free_bytes(BASE)
        result = {'event':'verified','removed':len(revisions),'free_before':before,
                  'free_after':after,'reclaimed_bytes':after-before,'health_after':health()}
        record(result)
    return {**result,'receipt':str(path)}


def observe_interrupted_retirement(request_id, plan_hash):
    """Read-only observation of a specific acknowledged atomic operation.

    The caller holds the ordinary lifecycle flock. No replay of unstarted
    removals and no new deletion authorization is implied by this result.
    """
    require(re.fullmatch(r'[a-f0-9]{64}',plan_hash),'Invalid acknowledged plan digest')
    journals=[]
    for path in sorted(RECEIPTS.glob(receipt_prefix()+'*.jsonl')):
        require(path.is_file() and not path.is_symlink() and path.stat().st_size<=1024*1024,
                'Invalid collection journal')
        rows=[json.loads(line) for line in path.read_bytes().splitlines(keepends=True)
              if line.endswith(b'\n')]
        if rows and rows[0].get('request_id')==request_id:
            require(rows[0].get('event')=='plan','Invalid operation journal')
            journals.append(rows)
    require(len(journals)<=1,'Ambiguous operation journal')
    counts={'intact':0,'detached':0,'absent':0}
    if not journals:
        # Atomic protocol writes and syncs the plan before any rename.
        require(not any(p.name.endswith('-'+plan_hash) for p in BASE.glob('.retired-*')),
                'Retirement without operation journal')
    else:
        rows=journals[0];first=rows[0];value=first['plan']
        require(first['sha256']==plan_hash and digest(canonical(value))==plan_hash,
                'Acknowledged plan differs')
        schema=value.get('schema')
        require(schema in (plan_schema(),'operium.release-retirement-recovery/v1'),'Unknown operation plan')
        recovery=schema=='operium.release-retirement-recovery/v1'
        require(not recovery or value.get('target')==TARGET,'Recovery target differs')
        releases=value['releases']
        require(0<len(releases)<=4 and len({p['revision'] for p in releases})==len(releases),'Invalid batch')
        refs=live_refs();retired_refs=live_refs(RETIRED_PATTERN)
        for proof in releases:
            rev=proof['revision']
            name=retired_name(rev,proof['original_plan_sha256'] if recovery else plan_hash)
            if recovery:require(proof['retired']==name,'Recovery identity differs')
            original=BASE/rev;detached=BASE/name
            intent=any(row.get('event')==('resume_intent' if recovery else 'remove_intent') and
                       row.get('revision')==rev and row.get('retired')==name for row in rows)
            if os.path.lexists(original):
                require(not recovery and not os.path.lexists(detached) and not any(row.get('revision')==rev and row.get('event') in ('retired','removed') for row in rows),'Original recreated or ambiguous')
                exact_directory(original,proof)
                counts['intact']+=1
            elif os.path.lexists(detached):
                require((recovery or intent) and name not in retired_refs and rev not in refs,
                        'Detached release not safely reconciled')
                exact_directory(detached,proof,check_mtime=False)
                counts['detached']+=1
            else:
                require(intent and rev not in refs and name not in retired_refs,
                        'Absent release not safely reconciled')
                counts['absent']+=1
    # A subsequent normal scan must freshly qualify any unfinished work.
    return {'schema':'operium.atomic-retirement-observation/v1','request_id':request_id,
            'plan_sha256':plan_hash,'target':TARGET,'counts':counts,'health':health()}


def reconcile_observation(request_id,plan_hash):
    protected_lock_proof(3,request_id)
    fd=os.open(LIFECYCLE_LOCK,os.O_RDWR|os.O_NOFOLLOW)
    try:
        st=os.fstat(fd)
        require(stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and st.st_nlink==1,
                'Unexpected release lifecycle lock')
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        with ScanBudget(65):
            return observe_interrupted_retirement(request_id,plan_hash)
    finally:os.close(fd)


def protected_lock_proof(fd, request_id):
    """The broker lends a read-only descriptor of its existing private lock."""
    st = os.fstat(fd)
    require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and stat.S_IMODE(st.st_mode) == 0o600
            and st.st_nlink == 1, 'Protected deployment lock required')
    require(fcntl.fcntl(fd, fcntl.F_GETFL) & os.O_ACCMODE == os.O_RDONLY,
            'Read-only lock proof required')
    require(os.pread(fd, 256, 0) == (request_id+'\n').encode()
            and request_id.startswith('ona-self-gc-' if TARGET=='operium-node-agent' else 'ona-gc-'), 'Deployment lock identity differs')


def current_pins():
    # Keep the canonical desired revision, local unpublished preparation,
    # and every referenced release. Fetch does not modify the checkout.
    repo=REPOS/('operium' if TARGET=='operium-node-agent' else 'cogentia')
    output = git(repo,'ls-remote','--exit-code','origin','refs/heads/main').decode().split()
    require(len(output)==2 and SHA.fullmatch(output[0]) and output[1]=='refs/heads/main',
            'Canonical desired revision unavailable')
    local = git(repo,'rev-parse','HEAD').decode().strip()
    require(SHA.fullmatch(local), 'Local revision unavailable')
    return {output[0],local}


PREPARATION_PATTERN = r'\.convergence-[A-Za-z0-9]{6}'


def qualify_duplicate_preparation(base, repos, stage):
    """Only a manifestless, source-only preparation duplicated by a complete
    published MCP release is eligible. No age-based cleanup or release effect.
    """
    st=stage.lstat()
    require(stage.parent==base and re.fullmatch(PREPARATION_PATTERN,stage.name)
            and stat.S_ISDIR(st.st_mode) and st.st_uid==os.getuid(),
            'Unexpected preparation root')
    require(set(p.name for p in stage.iterdir())=={'cogentia','Inox','inseme','operium'},
            'Unexpected preparation entries')
    app=stage/'cogentia'
    require(not app.is_symlink() and app.is_dir() and not (app/'REVISION').is_symlink(),
            'Invalid preparation revision marker')
    rev=(app/'REVISION').read_text().strip()
    require(SHA.fullmatch(rev) is not None, 'Invalid preparation revision')
    require((base/rev/'convergence.json').is_file(), 'Completed duplicate missing')
    source=qualify_historical(base,repos,rev,stage)
    duplicate=qualify(base,repos,rev,set())
    require(duplicate['manifest'].get('schema')=='operium.mcp-release/v2'
            and source['links']==duplicate['links']
            and source.get('events_runtime')==duplicate.get('events_runtime'), 'Completed duplicate differs')
    return {'stage':stage.name, **source, 'duplicate_manifest_sha256':duplicate['manifest_sha256']}


def reconcile_preparations():
    # Owner-local preparation lifecycle, NOT published-release collection.
    # Never remove the SHA-named duplicate or alter protected broker policy.
    require(TARGET=='mcp-cogentia','Unsupported preparation target')
    fd=os.open(LIFECYCLE_LOCK,os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    try:
        st=os.fstat(fd)
        require(stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and st.st_nlink==1,
                'Unexpected release lifecycle lock')
        try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:return {'ok':False,'state':'busy','removed':0}
        stages=sorted(BASE.glob('.convergence-*'))
        if not stages:return {'ok':True,'state':'current','removed':0}
        stage=stages[0]
        try:
            with ScanBudget(50) as budget:
                proof=qualify_duplicate_preparation(BASE,REPOS,stage)
                require(stage.name not in live_refs(PREPARATION_PATTERN),
                        'Preparation is referenced')
                exact_directory(stage,proof)
                before=free_bytes(BASE);prehealth=health()
                budget.finish()
            receipt=RECEIPTS/('mcp-preparation-'+str(time.time_ns())+'.jsonl')
            with receipt.open('x') as out:
                def record(value):
                    out.write(json.dumps(value,sort_keys=True)+'\n');out.flush();os.fsync(out.fileno())
                record({'event':'remove_intent','proof':proof,'health':prehealth,
                        'available_before':before})
                sync_directory(RECEIPTS)
                exact_directory(stage,proof)
                require(shutil.rmtree.avoids_symlink_attacks,'No safe directory removal implementation')
                shutil.rmtree(stage)
                require(not os.path.lexists(stage),'Preparation still exists')
                sync_directory(BASE)
                record({'event':'removed','stage':stage.name})
                after=free_bytes(BASE);posthealth=health()
                record({'event':'verified','health':posthealth,'available_after':after})
            return {'ok':True,'state':'verified','removed':1,'stage':stage.name,
                    'revision':proof['revision'],'reclaimed_bytes':after-before,'receipt':receipt.name}
        except (ValueError,OSError,subprocess.CalledProcessError,ScanBudgetExhausted) as e:
            # Unknown or partially removed preparations remain visible and block
            # collection. An intent journal, if present, records actual effects.
            return {'ok':False,'state':'preparation_reconciliation_required',
                    'stage':stage.name,'error':str(e).split(':')[0][:120]}
    finally:os.close(fd)


def collection_root_identity(directory, base, repos, target):
    app='operium' if target=='operium-node-agent' else 'cogentia'
    if directory==str(repos/app):
        require((repos/app).is_dir() and not (repos/app).is_symlink()
                and (repos/app).resolve()==repos/app, 'Unexpected canonical root')
        return 'main'
    match=re.fullmatch(re.escape(str(base))+r'/([a-f0-9]{40})/'+app,directory)
    require(match is not None,'Unexpected active release directory')
    return match.group(1)


def active_collection_identity():
    directory=subprocess.check_output(['systemctl','show',TARGET+'.service','-p','WorkingDirectory','--value'],text=True).strip()
    return collection_root_identity(directory,BASE,REPOS,TARGET)


def collect(request_id, *, phase_protocol=False):
    protected_lock_proof(3, request_id)
    if phase_protocol:
        print(json.dumps({'phase':'ready','request_id':request_id}),flush=True)
    prefix='ona-self-gc-' if TARGET=='operium-node-agent' else 'ona-gc-'
    match=re.fullmatch(re.escape(prefix)+r'(main|[a-f0-9]{40})-[0-9]{13}',request_id)
    require(match is not None and active_collection_identity()==match.group(1),
            'Collection runtime identity differs')
    fd = os.open(LIFECYCLE_LOCK, os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW, 0o600)
    try:
        st=os.fstat(fd)
        require(stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and st.st_nlink==1,
                'Unexpected release lifecycle lock')
        try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:return {'ok':False,'state':'busy','removed':0}
        # Only the existing convergence worker schedules this collector.
        # A previous interrupted preparation is not eligible.
        if any(BASE.glob('.convergence-*')) or any(BASE.glob('.prepare-*')):
            return {'ok':False,'state':'preparation_present','removed':0}
        try:
            with ScanBudget() as budget:
                pending=retirement_proofs()
                if pending:
                    complete=False
                    result={'ok':True,'state':'verified',**resume_retirements(pending[:4],budget=budget,
                            gate=(lambda expected:broker_phase_gate(request_id,expected)) if phase_protocol else None,
                            request_id=request_id)}
                else:
                    pins=current_pins()
                    protected=pins|live_refs()
                    eligible=[]
                    rejected=0
                    for p in sorted(BASE.iterdir()):
                        if not SHA.fullmatch(p.name) or p.name in protected:continue
                        try:eligible.append(qualify(BASE,REPOS,p.name,protected))
                        except (ValueError,OSError,subprocess.CalledProcessError):rejected+=1
                        if len(eligible)>=4:break
                    # Removing a leaf can expose another leaf. Stop only after a scan
                    # finds no qualified leaf, never merely because a batch is short.
                    complete=not eligible
                    if not eligible:result={'ok':True,'state':'current','removed':0,'unqualified':rejected}
                    else:
                        prepared={'schema':plan_schema(),'pins':sorted(pins),'releases':eligible}
                        raw=canonical(prepared)
                        require(current_pins()==pins,'Canonical desired revision advanced')
                        result={'ok':True,'state':'verified',**apply(raw,digest(raw),budget=budget,gate=(lambda expected:broker_phase_gate(request_id,expected)) if phase_protocol else None,request_id=request_id),'unqualified':rejected}
        except ScanBudgetExhausted:
            # The protected broker already recognizes busy as a clean
            # no-effect deferral. No cache claims a completed scan.
            return {'ok':False,'state':'busy','removed':0,'reason':'scan_budget_exhausted'}
        # Only a completed scan for the exact active revision suppresses
        # subsequent scans. A full batch remains outstanding work.
        active=active_collection_identity()
        require(active==match.group(1),'Collection runtime identity changed')
        result.update(active=active,complete=complete,collector_sha256=COLLECTOR_SHA256)
        temp=RECEIPTS/(receipt_prefix()+'latest.'+str(os.getpid())+'.tmp')
        with temp.open('x') as out:
            out.write(json.dumps(result,sort_keys=True)+'\n');out.flush();os.fsync(out.fileno())
        os.replace(temp,RECEIPTS/(receipt_prefix()+'latest.json'))
        return result
    finally:os.close(fd)


def main():
    global BASE,TARGET
    a = argparse.ArgumentParser(description=__doc__)
    a.add_argument('--revision', action='append', default=[])
    a.add_argument('--pin', action='append', default=[])
    a.add_argument('--apply-plan', type=Path)
    a.add_argument('--expected-sha256')
    a.add_argument('--collect-request')
    a.add_argument('--phase-protocol-v1',action='store_true')
    a.add_argument('--phase-protocol-v2',action='store_true')
    a.add_argument('--observe-interrupted-plan')
    a.add_argument('--target',choices=('mcp-cogentia','operium-node-agent'),default='mcp-cogentia')
    a.add_argument('--inspect',action='store_true')
    a.add_argument('--reconcile-preparations',action='store_true')
    a.add_argument('--prepare-ona-runtime',action='store_true')
    a.add_argument('--prepare-mcp-events-runtime',metavar='RELEASE')
    a.add_argument('--verify-living-events-runtime',action='store_true')
    a.add_argument('--node-version')
    a.add_argument('--verify-ona-release', metavar='REVISION')
    args = a.parse_args()
    require(not (args.phase_protocol_v1 or args.phase_protocol_v2 or args.observe_interrupted_plan) or args.collect_request,'Collection protocol requires a broker request')
    require(not (args.phase_protocol_v1 and args.phase_protocol_v2),'Ambiguous protocol')
    TARGET=args.target
    if TARGET=='operium-node-agent':BASE=ONA_BASE
    require(os.geteuid() != 0 and BASE.is_dir() and not BASE.is_symlink()
            and BASE.stat().st_uid == os.geteuid(), 'Run as ordinary release owner')
    if args.verify_living_events_runtime:
        require(TARGET=='mcp-cogentia' and args.node_version is not None and
                not any((args.inspect,args.prepare_ona_runtime,args.prepare_mcp_events_runtime,
                         args.collect_request,args.revision,args.pin,args.apply_plan,args.expected_sha256,
                         args.verify_ona_release,args.reconcile_preparations,args.observe_interrupted_plan)),
                'Unexpected Events verification arguments')
        print(json.dumps(verify_living_events_runtime(args.node_version),sort_keys=True))
        return
    if args.prepare_mcp_events_runtime is not None:
        require(TARGET=='mcp-cogentia' and args.node_version is not None and
                not any((args.inspect,args.prepare_ona_runtime,args.collect_request,
                         args.revision,args.pin,args.apply_plan,args.expected_sha256,
                         args.verify_ona_release,args.reconcile_preparations)),
                'Unexpected Events preparation arguments')
        print(str(prepare_events_runtime(args.prepare_mcp_events_runtime,args.node_version)))
        return
    require(args.node_version is None,'Unexpected Node version')
    if args.reconcile_preparations:
        require(not any((args.inspect,args.prepare_ona_runtime,args.collect_request,
                         args.revision,args.pin,args.apply_plan,args.expected_sha256,
                         args.verify_ona_release)), 'Unexpected preparation reconciliation arguments')
        print(json.dumps(reconcile_preparations(),sort_keys=True))
    elif args.verify_ona_release is not None:
        require(TARGET=='operium-node-agent' and not any((args.inspect,args.prepare_ona_runtime,
                args.collect_request,args.revision,args.pin,args.apply_plan,args.expected_sha256)),
                'Unexpected deployment qualification arguments')
        print(canonical(qualify_ona_deployment(args.verify_ona_release)).decode(), end='')
    elif args.prepare_ona_runtime:
        require(TARGET=='operium-node-agent' and not args.inspect and not args.collect_request and
                not args.revision and not args.pin and not args.apply_plan and not args.expected_sha256,
                'Unexpected runtime preparation arguments')
        cwd=Path(subprocess.check_output(['systemctl','show','operium-node-agent.service','-p','WorkingDirectory','--value'],text=True).strip())
        require(cwd.parent.parent==ONA_BASE and SHA.fullmatch(cwd.parent.name) and cwd.name=='operium',
                'Unexpected ONA execution root')
        manifest=json.loads((cwd.parent/'release-manifest.json').read_bytes())
        require(manifest.get('operium')==cwd.parent.name and manifest.get('package_lock_sha256')==
                digest((cwd/'package-lock.json').read_bytes()),'Active ONA dependency identity differs')
        print(str(prepare_ona_runtime(cwd,ONA_RUNTIME,manifest.get('node'))))
    elif args.inspect:
        require(not args.collect_request and not args.revision and not args.pin and not args.apply_plan and not args.expected_sha256,'Unexpected inspection arguments')
        protected=current_pins()|live_refs()
        items=[]
        for p in sorted(BASE.iterdir()):
            if not SHA.fullmatch(p.name):continue
            try:
                qualify(BASE,REPOS,p.name,protected)
                state='qualified'
            except (ValueError,OSError,subprocess.CalledProcessError) as e:
                state=str(e).split(':')[0][:120]
            items.append({'revision':p.name,'state':state})
        print(json.dumps({'target':TARGET,'items':items},sort_keys=True))
    elif args.collect_request:
        require(not args.revision and not args.pin and not args.apply_plan and not args.expected_sha256, 'Unexpected collection arguments')
        if args.observe_interrupted_plan:
            require(not (args.phase_protocol_v1 or args.phase_protocol_v2),'Unexpected observation protocol')
            protected_lock_proof(3,args.collect_request)
            print(json.dumps({'phase':'ready','request_id':args.collect_request}),flush=True)
            result=reconcile_observation(args.collect_request,args.observe_interrupted_plan)
        else:result=collect(args.collect_request,phase_protocol=args.phase_protocol_v1 or args.phase_protocol_v2)
        print(json.dumps(result,sort_keys=True),flush=True)
    elif args.apply_plan:
        raise ValueError('Production collection requires the protected broker route')
    else:
        require(not args.expected_sha256, 'Unexpected plan digest')
        print(canonical(plan(args.revision, args.pin)).decode(), end='')


if __name__ == '__main__':
    main()
