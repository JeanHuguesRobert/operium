#!/usr/bin/env python3
"""Prepare one generic Platform candidate from published Inseme main.

No checkout mutation, credentials, tenant-specific build, activation or new
scheduler. Use the existing offline pnpm store, then project only the common
frontend files into an identifiable release. #93 owns promotion after #59's
browser/route qualification.
"""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import urllib.request
import urllib.error

REPO = Path('/srv/cogentia/repos/inseme')
STATE = Path('/srv/cogentia/releases/civic-frontend')
SHA = re.compile(r'[a-f0-9]{40}')
ASSET = re.compile(r'[A-Za-z0-9_.-]+\.(?:js|css|png|jpg|jpeg|svg|webp|woff|woff2|ttf)')
ENTRY = re.compile(rb'(?:src|href)="(/assets/[^" ]+)"')
IMAGES = ('favicon.svg', 'og-image.png')
RESERVE = 3 * 1024**3


def clean_env():
    return {**{k: os.environ[k] for k in ('PATH', 'HOME', 'LANG', 'LC_ALL') if k in os.environ},
            'CI': 'true', 'GIT_TERMINAL_PROMPT': '0'}


def run(args, cwd=REPO, timeout=60, **kwargs):
    return subprocess.run(args, cwd=cwd, env=clean_env(), check=True, timeout=timeout, **kwargs)


def remote_head(repo=REPO):
    raw = run(['git', 'ls-remote', '--exit-code', 'origin', 'refs/heads/main'], cwd=repo,
              stdout=subprocess.PIPE, text=True).stdout.split()
    if len(raw) != 2 or not SHA.fullmatch(raw[0]) or raw[1] != 'refs/heads/main':
        raise ValueError('invalid_remote_main')
    return raw[0]


def regular(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError('non_regular_frontend_file')
    return path


def project_frontend(source, dest):
    index = regular(source / 'index.html').read_bytes()
    entries = ENTRY.findall(index)
    if not any(e.startswith(b'/assets/index-') and e.endswith(b'.js') for e in entries):
        raise ValueError('missing_frontend_entry_asset')
    files = [Path('index.html')]
    assets = source / 'assets'
    if assets.is_symlink() or not assets.is_dir():
        raise ValueError('invalid_assets_directory')
    for asset in sorted(assets.iterdir()):
        if not ASSET.fullmatch(asset.name):
            raise ValueError('unexpected_frontend_asset')
        files.append(Path('assets') / regular(asset).name)
    files += [Path('images') / name for name in IMAGES]
    if any(Path(e.decode().lstrip('/')) not in files for e in entries):
        raise ValueError('missing_referenced_asset')
    inventory = {}
    for relative in files:
        src = regular(source / relative)
        target = dest / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, target)
        with target.open('rb') as stream:
            inventory[relative.as_posix()] = hashlib.file_digest(stream, 'sha256').hexdigest()
    return inventory


