#!/usr/bin/env python3
"""Exercise the source-only collector on disposable fixture repositories."""
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile

spec = importlib.util.spec_from_file_location('gc',Path(__file__).parent/'ops/mcp-release-gc.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

def reject(fn,reason):
    try:fn()
    except (ValueError,OSError) as exc:assert reason in str(exc),exc
    else:raise AssertionError('Expected rejection: '+reason)

def git(p,*a):
    return subprocess.check_output(['git','-C',str(p),*a],stderr=subprocess.DEVNULL).decode().strip()

with tempfile.TemporaryDirectory(prefix='mcp-gc-fixture-') as td:
    root=Path(td);base=root/'releases';base.mkdir();repos=root/'repos';repos.mkdir()
    revisions={}
    for name,branch in [('cogentia','main'),('Inox','master')]:
        p=repos/name;p.mkdir();git(p,'init','-b',branch)
        (p/'source.txt').write_text(name+' source')
        git(p,'add','source.txt');git(p,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','fixture')
        rev=git(p,'rev-parse','HEAD');git(p,'update-ref','refs/remotes/origin/'+branch,rev);revisions[name]=rev
    rev=revisions['cogentia'];release=base/rev;release.mkdir()
    shared=root/'shared';shared.mkdir()
    for name in revisions:
        q=release/name;q.mkdir()
        (q/'source.txt').write_bytes((repos/name/'source.txt').read_bytes())
        (q/'REVISION').write_text(revisions[name]+'\n')
    for rel in ('inseme','operium','cogentia/node_modules'):
        (release/rel).symlink_to(shared)
    (shared/'preserve.txt').write_text('must survive')
    (release/'convergence.json').write_text(json.dumps({'desired':rev,'inox':revisions['Inox'],'inseme':str(shared),'operium':str(shared)}))
    m.qualify(base,repos,rev,set())
    reject(lambda:m.qualify(base,repos,rev,{rev}),'Referenced')
    ref=root/'ref';ref.symlink_to(release/'Inox')
    assert rev in m.incoming(base,[root])
    nested=root/'nested';nested.mkdir()
    indirect=nested/'indirect';indirect.symlink_to(ref)
    assert rev in m.incoming(base,[nested])
    dangling=nested/'dangling';dangling.symlink_to(release/'missing')
    assert rev in m.incoming(base,[nested])
    ref.unlink();indirect.unlink();dangling.unlink()
    assert rev not in m.incoming(base,[nested])
    p=release/'Inox'/'source.txt';p.write_text('different')
    reject(lambda:m.qualify(base,repos,rev,set()),'Source differs')
    p.write_bytes((repos/'Inox'/'source.txt').read_bytes())
    extra=release/'cogentia'/'unique.txt';extra.write_text('unique')
    reject(lambda:m.qualify(base,repos,rev,set()),'Unexpected source extras')
    extra.unlink()
    m.BASE=base;m.REPOS=repos;m.RECEIPTS=root/'receipts';m.RECEIPTS.mkdir()
    m.live_refs=lambda:set()
    m.health=lambda:{'fixture':True}
    plan=m.canonical(m.plan([rev],[]));sha=m.digest(plan)
    reject(lambda:m.apply(plan,'0'*64),'Plan hash differs')
    m.live_refs=lambda:{rev}
    reject(lambda:m.apply(plan,sha),'Referenced')
    assert release.exists()
    m.live_refs=lambda:set()
    m.apply(plan,sha)
    assert not release.exists() and (shared/'preserve.txt').read_text()=='must survive'
    records=[json.loads(line) for line in next(m.RECEIPTS.iterdir()).read_text().splitlines()]
    assert [r['event'] for r in records]==['plan','remove_intent','retired','removed','verified']
print('MCP_THIN_RELEASE_GC_TEST_PASS')

# A real published v2 source tree with three shared dependencies.
with tempfile.TemporaryDirectory(prefix='mcp-gc-v2-') as td:
    root=Path(td);base=root/'releases';base.mkdir();repos=root/'repos';repos.mkdir()
    shared=root/'shared';shared.mkdir()
    revisions={}
    for name in ('Inox','inseme','operium'):
        q=shared/name;q.mkdir()
        rev={'Inox':'a','inseme':'b','operium':'c'}[name]*40
        revisions[name]=rev
        (q/'REVISION').write_text(rev+'\n')
        (q/'preserve.txt').write_text('must survive')
    runtime=shared/'inseme'/'.runtime-deps';runtime.mkdir()
    (runtime/'package-lock.json').write_text('{"lockfileVersion":3}\n')
    lockhash=m.digest((runtime/'package-lock.json').read_bytes())
    app=repos/'cogentia';app.mkdir();git(app,'init','-b','main')
    lock={'schema':'operium.mcp-release-dependencies/v1','revisions':revisions,'inseme_runtime_lock_sha256':lockhash}
    (app/'mcp-release-dependencies.json').write_text(json.dumps(lock))
    (app/'source.txt').write_text('v2 source')
    git(app,'add','.');git(app,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','v2')
    rev=git(app,'rev-parse','HEAD');git(app,'update-ref','refs/remotes/origin/main',rev)
    release=base/rev;release.mkdir();dest=release/'cogentia';dest.mkdir()
    for name in ('mcp-release-dependencies.json','source.txt'):
        (dest/name).write_bytes((app/name).read_bytes())
    (dest/'REVISION').write_text(rev+'\n')
    for name in revisions:(release/name).symlink_to(shared/name)
    (dest/'node_modules').symlink_to(shared)
    manifest={'schema':'operium.mcp-release/v2','desired':rev,'revisions':revisions,'inseme_runtime_lock_sha256':lockhash}
    mp=release/'convergence.json';mp.write_text(json.dumps(manifest))
    assert m.qualify(base,repos,rev,set())['manifest']==manifest
    # Interrupted source-only staging must be a byte-exact duplicate of a
    # complete release, and must preserve every borrowed dependency.
    import shutil
    stage=base/'.convergence-Ab12Cd'
    shutil.copytree(release,stage,symlinks=True)
    (stage/'convergence.json').unlink()
    proof=m.qualify_duplicate_preparation(base,repos,stage)
    assert proof['revision']==rev and proof['links']==m.qualify(base,repos,rev,set())['links']
    (stage/'cogentia/unique.txt').write_text('unique')
    reject(lambda:m.qualify_duplicate_preparation(base,repos,stage),'Unexpected source extras')
    (stage/'cogentia/unique.txt').unlink()
    link=stage/'operium';link.unlink();link.symlink_to(shared/'Inox')
    reject(lambda:m.qualify_duplicate_preparation(base,repos,stage),'Completed duplicate differs')
    link.unlink();link.symlink_to(shared/'operium')
    mp.rename(release/'manifest-hidden')
    reject(lambda:m.qualify_duplicate_preparation(base,repos,stage),'Completed duplicate missing')
    (release/'manifest-hidden').rename(mp)
    m.BASE=base;m.REPOS=repos;m.RECEIPTS=root/'prep-receipts';m.RECEIPTS.mkdir()
    m.LIFECYCLE_LOCK=m.RECEIPTS/'lifecycle.lock'
    m.live_refs=lambda pattern=None:{stage.name}
    m.health=lambda:{'fixture':True}
    assert not m.reconcile_preparations()['ok'] and stage.exists()
    m.live_refs=lambda pattern=None:set()
    result=m.reconcile_preparations()
    assert result['ok'] and result['removed']==1 and not stage.exists() and release.exists()
    assert all((shared/name/'preserve.txt').read_text()=='must survive' for name in revisions)
    records=[json.loads(line) for line in (m.RECEIPTS/result['receipt']).read_text().splitlines()]
    assert [r['event'] for r in records]==['remove_intent','removed','verified']
    assert m.reconcile_preparations()['state']=='current'
    reject(lambda:m.qualify(base,repos,rev,{rev}),'Referenced')
    ref=root/'incoming';ref.symlink_to(dest)
    assert rev in m.incoming(base,[root]);ref.unlink()
    mp.write_text(json.dumps({**manifest,'inseme_runtime_lock_sha256':'0'*64}))
    reject(lambda:m.qualify(base,repos,rev,set()),'published dependency lock')
    mp.write_text(json.dumps(manifest))
    extra=dest/'unique.txt';extra.write_text('unique')
    reject(lambda:m.qualify(base,repos,rev,set()),'Unexpected source extras');extra.unlink()
    (shared/'Inox'/'REVISION').write_text('0'*40+'\n')
    reject(lambda:m.qualify(base,repos,rev,set()),'Dependency revision differs')
    (shared/'Inox'/'REVISION').write_text(revisions['Inox']+'\n')
    m.BASE=base;m.REPOS=repos;m.RECEIPTS=root/'receipts';m.RECEIPTS.mkdir()
    m.live_refs=lambda:set();m.health=lambda:{'fixture':True}
    plan=m.canonical(m.plan([rev],[]));result=m.apply(plan,m.digest(plan))
    assert result['removed']==1 and not release.exists()
    assert all((shared/name/'preserve.txt').read_text()=='must survive' for name in revisions)
print('MCP_V2_SOURCE_ONLY_GC_TEST_PASS')

# Historical copies without a synthetic manifest are eligible only if
# they contain published source and borrowed dependencies, no extra evidence.
with tempfile.TemporaryDirectory(prefix='mcp-historical-source-') as td:
    root=Path(td);base=root/'releases';base.mkdir();repos=root/'repos';repos.mkdir()
    app=repos/'cogentia';app.mkdir();git(app,'init','-b','main')
    (app/'source.txt').write_text('published historical source')
    git(app,'add','.');git(app,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','historical')
    rev=git(app,'rev-parse','HEAD');git(app,'update-ref','refs/remotes/origin/main',rev)
    release=base/rev;release.mkdir();dest=release/'cogentia';dest.mkdir()
    (dest/'source.txt').write_bytes((app/'source.txt').read_bytes())
    (dest/'REVISION').write_text(rev+'\n')
    shared=root/'shared';shared.mkdir();(shared/'keep').write_text('keep')
    (dest/'node_modules').symlink_to(shared);(release/'inseme').symlink_to(shared)
    assert m.qualify(base,repos,rev,set())['manifest']['schema']=='operium.historical-source-only/v1'
    (release/'test-release.log').write_text('unique receipt')
    reject(lambda:m.qualify(base,repos,rev,set()),'Historical evidence not preserved')
    (release/'test-release.log').unlink()
    reject(lambda:m.qualify(base,repos,rev,{rev}),'Referenced')
    m.BASE=base;m.REPOS=repos;m.RECEIPTS=root/'receipts';m.RECEIPTS.mkdir()
    m.live_refs=lambda:set();m.health=lambda:{'fixture':True}
    plan=m.canonical(m.plan([rev],[]));result=m.apply(plan,m.digest(plan))
    assert result['removed']==1 and not release.exists() and (shared/'keep').exists()
print('MCP_HISTORICAL_SOURCE_ONLY_GC_TEST_PASS')

# ONA uses the same source-only proof and removal engine with a separate
# target, schema and receipt prefix. Its shared dependency is preserved.
with tempfile.TemporaryDirectory(prefix='ona-gc-fixture-') as td:
    root=Path(td);base=root/'releases';base.mkdir();repos=root/'repos';repos.mkdir()
    app=repos/'operium';app.mkdir();git(app,'init','-b','main')
    (app/'package-lock.json').write_text('{"lockfileVersion":3}\n')
    (app/'source.txt').write_text('published ONA source')
    git(app,'add','.');git(app,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','ONA')
    rev=git(app,'rev-parse','HEAD');git(app,'update-ref','refs/remotes/origin/main',rev)
    release=base/rev;release.mkdir();dest=release/'operium';dest.mkdir()
    for name in ('source.txt','package-lock.json'):(dest/name).write_bytes((app/name).read_bytes())
    (dest/'REVISION').write_text(rev+'\n')
    shared=root/'shared';shared.mkdir()
    for name in ('cogentia','inseme'):
        q=shared/name;q.mkdir();(q/'REVISION').write_text('a'*40+'\n')
        (release/name).symlink_to(q)
    (dest/'node_modules').symlink_to(shared)
    manifest={'operium':rev,'cogentia':'a'*40,'inseme':'a'*40,'node':'v26.13.1',
              'package_lock_sha256':m.digest((app/'package-lock.json').read_bytes())}
    (release/'release-manifest.json').write_text(json.dumps(manifest))
    m.TARGET='operium-node-agent'
    assert m.qualify(base,repos,rev,set())['manifest']==manifest
    reject(lambda:m.qualify(base,repos,rev,{rev}),'Referenced')
    ref=root/'active-ref';ref.symlink_to(dest);assert rev in m.incoming(base,[root]);ref.unlink()
    (dest/'source.txt').write_text('unique');reject(lambda:m.qualify(base,repos,rev,set()),'Source differs')
    (dest/'source.txt').write_bytes((app/'source.txt').read_bytes())
    m.BASE=base;m.REPOS=repos;m.RECEIPTS=root/'receipts';m.RECEIPTS.mkdir()
    m.live_refs=lambda:set();m.health=lambda:{'fixture':True}
    plan=m.canonical(m.plan([rev],[]));result=m.apply(plan,m.digest(plan))
    assert result['removed']==1 and not release.exists() and shared.exists()
    assert Path(result['receipt']).name.startswith('ona-self-gc-')
    m.TARGET='mcp-cogentia'
print('ONA_THIN_RELEASE_GC_TEST_PASS')

with tempfile.TemporaryDirectory(prefix='ona-shared-runtime-') as td:
    import os
    root=Path(td);base=root/'releases';base.mkdir();repos=root/'repos';repos.mkdir()
    m.ONA_RUNTIME=root/'shared-runtime';m.TARGET='operium-node-agent'
    app=repos/'operium';app.mkdir();git(app,'init','-b','main')
    (app/'package-lock.json').write_text('{"lockfileVersion":3}\n')
    (app/'source.txt').write_text('ONA source')
    git(app,'add','.');git(app,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','ONA')
    rev=git(app,'rev-parse','HEAD');git(app,'update-ref','refs/remotes/origin/main',rev)
    release=base/rev;release.mkdir();dest=release/'operium';dest.mkdir()
    for name in ('source.txt','package-lock.json'):(dest/name).write_bytes((app/name).read_bytes())
    (dest/'REVISION').write_text(rev+'\n')
    shared=root/'siblings';shared.mkdir()
    for name in ('cogentia','inseme'):
        q=shared/name;q.mkdir();(q/'REVISION').write_text('a'*40+'\n')
        (release/name).symlink_to(q)
    deps=dest/'node_modules';deps.mkdir();(deps/'dependency.js').write_text('export const value = 42;')
    (deps/'alias.js').symlink_to('dependency.js')
    manifest={'operium':rev,'cogentia':'a'*40,'inseme':'a'*40,'node':'v26.13.1',
              'package_lock_sha256':m.digest((app/'package-lock.json').read_bytes())}
    (release/'release-manifest.json').write_text(json.dumps(manifest))
    reject(lambda:m.qualify(base,repos,rev,set()),'Shared npm runtime unavailable')
    resource=m.prepare_ona_runtime(dest,m.ONA_RUNTIME,manifest['node'])
    assert m.prepare_ona_runtime(dest,m.ONA_RUNTIME,manifest['node'])==resource
    assert m.qualify(base,repos,rev,set())['owned_duplicate']['replacement']==str(resource)
    # A deployment may be referenced, and must not enumerate GC references.
    m.ONA_BASE=base;m.REPOS=repos
    def forbidden_scan():raise AssertionError('deployment must not scan retirement references')
    m.live_refs=forbidden_scan
    assert m.qualify_ona_deployment(rev)['revision']==rev
    reject(lambda:m.qualify_ona_deployment('invalid'),'Referenced or invalid revision')
    (dest/'source.txt').write_text('tampered')
    reject(lambda:m.qualify_ona_deployment(rev),'Source differs')
    (dest/'source.txt').write_text('ONA source')
    reject(lambda:m.qualify(base,repos,rev,{rev}),'Referenced')
    (deps/'external').symlink_to('../source.txt')
    reject(lambda:m.dependency_tree_digest(deps),'Nonrelocatable dependency link')
    (deps/'external').unlink()
    (deps/'dependency.js').write_text('unique')
    reject(lambda:m.qualify(base,repos,rev,set()),'Shared npm runtime unavailable')
    (deps/'dependency.js').write_text('export const value = 42;')
    m.BASE=base;m.REPOS=repos;m.RECEIPTS=root/'receipts';m.RECEIPTS.mkdir()
    m.live_refs=lambda:set();m.health=lambda:{'fixture':True}
    plan=m.canonical(m.plan([rev],[]))
    def deny_gate(expected):raise ValueError('gate denied')
    reject(lambda:m.apply(plan,m.digest(plan),gate=deny_gate),'gate denied')
    assert release.exists() and not list(m.RECEIPTS.iterdir())
    result=m.apply(plan,m.digest(plan))
    assert result['removed']==1 and not release.exists() and resource.is_dir()
    assert (resource/'alias.js').read_text()=='export const value = 42;'
print('ONA_SHARED_RUNTIME_GC_TEST_PASS')

# A pre-deletion deadline is a clean deferral, not an interrupted removal.
import time
try:
    with m.ScanBudget(0.02):
        time.sleep(0.08)
except m.ScanBudgetExhausted:
    pass
else:
    raise AssertionError('scan deadline not enforced')
with m.ScanBudget(0.02) as budget:
    budget.finish()
    time.sleep(0.04)
print('PRE_DELETION_SCAN_BUDGET_TEST_PASS')

# The gate must be acknowledged before a deletion journal or removal exists.
import io
from unittest.mock import patch
with patch.object(m.sys,'stdin',io.StringIO('DENIED\n')),patch('builtins.print') as output:
    reject(lambda:m.broker_phase_gate('ticket','a'*64),'did not acknowledge')
    assert json.loads(output.call_args.args[0])=={'phase':'delete','request_id':'ticket','plan_sha256':'a'*64}
with patch.object(m.sys,'stdin',io.StringIO('DELETE '+'a'*64+'\n')),patch('builtins.print'):
    m.broker_phase_gate('ticket','a'*64)
print('PROTECTED_COLLECTION_PHASE_GATE_TEST_PASS')

# Simulate a kill during physical deletion: the original published name is
# absent, the detached inode remains, and a fresh broker gate is required.
with tempfile.TemporaryDirectory(prefix='mcp-retirement-recovery-') as td:
    import os
    root=Path(td);base=root/'releases';base.mkdir();repos=root/'repos';repos.mkdir()
    m.BASE=base;m.REPOS=repos;m.RECEIPTS=root/'receipts';m.RECEIPTS.mkdir()
    m.TARGET='mcp-cogentia'
    app=repos/'cogentia';app.mkdir();git(app,'init','-b','main')
    (app/'source.txt').write_text('published')
    git(app,'add','.');git(app,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','source')
    rev=git(app,'rev-parse','HEAD');git(app,'update-ref','refs/remotes/origin/main',rev)
    release=base/rev;release.mkdir();dest=release/'cogentia';dest.mkdir()
    (dest/'source.txt').write_text('published');(dest/'REVISION').write_text(rev+'\n')
    shared=root/'shared';shared.mkdir();(shared/'keep').write_text('keep')
    (dest/'node_modules').symlink_to(shared);(release/'inseme').symlink_to(shared)
    m.live_refs=lambda *a:set();m.current_pins=lambda:set();m.health=lambda:{'fixture':True}
    raw=m.canonical(m.plan([rev],[]));h=m.digest(raw)
    # Real uncatchable process interruption during removal, not a handled
    # exception or a finally-block cleanup.
    pid=os.fork()
    if pid==0:
        def killed(path,proof):
            (path/'cogentia'/'source.txt').unlink()
            os.kill(os.getpid(),m.signal.SIGKILL)
        with patch.object(m,'destroy_retired',killed):
            m.apply(raw,h,gate=lambda d:None,request_id='original-ticket')
        os._exit(99)
    _,status=os.waitpid(pid,0)
    assert os.WIFSIGNALED(status) and os.WTERMSIG(status)==m.signal.SIGKILL
    retired=base/m.retired_name(rev,h)
    assert not release.exists() and retired.is_dir()
    proofs=m.retirement_proofs();assert len(proofs)==1
    observation=m.observe_interrupted_retirement('original-ticket',h)
    assert observation['counts']=={'intact':0,'detached':1,'absent':0}
    reject(lambda:m.observe_interrupted_retirement('original-ticket','0'*64),'Acknowledged plan differs')

    # A recreated release or incoming link must stop recovery.
    release.mkdir();reject(m.retirement_proofs,'Original release recreated');release.rmdir()
    ref=root/'retired-ref';ref.symlink_to(retired)
    assert retired.name in m.incoming(base,[root],name_pattern=m.RETIRED_PATTERN)
    m.live_refs=lambda pattern=r'[a-f0-9]{40}':{retired.name} if pattern==m.RETIRED_PATTERN else set()
    reject(lambda:m.resume_retirements(proofs,gate=lambda d:None),'Retired directory is referenced')
    ref.unlink();m.live_refs=lambda *a:set()
    def refuse(h):raise ValueError('recovery gate denied')
    reject(lambda:m.resume_retirements(proofs,gate=refuse),'recovery gate denied')
    assert retired.exists()
    # Avoid the same-second same-PID receipt collision in this in-process
    # fixture; production retries are different broker child processes.
    with patch.object(m.os,'getpid',return_value=os.getpid()+1):
        result=m.resume_retirements(proofs,gate=lambda d:None,request_id='recovery-ticket')
    assert result['removed']==1 and not retired.exists() and m.retirement_proofs()==[]
    assert m.observe_interrupted_retirement('original-ticket',h)['counts']=={'intact':0,'detached':0,'absent':1}

    assert (shared/'keep').read_text()=='keep'
    unknown=base/m.retired_name('b'*40,'c'*64);unknown.mkdir()
    reject(m.retirement_proofs,'Retirement evidence missing')
    unknown.rmdir()
print('ATOMIC_RETIREMENT_INTERRUPTION_RECOVERY_TEST_PASS')

# The nested Events install must be recoverable from a content-identical,
# independently located resource. No arbitrary node_modules exception.
with tempfile.TemporaryDirectory(prefix='mcp-events-runtime-') as td:
    import shutil
    root=Path(td);base=root/'releases';base.mkdir();repos=root/'repos';repos.mkdir()
    m.BASE=base;m.REPOS=repos;m.MCP_EVENTS_RUNTIME=root/'shared-events'
    m.TARGET='mcp-cogentia'
    app=repos/'cogentia';app.mkdir();git(app,'init','-b','main')
    events=app/'deploy/mcp-events-runtime';events.mkdir(parents=True)
    (events/'package.json').write_text('{"name":"fixture"}\n')
    (events/'package-lock.json').write_text('{"lockfileVersion":3}\n')
    (app/'source.txt').write_text('published')
    git(app,'add','.');git(app,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','events')
    rev=git(app,'rev-parse','HEAD');git(app,'update-ref','refs/remotes/origin/main',rev)
    release=base/rev;release.mkdir();dest=release/'cogentia'
    shutil.copytree(app,dest,ignore=shutil.ignore_patterns('.git'))
    (dest/'REVISION').write_text(rev+'\n')
    shared=root/'siblings';shared.mkdir()
    (dest/'node_modules').symlink_to(shared);(release/'inseme').symlink_to(shared)
    mods=dest/m.EVENTS_MODULES;mods.mkdir()
    (mods/'package.js').write_text('export const fixture=1;')
    (mods/'alias.js').symlink_to('package.js')
    reject(lambda:m.qualify(base,repos,rev,set()),'Shared Events runtime unavailable')
    resource=m.prepare_events_runtime(rev,'v26.13.1')
    assert resource==m.prepare_events_runtime(rev,'v26.13.1')
    proof=m.qualify(base,repos,rev,set())['events_runtime']
    assert proof['owned_duplicate'] and proof['replacement']==str(resource)
    (mods/'package.js').write_text('unique')
    reject(lambda:m.qualify(base,repos,rev,set()),'Shared Events runtime unavailable or differs')
    (mods/'package.js').write_text('export const fixture=1;')
    (dest/'unique.txt').write_text('untracked evidence')
    reject(lambda:m.qualify(base,repos,rev,set()),'Unexpected source extras')
    (dest/'unique.txt').unlink()
    shutil.rmtree(mods);mods.symlink_to(shared)
    reject(lambda:m.qualify(base,repos,rev,set()),'not a shared runtime')
    mods.unlink();mods.symlink_to(resource)
    assert not m.qualify(base,repos,rev,set())['events_runtime']['owned_duplicate']
    (resource/'package.js').write_text('tampered')
    reject(lambda:m.qualify(base,repos,rev,set()),'Shared Events runtime unavailable or differs')
    (resource/'package.js').write_text('export const fixture=1;')
    assert m.qualify(base,repos,rev,set())['links'][m.EVENTS_MODULES]==str(resource)
    # The canonical source uses the same content-identified shared resource.
    (app/m.EVENTS_MODULES).symlink_to(resource)
    assert m.verify_living_events_runtime('v26.13.1')['replacement']==str(resource)
    reject(lambda:m.verify_living_events_runtime('v25.0.0'),'Node identity differs')
    (resource/'package.js').write_text('tampered')
    reject(lambda:m.verify_living_events_runtime('v26.13.1'),'Shared Events runtime unavailable or differs')
    (resource/'package.js').write_text('export const fixture=1;')
print('MCP_EVENTS_SHARED_RUNTIME_GC_TEST_PASS')

with tempfile.TemporaryDirectory(prefix='gc-canonical-identity-') as td:
    root=Path(td).resolve()
    repos=root/'repos';repos.mkdir()
    base=root/'releases';base.mkdir()
    for target,app in [('mcp-cogentia','cogentia'),('operium-node-agent','operium')]:
        (repos/app).mkdir()
        assert m.collection_root_identity(str(repos/app),base,repos,target)=='main'
        assert m.collection_root_identity(str(base/('a'*40)/app),base,repos,target)=='a'*40
        reject(lambda:m.collection_root_identity(str(root/app),base,repos,target),'Unexpected active')
print('LIVING_CODE_COLLECTION_IDENTITY_TEST_PASS')

with tempfile.TemporaryDirectory(prefix='gc-borrowed-inseme-') as td:
    import shutil
    root=Path(td).resolve();repos=root/'repos';repos.mkdir()
    source=repos/'inseme';source.mkdir();git(source,'init','-b','main')
    pkg=source/'packages/cop-core';pkg.mkdir(parents=True)
    (pkg/'package.json').write_text('{"name":"@inseme/cop-core"}')
    (source/'apps/platform').mkdir(parents=True)
    (source/'apps/platform/source.js').write_text('export {};')
    git(source,'add','.');git(source,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','source')
    rev=git(source,'rev-parse','HEAD');git(source,'update-ref','refs/remotes/origin/main',rev)
    old=root/'old';old.mkdir()
    subprocess.run(['git','-C',str(source),'archive',rev],stdout=subprocess.PIPE,check=True)
    shutil.copytree(source,old/'inseme',ignore=shutil.ignore_patterns('.git'))
    q=old/'inseme';(q/'REVISION').write_text(rev+'\n')
    runtime=root/'runtime';(runtime/'node_modules/yaml').mkdir(parents=True)
    (q/'.runtime-deps').symlink_to(runtime)
    (q/'apps/platform/node_modules').symlink_to('../../.runtime-deps/node_modules')
    (q/'node_modules/@inseme').mkdir(parents=True)
    (q/'node_modules/@inseme/cop-core').symlink_to('../../packages/cop-core')
    (q/'node_modules/yaml').symlink_to('../.runtime-deps/node_modules/yaml')
    assert len(m.qualify_borrowed_inseme_source(repos,rev,q))==4
    (q/'unique.txt').write_text('keep')
    reject(lambda:m.qualify_borrowed_inseme_source(repos,rev,q),'Unexpected source extras')
    (q/'unique.txt').unlink()
    (q/'node_modules/yaml').unlink();(q/'node_modules/yaml').symlink_to(runtime)
    reject(lambda:m.qualify_borrowed_inseme_source(repos,rev,q),'generated link differs')
print('BORROWED_INSEME_SOURCE_GC_TEST_PASS')

with tempfile.TemporaryDirectory(prefix='gc-historical-evidence-') as td:
    import shutil
    root=Path(td).resolve();repos=root/'repos';repos.mkdir()
    m.RECEIPTS=root/'receipts';m.RECEIPTS.mkdir(mode=0o700)
    m.TARGET='mcp-cogentia'
    base=root/'releases';base.mkdir()
    for name,branch in [('cogentia','main'),('Inox','master')]:
        q=repos/name;q.mkdir();git(q,'init','-b',branch)
        (q/'source.txt').write_text(name+' source')
        if name=='Inox':
            (q/'experiments/javascript-inox').mkdir(parents=True)
            (q/'experiments/javascript-inox/main.js').write_text('export {};')
        git(q,'add','.');git(q,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','source')
        git(q,'update-ref','refs/remotes/origin/'+branch,git(q,'rev-parse','HEAD'))
    rev=git(repos/'cogentia','rev-parse','HEAD');p=base/rev;p.mkdir()
    shutil.copytree(repos/'cogentia',p/'cogentia',ignore=shutil.ignore_patterns('.git'))
    (p/'cogentia/REVISION').write_text(rev+'\n')
    (p/'Inox').mkdir()
    shutil.copytree(repos/'Inox/experiments',p/'Inox/experiments')
    (p/'Inox/REVISION').write_text(git(repos/'Inox','rev-parse','HEAD')+'\n')
    shared=root/'shared';shared.mkdir()
    (p/'inseme').symlink_to(shared);(p/'cogentia/node_modules').symlink_to(shared)
    assert m.qualify(base,repos,rev,set())['manifest']['schema']=='operium.historical-source-only/v1'
    (p/'test-release.log').write_text('historical test')
    reject(lambda:m.qualify(base,repos,rev,set()),'Historical evidence not preserved')
    evidence=m.RECEIPTS/'living-code-retired-evidence';evidence.mkdir(mode=0o700)
    (evidence/rev).mkdir(mode=0o700)
    f=evidence/rev/'test-release.log';f.write_text('historical test');f.chmod(0o600)
    assert m.qualify(base,repos,rev,set())['preserved_evidence']['test-release.log']['sha256']==m.digest(f.read_bytes())
    f.write_text('historical fake')
    reject(lambda:m.qualify(base,repos,rev,set()),'Historical evidence differs')
    f.write_text('historical test')
    (p/'Inox/experiments/javascript-inox/main.js').unlink()
    reject(lambda:m.qualify(base,repos,rev,set()),'Source differs')
print('HISTORICAL_INOX_PROJECTION_AND_EVIDENCE_GC_TEST_PASS')

with tempfile.TemporaryDirectory(prefix='gc-reproduced-cop-build-') as td:
    root=Path(td).resolve();m.RECEIPTS=root/'receipts';m.RECEIPTS.mkdir(mode=0o700)
    evidence=m.RECEIPTS/'living-code-retired-evidence';evidence.mkdir(mode=0o700)
    rev='a'*40
    source=root/rev/'inseme';source.mkdir(parents=True)
    dist=source/m.COP_BUILD_OUTPUT;dist.mkdir(parents=True)
    (dist/'index.js').write_text('export {};')
    runtime=source/'.runtime-deps'
    (runtime/'node_modules/typescript').mkdir(parents=True)
    (runtime/'package-lock.json').write_text('{"packages":{"node_modules/typescript":{"version":"5.9.3"}}}')
    (runtime/'node_modules/typescript/package.json').write_text('{"version":"5.9.3"}')
    ident=m.historical_cop_build_identity(source,rev)
    reject(lambda:m.verify_reproduced_cop_build(source,rev),'reproduction not preserved')
    (evidence/rev).mkdir(mode=0o700)
    p=evidence/rev/'cop-core-build.json'
    p.write_bytes(m.canonical({**ident,'rebuild_tree_sha256':ident['tree_sha256']}));p.chmod(0o600)
    assert m.verify_reproduced_cop_build(source,rev)['files']==1
    (dist/'index.js').write_text('changed')
    reject(lambda:m.verify_reproduced_cop_build(source,rev),'reproduction differs')
    (dist/'index.js').write_text('export {};')
    (dist/'unexpected').symlink_to('/tmp')
    reject(lambda:m.verify_reproduced_cop_build(source,rev),'Unexpected COP build output entry')
print('REPRODUCED_COP_BUILD_GC_TEST_PASS')

with tempfile.TemporaryDirectory(prefix='gc-pnpm-duplicate-') as td:
    root=Path(td).resolve();m.RECEIPTS=root/'receipts';m.RECEIPTS.mkdir(mode=0o700)
    evidence=m.RECEIPTS/'living-code-retired-evidence';evidence.mkdir(mode=0o700)
    base=root/'releases';base.mkdir()
    rev='a'*40;witness='b'*40
    for v in (rev,witness):
        app=base/v/'cogentia'
        tree=app/'node_modules';tree.mkdir(parents=True)
        (tree/'package.js').write_text('export {};')
        (tree/'alias').symlink_to('package.js')
        (tree/'.modules.yaml').write_text('metadata '+v)
        (tree/'.pnpm-workspace-state-v1.json').write_text('state '+v)
    release=base/rev;tree=release/'cogentia/node_modules'
    result=m.pnpm_duplicate_tree(tree)
    assert result==m.pnpm_duplicate_tree(base/witness/'cogentia/node_modules')
    reject(lambda:m.verify_pnpm_duplicate(base,release,{witness}),'proof missing')
    metadata={}
    for rel in m.PNPM_METADATA:
        f=evidence/rev/'cogentia/node_modules'/rel
        f.parent.mkdir(parents=True,exist_ok=True)
        f.write_bytes((tree/rel).read_bytes());f.chmod(0o600)
        metadata[rel]=m.digest(f.read_bytes())
    proof=evidence/rev/'pnpm-duplicate.json'
    proof.write_bytes(m.canonical({'schema':'operium.historical-pnpm-duplicate/v1',
        'release':rev,'witness':witness,**result,'metadata_sha256':metadata}));proof.chmod(0o600)
    assert m.verify_pnpm_duplicate(base,release,{witness})['files']==1
    reject(lambda:m.verify_pnpm_duplicate(base,release,set()),'witness must remain protected')
    (tree/'package.js').write_text('different')
    reject(lambda:m.verify_pnpm_duplicate(base,release,{witness}),'pnpm duplicate differs')
    (tree/'package.js').write_text('export {};')
    (tree/'.modules.yaml').write_text('changed')
    reject(lambda:m.verify_pnpm_duplicate(base,release,{witness}),'Historical evidence')
    (tree/'external').symlink_to('/tmp')
    reject(lambda:m.pnpm_duplicate_tree(tree),'Unexpected pnpm external link')
print('PNPM_EXACT_DUPLICATE_GC_TEST_PASS')

with tempfile.TemporaryDirectory(prefix='gc-pnpm-store-') as td:
    import hashlib
    root=Path(td).resolve();m.RECEIPTS=root/'receipts';m.RECEIPTS.mkdir(mode=0o700)
    m.PNPM_STORE_FILES=root/'store/files';m.PNPM_STORE_FILES.mkdir(parents=True)
    evidence=m.RECEIPTS/'living-code-retired-evidence';evidence.mkdir(mode=0o700)
    rev='a'*40;release=root/rev
    tree=release/'cogentia/node_modules';tree.mkdir(parents=True)
    content=b'export {};'
    (tree/'package.js').write_bytes(content)
    h=hashlib.sha512(content).hexdigest()
    stored=m.PNPM_STORE_FILES/h[:2]/h[2:];stored.parent.mkdir();stored.write_bytes(content)
    (tree/'.modules.yaml').write_text(json.dumps({'storeDir':str(m.PNPM_STORE_FILES.parent),
        'packageManager':'pnpm@12.26.0','layoutVersion':5,'virtualStoreDir':'.pnpm','nodeLinker':'isolated'}))
    (tree/'.pnpm-workspace-state-v1.json').write_text('{}')
    (tree/'.bin').mkdir();(tree/'.bin/shim').write_text('#!/bin/sh\n# cmd-shim-target=../package.js\n')
    proof=m.pnpm_store_evidence(release)
    assert proof['store_files']==1 and len(proof['residue'])==3
    (evidence/rev).mkdir(mode=0o700);p=evidence/rev/'pnpm-store.json'
    p.write_bytes(m.canonical(proof));p.chmod(0o600)
    assert m.verify_pnpm_store_evidence(release)['residue_files']==3
    stored.write_bytes(b'changed')
    reject(lambda:m.verify_pnpm_store_evidence(release),'pnpm store content differs')
    stored.write_bytes(content)
    (tree/'unique').write_text('keep')
    reject(lambda:m.verify_pnpm_store_evidence(release),'Unknown pnpm residue')
    (tree/'unique').unlink()
    (tree/'.bin/shim').write_text('#!/bin/sh\n# cmd-shim-target=../other.js\n')
    reject(lambda:m.verify_pnpm_store_evidence(release),'pnpm store proof differs')
print('PNPM_STORE_EVIDENCE_GC_TEST_PASS')
