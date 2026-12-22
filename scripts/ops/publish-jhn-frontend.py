#!/usr/bin/env python3
"""Converge the existing JHN static frontend to a verified mainline build.

The local FractaFunction process reads dist-jhn on each request. GitHub is
only the build transport; no deployment at Netlify, sudo or service restart.
One owner-local lock and a recoverable publication receipt fence the exchange.
"""
import ctypes
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import sys
import subprocess
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from convergence_recovery import repair_decision

REPO = Path('/srv/cogentia/repos/inseme')
COGENTIA = REPO.parent / 'cogentia'
LIVE = REPO / 'apps/platform/dist-jhn'
STATE = Path('/srv/cogentia/releases/jhn-frontend')
GH = 'repos/JeanHuguesRobert/inseme'
WORKFLOW = 'cc-pdf-emergency-deploy.yml'
ORIGINS = ('http://127.0.0.1:8795', 'https://jhn.baronsmariani.org')
SCHEMA = 'operium.jhn-frontend-publication/v1'
SHA = re.compile(r'[a-f0-9]{40}')
DIGEST = re.compile(r'[a-f0-9]{64}')
ASSET = re.compile(rb'/assets/index-[A-Za-z0-9_-]+\.js')
# Explicit independent entrypoints, not a generic suffix/docs exclusion.
INDEPENDENT = {'apps/platform/scripts/enroll-jhn-github-webhooks.mjs',
               'apps/platform/scripts/test-enroll-jhn-github-webhooks.test.mjs',
               'docs/github-webhook-ingress.md'}
RESERVE = 512 * 1024**2


def run(args, **kw):
    return subprocess.check_output(args, stderr=subprocess.PIPE, timeout=30, **kw)


def git(*args, repo=REPO):
    return run(['git', '-C', str(repo), *args]).decode().strip()


def remote_head(repo=REPO):
    rev, ref = git('ls-remote', '--exit-code', 'origin', 'refs/heads/main', repo=repo).split()
    if not SHA.fullmatch(rev) or ref != 'refs/heads/main':
        raise ValueError('invalid_remote_main')
    return rev


def sha(file):
    with file.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def read_json(file):
    if not file.exists():
        return None
    if file.is_symlink() or not file.is_file() or file.stat().st_size > 65536:
        raise ValueError('invalid_receipt_file')
    return json.loads(file.read_text())


def sync_dir(directory):
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_json(file, value):
    fd, temp = tempfile.mkstemp(dir=file.parent, prefix='.receipt-')
    try:
        with os.fdopen(fd, 'w') as f:
            json.dump(value, f, indent=2)
            f.write('\n'); f.flush(); os.fsync(f.fileno())
        os.replace(temp, file)
        sync_dir(file.parent)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def owned_directory(p):
    s = p.lstat()
    if not stat.S_ISDIR(s.st_mode) or s.st_uid != os.getuid():
        raise ValueError('unexpected_publication_directory')


def identity(p):
    owned_directory(p)
    st = p.stat()
    return [st.st_dev, st.st_ino]


def get(url, status=200):
    request = urllib.request.Request(url, headers={'Cache-Control': 'no-cache'})
    try:
        r = urllib.request.urlopen(request, timeout=8)
    except urllib.error.HTTPError as error:
        r = error
    with r:
        if r.status != status:
            raise ValueError('unexpected_public_http_status')
        return r.read()


def fingerprint(root):
    owned_directory(root)
    index = root / 'index.html'
    data = index.read_bytes()
    match = ASSET.search(data)
    if not match:
        raise ValueError('missing_frontend_entry_asset')
    asset = match.group().decode()
    p = root / asset.lstrip('/')
    if p.is_symlink() or not p.is_file():
        raise ValueError('missing_frontend_entry_asset')
    return {'index_sha256': hashlib.sha256(data).hexdigest(),
            'asset': asset, 'asset_sha256': sha(p)}


