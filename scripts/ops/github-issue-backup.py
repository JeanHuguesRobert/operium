#!/usr/bin/env python3
"""Capture observed GitHub issue packet revisions, not a second packet model.

Private, content-addressed source artifacts; no checkout, GitHub mutation,
pruning or replay of effects. A manifest records the observation window.
"""
import argparse
import concurrent.futures
import datetime as dt
import gzip
import hashlib
import json
import os
import pathlib
import shutil
import subprocess
import tempfile


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def canonical(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')) + '\n').encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def decode_pages(text):
    # gh versions without --slurp concatenate JSON arrays.
    dec = json.JSONDecoder()
    result = []
    while text.strip():
        page, end = dec.raw_decode(text.lstrip())
        if not isinstance(page, list):
            raise ValueError('invalid_page')
        result.extend(page)
        text = text.lstrip()[end:]
    return result


def get_pages(endpoint):
    p = subprocess.run(['gh', 'api', '--paginate', endpoint], stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE, text=True, timeout=90,
                       env={**os.environ, 'GH_PROMPT_DISABLED': '1'})
    if p.returncode:
        raise ValueError('github_read_failed')
    if not p.stdout.strip():
        raise ValueError('github_empty_response')
    return decode_pages(p.stdout)


def validate_and_group(issues, comments):
    by_url = {i['url']: i for i in issues}
    if len(by_url) != len(issues) or len({i['id'] for i in issues}) != len(issues):
        raise ValueError('duplicate_issue')
    grouped = {url: [] for url in by_url}
    seen = set()
    for c in comments:
        if c['id'] in seen:
            raise ValueError('duplicate_comment')
        seen.add(c['id'])
        if c['issue_url'] not in grouped:
            raise ValueError('unmatched_comment')
        grouped[c['issue_url']].append(c)
    result = []
    for url, issue in by_url.items():
        if 'pull_request' in issue:
            continue
        cs = sorted(grouped[url], key=lambda c: c['id'])
        if issue['comments'] != len(cs):
            raise ValueError('comment_count_mismatch')
        result.append((issue, cs))
    return sorted(result, key=lambda x: x[0]['number'])


def put(root, kind, value):
    raw = canonical(value)
    sha = digest(raw)
    suffix = '.json.gz' if kind == 'objects' else '.json'
    data = gzip.compress(raw, mtime=0) if kind == 'objects' else raw
    target = root / kind / (sha + suffix)
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Atomic create without replacing an earlier observation.
    if not target.exists():
        fd, tmp = tempfile.mkstemp(dir=target.parent)
        try:
            with os.fdopen(fd, 'wb') as out:
                out.write(data)
                out.flush()
                os.fsync(out.fileno())
            try:
                os.link(tmp, target)
            except FileExistsError:
                pass
        finally:
            os.unlink(tmp)
    stored = target.read_bytes()
    if digest(gzip.decompress(stored) if kind == 'objects' else stored) != sha:
        raise ValueError('stored_hash_mismatch')
    return sha


def capture(root, repo, read=get_pages):
    started = now()
    pairs = None
    for _ in range(2):
        try:
            issues = read(f'repos/{repo}/issues?state=all&sort=created&direction=asc&per_page=100')
            comments = read(f'repos/{repo}/issues/comments?sort=created&direction=asc&per_page=100')
            pairs = validate_and_group(issues, comments)
            break
        except (ValueError, KeyError) as e:
            reason = str(e)
    if pairs is None:
        raise ValueError(reason)
    records = []
    for issue, cs in pairs:
        if shutil.disk_usage(root).free < 2 * 1024**3:
            raise ValueError('storage_floor')
        sha = put(root, 'objects', {'schema': 'cop.github-issue-observation/v1',
                                    'repository': repo, 'issue': issue, 'comments': cs})
        records.append({'number': issue['number'], 'id': issue['id'], 'sha256': sha,
                        'state': issue['state'], 'comments': len(cs)})
    manifest = {'schema': 'cop.github-issue-observation-manifest/v1', 'repository': repo,
                'started_at': started, 'completed_at': now(), 'issues': records,
                'coverage': 'observed issue and comment representations; excludes PRs and unobserved historical revisions'}
    sha = put(root, 'refs', manifest)
    return {'repository': repo, 'manifest': sha, 'issues': len(records),
            'open': sum(r['state'] == 'open' for r in records),
            'comments': sum(r['comments'] for r in records)}


def read_verified(root, kind, sha):
    if len(sha) != 64 or any(c not in '0123456789abcdef' for c in sha):
        raise ValueError('invalid_sha')
    raw = (root / kind / (sha + ('.json.gz' if kind == 'objects' else '.json'))).read_bytes()
    if kind == 'objects':
        raw = gzip.decompress(raw)
    if digest(raw) != sha:
        raise ValueError('hash_mismatch')
    return json.loads(raw)


def verify(root, sweep_sha):
    sweep = read_verified(root, 'refs', sweep_sha)
    if sweep['schema'] != 'cop.github-issue-backup-sweep/v1':
        raise ValueError('invalid_sweep')
    totals = {'repositories': 0, 'issues': 0, 'open': 0, 'comments': 0}
    for repo in sweep['repositories']:
        m = read_verified(root, 'refs', repo['manifest'])
        if m['repository'] != repo['repository']:
            raise ValueError('repository_mismatch')
        totals['repositories'] += 1
        for item in m['issues']:
            o = read_verified(root, 'objects', item['sha256'])
            if o['repository'] != m['repository'] or o['issue']['id'] != item['id'] or o['issue']['number'] != item['number'] or len(o['comments']) != item['comments']:
                raise ValueError('identity_mismatch')
            validate_and_group([o['issue']], o['comments'])
            totals['issues'] += 1
            totals['open'] += o['issue']['state'] == 'open'
            totals['comments'] += len(o['comments'])
    return {**totals, 'failed': len(sweep['errors']), 'manifest': sweep_sha}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--root', required=True, type=pathlib.Path)
    p.add_argument('--registry', type=pathlib.Path)
    p.add_argument('--repo', action='append')
    p.add_argument('--verify')
    a = p.parse_args()
    os.umask(0o077)
    root = a.root.resolve()
    if a.verify:
        print(json.dumps(verify(root, a.verify)))
        return
    if not a.registry and not a.repo:
        p.error('explicit repository scope required')
    repos = a.repo or [x.get('github') or x.get('owner', 'JeanHuguesRobert') + '/' + x['name']
                       for x in json.loads(a.registry.read_text())['repos']]
    if len(set(repos)) != len(repos):
        raise ValueError('duplicate_repository')
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    if root.stat().st_mode & 0o077:
        raise ValueError('backup_root_not_private')
    started = now()
    results, errors = [], []
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        futures = {pool.submit(capture, root, repo): repo for repo in repos}
        for f in concurrent.futures.as_completed(futures):
            try:
                results.append(f.result())
            except Exception as e:
                errors.append({'repository': futures[f], 'error': type(e).__name__ + ':' + str(e)[:100]})
    sweep = {'schema': 'cop.github-issue-backup-sweep/v1', 'started_at': started,
             'completed_at': now(), 'repositories': sorted(results, key=lambda r:r['repository']),
             'errors': sorted(errors, key=lambda r:r['repository'])}
    sha = put(root, 'refs', sweep)
    print(json.dumps({**verify(root, sha), 'errors': sweep['errors']}))
    if errors:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
