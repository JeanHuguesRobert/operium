#!/usr/bin/env python3
"""Capture observed GitHub issue packet revisions, not a second packet model.

Private, content-addressed source artifacts; no checkout, GitHub mutation,
pruning or replay of effects. A manifest records the observation window.
Storage is delegated to the sibling Inseme COP ArtifactStore CLI (or the
explicit COP_ARTIFACT_STORE_CLI path), with no network storage dependency.
"""
import argparse
import concurrent.futures
import datetime as dt
import base64
import json
import os
import pathlib
import shutil
import subprocess


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def canonical(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')) + '\n').encode()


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


def artifact_batch(root, kind, operation, items):
    """Use COP's existing ArtifactStore, preserving the original byte identity.

    This is transport only; all physical I/O, deduplication and digest
    verification now belong to COP. The producer owns observation semantics.
    """
    cli = pathlib.Path(os.environ.get('COP_ARTIFACT_STORE_CLI',
        str(pathlib.Path(__file__).resolve().parents[3] / 'inseme/packages/cop-core/bin/artifact-store.js')))
    if not cli.is_file():
        raise ValueError('cop_artifact_store_unavailable')
    if kind not in ('objects', 'refs') or operation not in ('put', 'get'):
        raise ValueError('invalid_artifact_operation')
    binding = {'rootDir': str(root / kind), 'layout': 'flat', 'sidecars': False,
               'contentType': 'application/json',
               'suffix': '.json.gz' if kind == 'objects' else '.json',
               'compression': 'gzip' if kind == 'objects' else 'none'}
    result = []
    for i in range(0, len(items), 32):
        p = subprocess.run(['node', str(cli), operation, json.dumps(binding)],
                           input=json.dumps(items[i:i+32]), capture_output=True,
                           text=True, timeout=90)
        if p.returncode:
            raise ValueError('cop_artifact_store_failed')
        batch = json.loads(p.stdout)
        if not isinstance(batch, list) or len(batch) != len(items[i:i+32]):
            raise ValueError('invalid_artifact_receipt')
        result.extend(batch)
    return result


def put_many(root, kind, values):
    encoded = [base64.b64encode(canonical(v)).decode('ascii') for v in values]
    result = artifact_batch(root, kind, 'put', encoded)
    hashes = []
    for row in result:
        h = row.get('payload_hash', '')
        if (row.get('ok') is not True or not h.startswith('sha256:') or len(h) != 71
                or any(c not in '0123456789abcdef' for c in h[7:])
                or row.get('artifact_ref') != 'artifact:file:' + h):
            raise ValueError('invalid_artifact_receipt')
        hashes.append(h[7:])
    return hashes


def put(root, kind, value):
    return put_many(root, kind, [value])[0]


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
    for offset in range(0, len(pairs), 32):
        if shutil.disk_usage(root).free < 2 * 1024**3:
            raise ValueError('storage_floor')
        chunk = pairs[offset:offset+32]
        hashes = put_many(root, 'objects', [{'schema': 'cop.github-issue-observation/v1',
                    'repository': repo, 'issue': issue, 'comments': cs} for issue, cs in chunk])
        for (issue, cs), sha in zip(chunk, hashes):
            records.append({'number': issue['number'], 'id': issue['id'], 'sha256': sha,
                            'state': issue['state'], 'comments': len(cs)})
    manifest = {'schema': 'cop.github-issue-observation-manifest/v1', 'repository': repo,
                'started_at': started, 'completed_at': now(), 'issues': records,
                'coverage': 'observed issue and comment representations; excludes PRs and unobserved historical revisions'}
    sha = put(root, 'refs', manifest)
    return {'repository': repo, 'manifest': sha, 'issues': len(records),
            'open': sum(r['state'] == 'open' for r in records),
            'comments': sum(r['comments'] for r in records)}


def read_many(root, kind, hashes):
    if any(len(sha) != 64 or any(c not in '0123456789abcdef' for c in sha) for sha in hashes):
        raise ValueError('invalid_sha')
    refs = ['artifact:file:sha256:' + sha for sha in hashes]
    rows = artifact_batch(root, kind, 'get', refs)
    values = []
    for sha, ref, row in zip(hashes, refs, rows):
        if row.get('artifact_ref') != ref or row.get('payload_hash') != 'sha256:' + sha:
            raise ValueError('invalid_artifact_receipt')
        values.append(json.loads(base64.b64decode(row['body'], validate=True)))
    return values


def read_verified(root, kind, sha):
    return read_many(root, kind, [sha])[0]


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
        for item, o in zip(m['issues'], read_many(root, 'objects', [i['sha256'] for i in m['issues']])):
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
