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
    ref.unlink()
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
    assert [r['event'] for r in records]==['plan','remove_intent','removed','verified']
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
    reject(lambda:m.qualify(base,repos,rev,set()),'Unexpected historical release entries')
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
