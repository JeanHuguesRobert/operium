#!/usr/bin/env python3
"""Reconcile committed public previews; Git is the publication receipt.

Reuse the local build custody lock and ONA calendar. A short-lived worktree
isolates the renderer from unrelated editorial WIP. A temporary branch is
needed only for a changed projection because the normal Git hooks require
a branch; no remote feature branch or alternative runtime is used.
"""
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

spec = importlib.util.spec_from_file_location("compute", Path(__file__).with_name("reconcile-living-books-build.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
from convergence_recovery import repair_decision, local_repair_key, local_failure_count, local_failure_result

BRANCH = "spf/preview-reconcile"
PREFIX = "previews/en-preparation/"
SITE = "projects/capable/site/"
SCHEMA = "living-books.preview-build/v1"


def raw_git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args], env=m.ENV, timeout=30)


def allowed(path):
    return bool(re.fullmatch(r"previews/en-preparation/(?:[a-z0-9][a-z0-9-]*\.html|manifest\.json|capable\.(?:pdf|epub)|capable-formats\.json)", path)
                or re.fullmatch(r"projects/capable/site/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+\.html", path))


def output_set(repo, revision, receipt):
    indexes = json.loads(raw_git(repo, "show", revision + ":" + SITE + "editorial-indexes.json"))["indexes"]
    declared = {SITE + x["page"] for x in indexes}
    files = receipt.get("files", {})
    if not isinstance(files, dict) or not files:
        raise ValueError("invalid_preview_inventory")
    if any(not allowed(p) or p.startswith(SITE) and p not in declared for p in files):
        raise ValueError("outside_projection_scope")
    if not declared <= files.keys() or not {PREFIX + p for p in ("manifest.json", "index.html", "capable.html", "capable.pdf", "capable.epub", "capable-formats.json")} <= files.keys():
        raise ValueError("incomplete_preview_inventory")
    if (receipt.get("schema") != SCHEMA or receipt.get("outcome") != "BUILD_VERIFIED"
            or receipt.get("publication") != "not_attempted" or receipt.get("source_revision") != revision
            or any(not isinstance(v, dict) or not m.DIGEST.fullmatch(v.get("sha256") or "")
                   or type(v.get("bytes")) is not int or v["bytes"] <= 0 for v in files.values())):
        raise ValueError("invalid_preview_receipt")
    return set(files)


def verify_committed(repo, commit, receipt):
    output_set(repo, receipt["source_revision"], receipt)
    for name, metadata in receipt["files"].items():
        data = raw_git(repo, "show", commit + ":" + name)
        if {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)} != metadata:
            raise ValueError("committed_preview_differs")


def changes(repo, *args):
    return {p.decode() for p in raw_git(repo, "diff", "--no-renames", "--name-only", "-z", *args).split(b"\0") if p}


def verify_candidate(repo, revision, receipt):
    paths = output_set(repo, revision, receipt)
    changed = changes(repo, "HEAD")
    untracked = {p.decode() for p in raw_git(repo, "ls-files", "--others", "--exclude-standard", "-z").split(b"\0") if p}
    if not changed | untracked <= paths:
        raise ValueError("unexpected_worktree_changes")
    for p, meta in receipt["files"].items():
        if m.file_digest(repo / p) != meta["sha256"] or (repo / p).stat().st_size != meta["bytes"]:
            raise ValueError("preview_bytes_changed")
    return sorted(changed | untracked)


