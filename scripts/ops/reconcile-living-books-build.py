#!/usr/bin/env python3
"""Node-local preparation adapter for the canonical Living Book build program.

Existing ONA calendar owns retries. Only committed main/pinned inputs; no publication,
new queue, credentials, or persistent worker. The result directory is the receipt.
"""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from convergence_recovery import repair_decision, local_repair_key, local_failure_count, local_failure_result

REPOS = Path("/srv/cogentia/repos")
ROOT = Path("/var/lib/cogentia/state/living-books-compute")
SHA = re.compile(r"[a-f0-9]{40}")
DIGEST = re.compile(r"[a-f0-9]{64}")
ENV = {k: os.environ[k] for k in ("PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL") if k in os.environ}
ENV.update(GIT_TERMINAL_PROMPT="0", PYTHONDONTWRITEBYTECODE="1")


def run(argv, *, cwd=None, timeout=30):
    return subprocess.check_output(argv, cwd=cwd, env=ENV, timeout=timeout, text=True).strip()


def git(repo, *args):
    return run(["git", "-C", str(repo), *args])


def directory(path):
    if path.is_symlink() or not path.is_dir() or path.stat().st_uid != os.getuid():
        raise ValueError("invalid_owned_directory")
    return path


def file_digest(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError("nonregular_artifact")
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def inventory_digest(root, *, sync=False):
    """Bind all result bytes, not just the build-receipt.json."""
    rows = []
    directory(root)
    for p in sorted(root.rglob("*")):
        if p.is_symlink():
            raise ValueError("symlink_in_result")
        if p.is_dir():
            continue
        if not p.is_file():
            raise ValueError("nonregular_artifact")
        rel = p.relative_to(root).as_posix()
        if rel == "result.json":
            continue
        rows.append([rel, p.stat().st_size, file_digest(p)])
        if sync:
            with p.open("rb") as f:
                os.fsync(f.fileno())
    if not rows:
        raise ValueError("empty_result")
    return hashlib.sha256(json.dumps(rows, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


def sync_dir(path):
    fd = os.open(path, os.O_DIRECTORY | os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_json(path, value):
    with path.open("x", encoding="utf-8") as f:
        json.dump(value, f, sort_keys=True, separators=(",", ":"))
        f.write("\n")
        f.flush()
        os.fsync(f.fileno())


def verified_result(path, revision, pin):
    """Recover a locally completed build, including after scheduler/process death."""
    try:
        directory(path)
        receipt_path = path / "result.json"
        if receipt_path.is_symlink() or not receipt_path.is_file():
            return None
        r = json.loads(receipt_path.read_text())
        if (r.get("schema") != "operium.local-compute-result/v1" or r.get("desired") != revision
                or r.get("active") != revision or r.get("factory_revision") != pin
                or r.get("outcome") != "BUILD_VERIFIED" or r.get("publication") != "not_attempted"
                or not DIGEST.fullmatch(r.get("receipt_sha256") or "")
                or not DIGEST.fullmatch(r.get("tree_sha256") or "")):
            return None
        if file_digest(path / "artifact/build-receipt.json") != r["receipt_sha256"]:
            return None
        if inventory_digest(path) != r["tree_sha256"]:
            return None
        return r
    except (OSError, ValueError, TypeError):
        return None


def observation(state, **detail):
    return {"ok": True, "detail": {"ok": True, "state": state, **detail}}


def remote_main(repo):
    rev, ref = git(repo, "ls-remote", "--exit-code", "origin", "refs/heads/main").split()
    if not SHA.fullmatch(rev) or ref != "refs/heads/main":
        raise ValueError("invalid_remote_main")
    return rev


def dependency_manifest(text):
    """Test-only script edits do not change the installed dependency closure.

    Keep all other manifest fields (including lifecycle scripts) significant.
    Lockfile and workspace/install configuration are checked independently.
    """
    value = json.loads(text)
    if "scripts" in value:
        value["scripts"] = {key: command for key, command in value["scripts"].items()
                            if key != "test" and not key.startswith(("test:", "reality:"))}
    return value


def verify_factory_dependencies(factory, pin):
    git(factory, "cat-file", "-e", pin + "^{commit}")
    expected = dependency_manifest(git(factory, "show", pin + ":package.json"))
    committed = dependency_manifest(git(factory, "show", "HEAD:package.json"))
    working = dependency_manifest((factory / "package.json").read_text())
    if expected != committed or expected != working:
        raise ValueError("factory_dependency_manifest_mismatch")
    paths = ("pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc")
    git(factory, "diff", "--quiet", pin, "HEAD", "--", *paths)
    git(factory, "diff", "--quiet", "HEAD", "--", *paths)
    if not (factory / "node_modules").is_dir():
        raise ValueError("factory_dependencies_unavailable")


def cleanup_inputs(stage, repos):
    # The lock owns exactly these disposable build-input worktrees, never the
    # canonical checkouts. Recover interrupted materialization before retry.
    if not stage.exists():
        return
    directory(stage)
    for name, repo in repos.items():
        dest = stage / name
        entries = git(repo, "worktree", "list", "--porcelain").splitlines()
        if "worktree " + str(dest) in entries:
            git(repo, "worktree", "remove", "--force", str(dest))
    shutil.rmtree(stage)


def resource_gate(root):
    available = int(re.search(r"^MemAvailable:\s+(\d+)\s+kB", Path("/proc/meminfo").read_text(), re.M)[1]) * 1024
    # Conservative admission for this measured bounded workload; not a new
    # host-wide homeostasis policy. The ONA adapter also uses its PSI observer.
    return available >= 512 * 1024**2 and shutil.disk_usage(root).free >= 1024**3


def preview_current(root, revision):
    """The predecessor's committed Git observation, held under the same lock."""
    try:
        path = root / "preview-latest.json"
        if path.is_symlink() or not path.is_file():
            return False
        r = json.loads(path.read_text())
        return (r.get("schema") == "living-books.preview-build/v1"
                and r.get("outcome") == "BUILD_VERIFIED"
                and r.get("active") == revision == r.get("desired")
                and r.get("publication") == "committed_projection_verified"
                and isinstance(r.get("files"), dict) and bool(r["files"]))
    except (OSError, ValueError, TypeError, AttributeError):
        return False


def reconcile(root=ROOT, repos_root=REPOS, *, source="barons-Mariani", profiles=None):
    if (source, profiles) != ("barons-Mariani", None) and not (
            source == "cogentia" and isinstance(profiles,str)
            and re.fullmatch(r"projects/[a-z0-9-]+/deploy/publication-profiles\.json",profiles)):
        raise ValueError("invalid_living_book_source")
    self_hosted = source == "cogentia"
    root.mkdir(mode=0o700, exist_ok=True)
    directory(root)
    if stat.S_IMODE(root.stat().st_mode) & 0o077:
        raise ValueError("compute_state_not_private")
    lock_path = root / "build.lock"
    fd = os.open(lock_path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return observation("deferred_busy")
        repo, factory = repos_root / source, repos_root / "cogentia"
        sources = {"corpus": repo} if self_hosted else {"corpus": repo, "factory": factory}
        stage = root / "stage"
        cleanup_inputs(stage, sources)
        desired = remote_main(repo)
        # Fetch objects, never merge/checkout the owner's working tree.
        if git(repo, "rev-parse", "origin/main") != desired:
            git(repo, "fetch", "--no-tags", "origin", "main")
        if git(repo, "rev-parse", "origin/main") != desired:
            return observation("deferred_source_advanced", desired=desired)
        # A fallback invocation must not overtake the preview projection:
        # it may itself advance main with a derived commit.
        if not self_hosted and not preview_current(root, desired):
            return observation("deferred_previews", desired=desired)
        implementation = repos_root / "barons-Mariani"
        if self_hosted:
            pin = desired
            # Reuse the canonical common build implementation, not a second
            # publisher or arbitrary executable from the source profile.
            implementation_revision = remote_main(implementation)
            git(implementation,"diff","--quiet",implementation_revision,"--","scripts",".github/workflows/living-books-resources.yml")
        else:
            workflow = git(repo, "show", desired + ":.github/workflows/living-books-resources.yml")
            pins = re.findall(r"repository: JeanHuguesRobert/cogentia\s+ref: ([a-f0-9]{40})\b", workflow)
            if len(pins) != 1:
                raise ValueError("invalid_factory_pin")
            pin = pins[0]
        builds = root / "builds"
        builds.mkdir(exist_ok=True)
        directory(builds)
        dest = builds / desired
        failure = root / 'build-failure.json'
        key = local_repair_key(desired, pin, *([implementation_revision,profiles] if self_hosted else []), adapter=__file__)
        def finish(r, state):
            # Completion of a verified resource ends its repair episode.
            if failure.exists():
                failure.unlink()
                sync_dir(root)
            # The latest locator is derived, not a second work lifecycle.
            latest = root / "latest.json"
            try:
                unchanged = not latest.is_symlink() and json.loads(latest.read_text()) == r
            except (OSError, ValueError):
                unchanged = False
            if not unchanged:
                pending = root / "latest.tmp"
                if pending.exists() or pending.is_symlink():
                    pending.unlink()
                write_json(pending, r)
                pending.replace(latest)
                sync_dir(root)
            # Only completed outputs owned by this adapter, never live site
            # releases. Publication is not enabled on this path.
            for old in builds.iterdir():
                if old != dest and SHA.fullmatch(old.name) and not old.is_symlink():
                    try:
                        old_pin = json.loads((old / "result.json").read_text()).get("factory_revision")
                        if isinstance(old_pin, str) and SHA.fullmatch(old_pin) and verified_result(old, old.name, old_pin):
                            shutil.rmtree(old)
                    except (OSError, ValueError, TypeError):
                        pass  # Unknown/incomplete evidence is not collected as a valid result.
            return observation(state, **r, artifact=str(dest / "artifact"))
        if current := verified_result(dest, desired, pin):
            return finish(current, "current")
        if not resource_gate(root):
            return observation("deferred_resources", desired=desired)
        failures = local_failure_count(failure, key)
        if repair_decision(state='build_failed' if failures else 'build_required', attempts=failures) == 'forward_repair':
            return {'ok': False, 'error': 'build_failed', 'detail': {'ok': False,
                'state': 'build_failed', 'desired': desired, 'factory_revision': pin,
                'recovery_exhausted': True, 'build_runs': failures}}
        # A corrupt derived output cannot masquerade as completion.
        if dest.exists():
            directory(dest)
            shutil.rmtree(dest)
        # Dependency installation remains the existing Factory responsibility.
        # Never borrow a different lockfile closure or install from this job.
        verify_factory_dependencies(factory, pin)
        cache = root / "cache"
        stage.mkdir(mode=0o700)
        started = time.monotonic()
        try:
            git(repo, "worktree", "add", "--quiet", "--detach", str(stage / "corpus"), desired)
            if not self_hosted:
                git(factory, "worktree", "add", "--quiet", "--detach", str(stage / "factory"), pin)
            factory_stage = stage / ("corpus" if self_hosted else "factory")
            (factory_stage / "node_modules").symlink_to(factory / "node_modules", target_is_directory=True)
            build_program = (implementation if self_hosted else stage/"corpus")/"scripts/ops/living-books-resource-ci.py"
            out = stage / "output"
            out.mkdir()
            try:
                result = json.loads(run([sys.executable, "-B", str(build_program),
                    "build", "--repo", str(stage / "corpus"), "--factory", str(factory_stage),
                    "--cache", str(cache), "--artifact", str(out / "artifact"), "--tracts", str(out / "tracts"),
                    *(["--profiles", profiles] if self_hosted else [])],
                    timeout=None))
                if (result.get("outcome") != "BUILD_VERIFIED" or result.get("corpus_revision") != desired
                        or result.get("factory_revision") != pin or result.get("publication") != "not_attempted"
                        or file_digest(out / "artifact/build-receipt.json") != result.get("receipt_sha256")):
                    raise ValueError("invalid_build_result")
            except subprocess.CalledProcessError as error:
                if error.returncode < 0:
                    raise  # Interruption is not a terminal renderer defect.
                return local_failure_result(failure, key, desired, write_json=write_json, sync_dir=sync_dir,
                                            reason='renderer_failed', exit_code=error.returncode)
            except (ValueError, TypeError, KeyError, AttributeError):
                return local_failure_result(failure, key, desired, write_json=write_json, sync_dir=sync_dir)
            r = {**result, "schema": "operium.local-compute-result/v1", "provider": "fracta2-local",
                 "desired": desired, "active": desired, "tree_sha256": inventory_digest(out, sync=True),
                 "elapsed_ms": round((time.monotonic()-started)*1000), "grants_authority": False}
            write_json(out / "result.json", r)
            for d in sorted((p for p in out.rglob("*") if p.is_dir()), reverse=True):
                sync_dir(d)
            sync_dir(out)
            out.rename(dest)
            sync_dir(builds)
        finally:
            cleanup_inputs(stage, sources)
        if not verified_result(dest, desired, pin):
            raise ValueError("committed_result_verification_failed")
        # A commit during computation is a new obligation; do not call the old
        # result current. The next ordinary invocation observes main again.
        if remote_main(repo) != desired:
            return observation("deferred_source_advanced", desired=desired)
        return finish(r, "verified")


if __name__ == "__main__":
    try:
        import argparse
        parser=argparse.ArgumentParser(description=__doc__)
        parser.add_argument("--source",choices=("barons-Mariani","cogentia"),default="barons-Mariani")
        parser.add_argument("--profiles")
        a=parser.parse_args()
        print(json.dumps(reconcile(ROOT/a.source if a.source!="barons-Mariani" else ROOT,source=a.source,profiles=a.profiles), sort_keys=True))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e).splitlines()[0][:240]}))
        sys.exit(1)