def prepare(repo=REPO, state=STATE):
    state.mkdir(parents=True, exist_ok=True)
    with (state / 'prepare.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return {'ok': True, 'state': 'deferred_busy'}
        revision = remote_head(repo)
        if shutil.disk_usage(state).free < RESERVE:
            return {'ok': False, 'state': 'deferred_resources', 'desired': revision}
        run(['git', 'cat-file', '-e', revision + '^{commit}'], cwd=repo)
        # Work only on a Git archive, not on the mutable checkout or its .env.
        with tempfile.TemporaryDirectory(prefix='.build-', dir=state) as work:
            stage = Path(work)
            archive = stage / 'source.tar'
            with archive.open('wb') as out:
                run(['git', 'archive', revision], cwd=repo, stdout=out)
            source = stage / 'source'; source.mkdir()
            run(['tar', '-xf', str(archive), '-C', str(source)], cwd=source)
            archive.unlink()
            log = stage / 'build.log'
            try:
                with log.open('wb') as output:
                    run(['pnpm', 'install', '--offline', '--frozen-lockfile', '--ignore-scripts'], cwd=source,
                        timeout=90, stdout=output, stderr=subprocess.STDOUT)
                    run(['pnpm', 'run', 'build'], cwd=source / 'packages/cop-core',
                        timeout=60, stdout=output, stderr=subprocess.STDOUT)
                    app = source / 'apps/platform'
                    run(['node', '../../packages/cop-host/scripts/compile-briques.js', '--app', 'platform',
                         '--profile', 'brique-profiles/pertitellu-corte.json'], cwd=app,
                        stdout=output, stderr=subprocess.STDOUT)
                    run(['env', 'INSEME_DEPLOYMENT_PROFILE=civic-platform',
                         'node', 'node_modules/vite/bin/vite.js', 'build', '--outDir', str(stage / 'dist'),
                         '--sourcemap', 'false', '--minify', 'false'], cwd=app,
                        timeout=90, stdout=output, stderr=subprocess.STDOUT)
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
                return {'ok': False, 'state': 'build_failed', 'desired': revision,
                        'error': log.read_text(errors='replace')[-1500:]}
            candidate = stage / 'candidate'; candidate.mkdir()
            inventory = project_frontend(stage / 'dist', candidate / 'web')
            tree = hashlib.sha256(json.dumps(inventory, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
            release = state / ('release-' + revision + '-' + tree)
            receipt = {'schema': 'operium.civic-frontend-candidate/v1', 'revision': revision,
                       'tree_sha256': tree, 'files': inventory}
            (candidate / 'manifest.json').write_text(json.dumps(receipt, sort_keys=True, indent=2) + '\n')
            if release.exists():
                # Never overwrite an existing content-addressed candidate.
                if (release / 'manifest.json').read_text() != (candidate / 'manifest.json').read_text():
                    raise ValueError('existing_candidate_manifest_mismatch')
                for name, digest in inventory.items():
                    with regular(release / 'web' / name).open('rb') as stream:
                        if hashlib.file_digest(stream, 'sha256').hexdigest() != digest:
                            raise ValueError('existing_candidate_content_mismatch')
            else:
                candidate.rename(release)
            latest = remote_head(repo)
            return {'ok': True, 'state': 'candidate_prepared' if revision == latest else 'source_advanced',
                    'revision': revision, 'desired': latest, 'release': str(release),
                    'tree_sha256': tree, 'files': len(inventory)}


def validate_candidate(release, state=STATE):
    release = Path(release)
    if release.parent.resolve() != state.resolve() or release.is_symlink() or not release.is_dir():
        raise ValueError('invalid_release_directory')
    manifest = json.loads(regular(release / 'manifest.json').read_text())
    inventory = manifest['files']
    tree = hashlib.sha256(json.dumps(inventory, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    revision = manifest['revision']
    if not SHA.fullmatch(revision) or manifest['tree_sha256'] != tree or release.name != 'release-' + revision + '-' + tree:
        raise ValueError('invalid_candidate_identity')
    web = release / 'web'
    if web.is_symlink() or not web.is_dir():
        raise ValueError('invalid_web_directory')
    actual = set()
    for p in web.rglob('*'):
        if p.is_symlink():
            raise ValueError('unexpected_symlink')
        if p.is_file(): actual.add(p.relative_to(web).as_posix())
    if actual != set(inventory) or 'index.html' not in actual:
        raise ValueError('candidate_inventory_mismatch')
    for name in actual:
        with regular(web / name).open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() != inventory[name]:
                raise ValueError('candidate_digest_mismatch')
    return manifest


def promote(release, state=STATE, repo=REPO):
    # Only the unprivileged shared frontend pointer changes. Caddy and the
    # application backend remain independently managed by their existing owners.
    with (state / 'prepare.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        manifest = validate_candidate(release, state)
        if manifest['revision'] != remote_head(repo):
            return {'ok': False, 'state': 'source_advanced', 'revision': manifest['revision']}
        current = state / 'current'
        if current.exists() and not current.is_symlink():
            raise ValueError('unexpected_current_directory')
        target = Path(release).name + '/web'
        previous = os.readlink(current) if current.is_symlink() else None
        if previous == target:
            return {'ok': True, 'state': 'current', 'revision': manifest['revision'], 'tree_sha256': manifest['tree_sha256']}
        with tempfile.TemporaryDirectory(prefix='.promote-', dir=state) as d:
            staged = Path(d) / 'current'
            staged.symlink_to(target)
            os.replace(staged, current)
        return {'ok': True, 'state': 'promoted', 'revision': manifest['revision'], 'tree_sha256': manifest['tree_sha256'], 'previous': previous, 'current': target}


# These exact independent backend/strategy files are not frontend build inputs. Do not ignore
# Markdown generally: public participation terms are compiled with ?raw.
NON_INPUTS = {
    'apps/platform/docs/LEPP_DATA_MIGRATION_STRATEGY.md',
    'apps/platform/fracta/civic-platform-server.mjs',
    'apps/platform/scripts/civic-instance-api.test.mjs',
}


def frontend_current(repo, active, desired):
    if active == desired:
        return True
    if not SHA.fullmatch(active) or not SHA.fullmatch(desired):
        return False
    try:
        run(['git', 'merge-base', '--is-ancestor', active, desired], cwd=repo)
        changed = run(['git', 'diff', '--name-only', '-z', active, desired], cwd=repo,
                      stdout=subprocess.PIPE).stdout.decode().split('\0')
        return set(filter(None, changed)) <= NON_INPUTS
    except subprocess.SubprocessError:
        return False


def observe_public(manifest):
    entry = next((name for name in manifest['files'] if name.startswith('assets/index-') and name.endswith('.js')), None)
    if not entry:
        raise ValueError('missing_frontend_entry_asset')
    origins = [('pertitellu.baronsmariani.org', '00000000-0000-0000-0000-000000000010'),
               ('lepp.baronsmariani.org', '56cc64dd-56a9-452d-8bac-d0fdd8b179e7')]
    result = []
    for host, uid in origins:
        try:
            def read(url):
                with urllib.request.urlopen('https://' + host + url, timeout=8) as response:
                    return response.read()
            index_ok = hashlib.sha256(read('/profile')).hexdigest() == manifest['files']['index.html']
            asset_ok = index_ok and hashlib.sha256(read('/' + entry)).hexdigest() == manifest['files'][entry]
            identity_ok = json.loads(read('/api/instance'))['instanceId'] == uid
            result.append({'host': host, 'index': index_ok, 'asset': asset_ok, 'identity': identity_ok})
        except (OSError, ValueError, KeyError) as error:
            result.append({'host': host, 'error': type(error).__name__})
    return result


def converge(repo=REPO, state=STATE):
    desired = remote_head(repo)
    current = state / 'current'
    manifest = None
    if current.is_symlink():
        active = current.resolve().parent
        manifest = validate_candidate(active, state)
    if manifest is None or not frontend_current(repo, manifest['revision'], desired):
        # Reuse a candidate of the current published main, not a historical line.
        candidates = sorted(state.glob('release-' + desired + '-*'))
        if len(candidates) == 1:
            release = candidates[0]
            validate_candidate(release, state)
        else:
            prepared = prepare(repo, state)
            if prepared['state'] != 'candidate_prepared':
                return {**prepared, 'ok': False}
            release = Path(prepared['release'])
        promoted = promote(release, state, repo)
        if not promoted['ok']:
            return promoted
        manifest = validate_candidate(release, state)
    public = observe_public(manifest)
    observed = all(row.get('index') and row.get('asset') and row.get('identity') for row in public)
    desired = remote_head(repo)
    fresh = frontend_current(repo, manifest['revision'], desired)
    ok = observed and fresh
    return {'ok': ok, 'state': 'current' if ok else 'source_advanced' if not fresh else 'public_frontend_not_observed',
            'desired': desired, 'materialized': manifest['revision'], 'tree_sha256': manifest['tree_sha256'],
            'public': public}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--promote", type=Path)
    mode.add_argument("--converge", action="store_true")
    args = parser.parse_args()
    try:
        result = converge() if args.converge else promote(args.promote) if args.promote else prepare()
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        result = {'ok': False, 'state': 'preparation_failed', 'error': str(error)[:500]}
    print(json.dumps(result, sort_keys=True))
    raise SystemExit(0 if result['ok'] else 1)