def local_branch(repo):
    r = subprocess.run(["git", "-C", str(repo), "rev-parse", "--verify", "refs/heads/" + BRANCH],
                       env=m.ENV, capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else None


def cleanup(repo, stage, receipt=None):
    """Only collect our disposable stage and its demonstrably derived branch."""
    branch = local_branch(repo)
    if branch:
        if not receipt:
            raise ValueError("unowned_preview_branch")
        source = receipt["source_revision"]
        if branch != source:
            if m.git(repo, "rev-parse", branch + "^") != source or not changes(repo, source, branch) <= output_set(repo, source, receipt):
                raise ValueError("unexpected_preview_branch_history")
            verify_committed(repo, branch, receipt)
    if stage.exists():
        m.directory(stage)
        dest = stage / "corpus"
        if "worktree " + str(dest) in m.git(repo, "worktree", "list", "--porcelain").splitlines():
            m.git(repo, "worktree", "remove", "--force", str(dest))
        if branch:
            # At this point only the reproducible projection commit can be lost.
            m.git(repo, "branch", "-D", BRANCH)
        shutil.rmtree(stage)


def clear_failure(root):
    p = root / 'preview-failure.json'
    if p.exists():
        p.unlink()
        m.sync_dir(root)


def record(root, revision, receipt, state):
    clear_failure(root)
    r = {**receipt, "active": revision, "desired": revision, "provider": "fracta2-local",
         "publication": "committed_projection_verified"}
    tmp = root / "preview-latest.tmp"
    if tmp.exists():
        tmp.unlink()
    m.write_json(tmp, r)
    tmp.replace(root / "preview-latest.json")
    m.sync_dir(root)
    return m.observation(state, active=revision, desired=revision, files=len(receipt["files"]),
                         provider="fracta2-local", publication=r["publication"])


def reconcile(root=m.ROOT, repo=m.REPOS / "barons-Mariani", factory=m.REPOS / "cogentia"):
    m.directory(root)
    fd = os.open(root / "build.lock", os.O_RDWR | os.O_NOFOLLOW)
    with os.fdopen(fd, "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return m.observation("deferred_busy")
        revision = m.remote_main(repo)
        if m.git(repo, "rev-parse", "origin/main") != revision:
            m.git(repo, "fetch", "--no-tags", "origin", "main")
        if m.git(repo, "rev-parse", "origin/main") != revision:
            return m.observation("deferred_source_advanced", desired=revision)
        stage = root / "preview-stage"
        # A previous interruption may have published the commit. Observe Git
        # first; never infer or replay a push from a missing response.
        if stage.exists():
            proof = stage / "proof.json"
            old = json.loads(proof.read_text()) if proof.is_file() else None
            branch = local_branch(repo)
            if old and branch == revision and branch != old["source_revision"]:
                verify_committed(repo, revision, old)
                result = record(root, revision, old, "verified")
                cleanup(repo, stage, old)
                return result
            cleanup(repo, stage, old)
        elif local_branch(repo):
            raise ValueError("unowned_preview_branch")
        latest = root / "preview-latest.json"
        if latest.is_file():
            try:
                old = json.loads(latest.read_text())
                if old.get("active") == revision:
                    # The stored publication field describes custody, not the build.
                    old = {**old, "publication": "not_attempted"}
                    verify_committed(repo, revision, old)
                    clear_failure(root)
                    return m.observation("current", active=revision, desired=revision,
                        files=len(old["files"]), provider="fracta2-local", publication="committed_projection_verified")
            except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
                # A derived receipt is replaceable; committed Git remains authoritative.
                pass
        if not m.resource_gate(root):
            return m.observation("deferred_resources", desired=revision)
        # Only the pre-publication renderer is eligible for bounded retry.
        # Git mutation and recovery still use the existing exact receipt and
        # remote observation, never this counter as a replay authorization.
        failure = root / 'preview-failure.json'
        key = local_repair_key(revision, m.git(factory, 'rev-parse', 'HEAD'), adapter=__file__)
        failures = local_failure_count(failure, key)
        if repair_decision(state='build_failed' if failures else 'build_required', attempts=failures) == 'forward_repair':
            return {'ok': False, 'error': 'build_failed', 'detail': {'ok': False,
                'state': 'build_failed', 'desired': revision, 'build_runs': failures, 'recovery_exhausted': True}}
        stage.mkdir(mode=0o700)
        work = stage / "corpus"
        receipt = None
        try:
            m.git(repo, "worktree", "add", "--quiet", "--detach", str(work), revision)
            env = {**m.ENV, "LIVING_BOOK_FACTORY_REPO": str(factory)}
            try:
                receipt = json.loads(subprocess.check_output([sys.executable, "-B",
                    str(work / "scripts/ops/build-living-books-previews.py")], cwd=work, env=env, text=True))
                changed = verify_candidate(work, revision, receipt)
            except subprocess.CalledProcessError as error:
                if error.returncode < 0:
                    raise
                return local_failure_result(failure, key, revision, write_json=m.write_json, sync_dir=m.sync_dir,
                                            reason='renderer_failed', exit_code=error.returncode)
            except (ValueError, TypeError, KeyError, AttributeError):
                return local_failure_result(failure, key, revision, write_json=m.write_json, sync_dir=m.sync_dir)
            m.write_json(stage / "proof.json", receipt)
            if m.remote_main(repo) != revision:
                return m.observation("deferred_source_advanced", desired=revision)
            if not changed:
                verify_committed(repo, revision, receipt)
                return record(root, revision, receipt, "current")
            m.git(work, "switch", "-c", BRANCH)
            m.git(work, "branch", "--set-upstream-to=origin/main")
            m.git(work, "add", "--", *changed)
            m.git(work, "commit", "-m", "build(living-books): refresh verified public working previews")
            commit = m.git(work, "rev-parse", "HEAD")
            if m.git(work, "rev-parse", "HEAD^") != revision or changes(work, revision, commit) != set(changed):
                raise ValueError("unexpected_projection_commit")
            verify_committed(work, commit, receipt)
            if m.remote_main(repo) != revision:
                return m.observation("deferred_source_advanced", desired=revision)
            m.git(work, "push", "origin", "HEAD:main")
            if m.remote_main(repo) != commit:
                return m.observation("deferred_source_advanced", desired=commit)
            return record(root, commit, receipt, "verified")
        finally:
            cleanup(repo, stage, receipt)


if __name__ == "__main__":
    try:
        print(json.dumps(reconcile(), sort_keys=True))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e).splitlines()[0][:240]}))
        sys.exit(1)