def verified_public(root, receipt, fetch=get):
    f = fingerprint(root)
    if any(f[k] != receipt.get(k) for k in ('index_sha256', 'asset')) or receipt.get('asset_sha256', f['asset_sha256']) != f['asset_sha256']:
        raise ValueError('publication_receipt_differs_from_live')
    for origin in ORIGINS:
        for route, key in [('/cop/consent/native-observation?from=v13', 'index_sha256'), (f['asset'], 'asset_sha256')]:
            if hashlib.sha256(fetch(origin+route)).hexdigest() != f[key]:
                raise ValueError('public_frontend_content_mismatch')
        fetch(origin+'/api/corsica/context', 400)
        fetch(origin+'/api/nasa/control', 401)
        fetch(origin+'/api/cop/principal-consent/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 401)
    return f


def equivalent(source, desired):
    if not SHA.fullmatch(source or '') or not SHA.fullmatch(desired or ''):
        return False
    if source == desired:
        return True
    if subprocess.run(['git', '-C', str(REPO), 'merge-base', '--is-ancestor', source, desired], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10).returncode:
        return False
    paths = set(git('diff', '--name-only', '--no-renames', '-z', source, desired).split('\0')) - {''}
    return paths <= INDEPENDENT


def backend_ready(desired):
    if git('branch', '--show-current') != 'main' or git('rev-parse', 'HEAD') != desired:
        return False
    h = json.loads(get('http://127.0.0.1:8796/health'))
    startup = h.get('source_at_startup', {})
    return h.get('ok') is True and h.get('service') == 'cogentia-jhn-consent' and all(
        isinstance(startup.get(name), dict) and startup[name].get('branch') == 'main' and startup[name].get('execution_dirty') is False
        and startup[name].get('revision') == rev
        for name, rev in [('inseme', desired), ('cogentia', git('rev-parse', 'HEAD', repo=COGENTIA))])


def api(path, **filters):
    args = ['gh', 'api', GH+path]
    if filters:
        args += ['--method', 'GET']
        for k, v in filters.items():
            args += ['-f', f'{k}={v}']
    return json.loads(run(args))


def exact_build_runs(runs, desired):
    return [r for r in runs if r.get('head_sha') == desired and r.get('head_branch') == 'main' and r.get('event') == 'workflow_dispatch']


def build_choice(runs, artifacts, desired):
    exact = exact_build_runs(runs, desired)
    for r in exact:
        if r.get('status') == 'completed' and r.get('conclusion') == 'success':
            for a in artifacts(r['id']):
                if a.get('name') == 'jhn-dist' and a.get('expired') is False and re.fullmatch(r'sha256:[a-f0-9]{64}', a.get('digest') or '') and type(a.get('id')) is int and type(a.get('size_in_bytes')) is int and a['size_in_bytes'] > 0:
                    return 'artifact_ready', (r['id'], a)
    if any(r.get('status') != 'completed' for r in exact):
        return 'awaiting_build', None
    if exact:
        return ('artifact_unavailable' if any(r.get('conclusion') == 'success' for r in exact) else 'build_failed'), None
    return 'build_required', None


def recover_build(state, runs, desired, source, now=time.time):
    """One replacement build for an exact revision, not a workflow replay.

    An acknowledged dispatch is not a run receipt. Reconcile against new
    visible run identities; an ambiguous dispatch must never cause another
    blind dispatch. A repeated terminal failure belongs to forward repair.
    """
    exact = exact_build_runs(runs, desired)
    ids = sorted({r['id'] for r in exact if type(r.get('id')) is int})
    if len(ids) != len(exact):
        return result('build_dispatch_unconfirmed', desired, source, ok=False)
    path = STATE/'build-request.json'
    intent = read_json(path)
    unresolved = acknowledged = replacement_observed = False
    age = None
    if intent and intent.get('source_sha') == desired:
        baseline = intent.get('observed_run_ids')
        observed = bool(ids) if baseline is None else bool(set(ids)-set(baseline))
        unresolved = not observed
        acknowledged = intent.get('submitted') is True
        replacement_observed = observed and intent.get('replacement') is True
        age = now()-intent['requested_at'] if isinstance(intent.get('requested_at'), (int, float)) else None
    decision = repair_decision(state=state, attempts=len(ids), unresolved=unresolved,
                               acknowledged=acknowledged, age_seconds=age,
                               replacement_observed=replacement_observed)
    if decision == 'wait':
        return result('awaiting_build', desired, source)
    if decision == 'reconcile':
        return result('build_dispatch_unconfirmed', desired, source, ok=False)
    if decision == 'forward_repair':
        return result(state, desired, source, ok=False, build_runs=len(ids), recovery_exhausted=True)
    if decision != 'commission':
        return result(state, desired, source, ok=state == 'awaiting_build')
    if remote_head() != desired:
        return result('source_advanced', desired, source)
    request = {'source_sha': desired, 'submitted': False, 'requested_at': now(),
               'observed_run_ids': ids, 'replacement': bool(ids), 'reason': state}
    write_json(path, request)
    try:
        # Always commission a fresh artifact-only build, never rerun a
        # historical workflow with potentially obsolete deployment inputs.
        run(['gh', 'workflow', 'run', WORKFLOW, '--repo', 'JeanHuguesRobert/inseme', '--ref', 'main', '-f', 'artifact_only=true'])
    except (subprocess.SubprocessError, OSError):
        return result('build_dispatch_unconfirmed', desired, source, ok=False)
    write_json(path, {**request, 'submitted': True})
    return result('awaiting_build', desired, source, replacement_build=bool(ids), reason=state)


def extract_artifact(archive, stage):
    with zipfile.ZipFile(archive) as z:
        if z.namelist() != ['jhn-dist.tar.gz']:
            raise ValueError('unexpected_build_archive_members')
        info = z.getinfo('jhn-dist.tar.gz')
        if info.file_size + RESERVE > shutil.disk_usage(stage).free:
            raise ValueError('insufficient_build_storage')
        z.extract(info, stage)
    inner = stage/'jhn-dist.tar.gz'
    archive.unlink()
    with tarfile.open(inner, 'r:gz') as t:
        members = t.getmembers()
        names = set()
        for m in members:
            p = PurePosixPath(m.name)
            if not (m.isdir() or m.isfile()) or not p.parts or p.parts[0] != 'dist-jhn' or '..' in p.parts or p.is_absolute() or p in names:
                raise ValueError('unexpected_build_tree_member')
            names.add(p)
        if sum(m.size for m in members) + RESERVE > shutil.disk_usage(stage).free:
            raise ValueError('insufficient_build_storage')
        t.extractall(stage, filter='data')
    inner.unlink()
    return stage/'dist-jhn'


def swap(a, b):
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renameat2(-100, os.fsencode(a), -100, os.fsencode(b), 2):
        e = ctypes.get_errno(); raise OSError(e, os.strerror(e))
    sync_dir(a.parent); sync_dir(b.parent)


def prepare(stage, desired, run_id, artifact):
    old = fingerprint(LIVE)
    if artifact['size_in_bytes'] + RESERVE > shutil.disk_usage(stage).free:
        raise ValueError('insufficient_build_storage')
    archive = stage/'artifact.zip'
    with archive.open('wb') as out:
        subprocess.run(['gh', 'api', GH+'/actions/artifacts/'+str(artifact['id'])+'/zip'], stdout=out, stderr=subprocess.PIPE, check=True, timeout=90)
    digest = artifact['digest'].split(':')[1]
    if sha(archive) != digest:
        raise ValueError('build_archive_digest_mismatch')
    candidate = extract_artifact(archive, stage)
    new = fingerprint(candidate)
    # The published anonymous Supabase configuration is not a service secret.
    # Preserve the existing project's origin; never read/export Vault values.
    pattern = rb'https://[a-z0-9]+\.supabase\.co'
    old_urls = set(re.findall(pattern, (LIVE/old['asset'].lstrip('/')).read_bytes()))
    new_urls = set(re.findall(pattern, (candidate/new['asset'].lstrip('/')).read_bytes()))
    if not old_urls or not old_urls <= new_urls:
        raise ValueError('frontend_supabase_origin_changed')
    return {'schema': SCHEMA, 'source_sha': desired, 'run_id': run_id, 'artifact_id': artifact['id'], 'artifact_sha256': digest, **new,
            'previous_index_sha256': old['index_sha256'], 'previous_identity': identity(LIVE),
            'candidate_identity': identity(candidate), 'live': str(LIVE)}


def finish_pending(pending, stage, desired):
    # Either the exchange has happened or it has not. Never blindly repeat it.
    current = identity(LIVE)
    candidate = stage/'dist-jhn'
    if pending['schema'] != SCHEMA or pending['live'] != str(LIVE):
        raise ValueError('publication_pending_invalid')
    if current == pending['previous_identity']:
        if pending['source_sha'] != desired:
            # Nothing was published: retire this superseded generated candidate.
            (STATE/'pending.json').unlink(); sync_dir(STATE)
            if stage.exists():
                owned_directory(stage); shutil.rmtree(stage)
            return None
        if not backend_ready(desired) or remote_head() != desired:
            return None
        f = fingerprint(candidate)
        if identity(candidate) != pending['candidate_identity'] or any(f[k] != pending[k] for k in f):
            raise ValueError('publication_candidate_changed')
        swap(LIVE, candidate)
    elif current != pending['candidate_identity']:
        raise ValueError('publication_interrupted_unknown_state')
    # Forward repair: an unsuccessful HTTPS observation leaves the pending
    # receipt and old tree for reconciliation, not an automatic rollback.
    f = verified_public(LIVE, pending)
    receipt = {**pending, **f, 'verified_at': dt.datetime.now(dt.timezone.utc).isoformat(), 'public_verified': True}
    write_json(STATE/'active.json', receipt)
    if stage.exists():
        owned_directory(stage)
        if candidate.exists() and identity(candidate) != pending['previous_identity']:
            raise ValueError('publication_previous_tree_changed')
        shutil.rmtree(stage)
    (STATE/'pending.json').unlink(); sync_dir(STATE)
    return receipt


def result(state, desired=None, active=None, *, ok=True, **extra):
    return {'ok': ok, 'exitCode': 0 if ok else 1, 'error': None if ok else state,
            'detail': {'ok': ok, 'state': state, 'desired': desired, 'active': active,
                       'installed_revision': active, 'observed_at': dt.datetime.now(dt.timezone.utc).isoformat(), **extra}}


def converge():
    STATE.mkdir(mode=0o755, exist_ok=True)
    owned_directory(STATE); owned_directory(LIVE)
    with os.fdopen(os.open(STATE/'.publish.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), 'a') as lock:
        try: fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError: return result('deferred_busy')
        desired = remote_head()
        stage = STATE/'.candidate'
        pending = read_json(STATE/'pending.json')
        if pending:
            receipt = finish_pending(pending, stage, desired)
            if receipt:
                return result('verified' if receipt['source_sha'] == desired else 'source_advanced', desired, receipt['source_sha'], public_verified=True)
            if (STATE/'pending.json').exists():
                return result('backend_not_current', desired)
        active = read_json(STATE/'active.json')
        if not active or active.get('schema') != SCHEMA or active.get('live') != str(LIVE) or not SHA.fullmatch(active.get('source_sha') or ''):
            return result('bootstrap_required', desired, ok=False)
        source = active['source_sha']
        if equivalent(source, desired):
            verified_public(LIVE, active)
            if not backend_ready(desired):
                return result('backend_not_current', desired, source, public_verified=True)
            return result('current', desired, source, public_verified=True, source_compatible=source != desired)
        if stage.exists():
            owned_directory(stage); shutil.rmtree(stage)
        runs = api('/actions/workflows/'+WORKFLOW+'/runs', head_sha=desired, per_page=20)['workflow_runs']
        state, selected = build_choice(runs, lambda rid: api('/actions/runs/'+str(rid)+'/artifacts')['artifacts'], desired)
        if state in ('build_required', 'build_failed', 'artifact_unavailable'):
            return recover_build(state, runs, desired, source)
        if state != 'artifact_ready':
            return result(state, desired, source, ok=state == 'awaiting_build')
        ci = api('/actions/runs', head_sha=desired, per_page=30)['workflow_runs']
        qualified = [r for r in ci if r.get('name') == 'CI' and r.get('head_sha') == desired]
        if not any(r.get('conclusion') == 'success' for r in qualified):
            failed = bool(qualified) and all(r.get('status') == 'completed' for r in qualified)
            return result('build_failed' if failed else 'awaiting_build', desired, source, ok=not failed)
        if not backend_ready(desired):
            return result('backend_not_current', desired, source)
        stage.mkdir(mode=0o755)
        try:
            pending = prepare(stage, desired, *selected)
            if remote_head() != desired or not backend_ready(desired):
                return result('source_advanced', desired, source)
            write_json(STATE/'pending.json', pending)
            receipt = finish_pending(pending, stage, desired)
            if not receipt:
                return result('source_advanced', desired, source)
            return result('verified', desired, receipt['source_sha'], public_verified=True)
        finally:
            if stage.exists() and not (STATE/'pending.json').exists():
                owned_directory(stage); shutil.rmtree(stage)


def main():
    try:
        r = converge()
    except Exception as e:
        # Never forward subprocess stdout/stderr, URLs or environment secrets.
        r = result('publication_unverified', ok=False, reason=str(e) if isinstance(e, ValueError) and re.fullmatch(r'[a-z_]+', str(e)) else type(e).__name__)
    print(json.dumps(r), flush=True)
    raise SystemExit(r['exitCode'])


if __name__ == '__main__':
    main()
