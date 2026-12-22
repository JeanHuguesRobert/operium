"""Pure repair decision for a revision-bound derived result.
Adapters establish terminal/unknown outcomes and repeatability. This module
performs no effect and owns neither a scheduler nor an authority.
"""


def repair_decision(*, state, attempts=0, unresolved=False, acknowledged=False,
                    age_seconds=None, replacement_observed=False, max_attempts=2,
                    observation_grace=600):
    if state in ('current', 'verified', 'artifact_ready'):
        return 'observe'
    if state == 'awaiting_build':
        return 'wait'
    if unresolved:
        if acknowledged and age_seconds is not None and 0 <= age_seconds < observation_grace:
            return 'wait'
        return 'reconcile'
    if state not in ('build_required', 'build_failed', 'artifact_unavailable'):
        return 'observe'
    if replacement_observed or attempts >= max_attempts:
        return 'forward_repair'
    return 'commission'


# A local renderer may be reconstructed without replaying a publication.
# Callers hold their existing custody lock and count only returned terminal
# failures, never the loss of a process or an absent remote response.
import hashlib
import json
import os
from pathlib import Path


def local_repair_key(*inputs, adapter):
    with Path(adapter).open('rb') as f:
        implementation = hashlib.file_digest(f, 'sha256').hexdigest()
    with Path(__file__).open('rb') as f:
        kernel = hashlib.file_digest(f, 'sha256').hexdigest()
    return hashlib.sha256(json.dumps([*inputs, implementation, kernel], separators=(',', ':')).encode()).hexdigest()


def local_failure_count(path, key):
    try:
        if path.is_symlink():
            raise ValueError('invalid_build_failure_receipt')
        r = json.loads(path.read_text())
    except FileNotFoundError:
        return 0
    if not isinstance(r, dict) or type(r.get('failures')) is not int or r['failures'] < 0:
        raise ValueError('invalid_build_failure_receipt')
    return r['failures'] if r.get('key') == key else 0


def record_local_failure(path, key, *, write_json, sync_dir):
    count = local_failure_count(path, key) + 1
    tmp = path.with_suffix('.tmp')
    tmp.unlink(missing_ok=True)
    write_json(tmp, {'key': key, 'failures': count})
    os.replace(tmp, path)
    sync_dir(path.parent)
    return count


def local_failure_result(path, key, desired, *, write_json, sync_dir, reason='invalid_build_result', exit_code=None):
    count = record_local_failure(path, key, write_json=write_json, sync_dir=sync_dir)
    return {'ok': False, 'error': 'build_failed', 'detail': {'ok': False,
            'state': 'build_failed', 'desired': desired, 'build_runs': count,
            'reason': reason, 'exit_code': exit_code,
            'recovery_exhausted': repair_decision(state='build_failed', attempts=count) == 'forward_repair'}}
