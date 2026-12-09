#!/usr/bin/env python3
"""Isolated real Brave graceful-close/session-restore test, no live profiles."""
import json
import os
from pathlib import Path
import resource
import signal
import subprocess
import tempfile
import time
from urllib.parse import quote
from urllib.request import Request, urlopen

HELPER = Path(__file__).resolve().parents[2] / "templates/hosted-browser/graceful-close-hosted-browser.js"
FIXTURES = ("data:text/html,OperiumFixtureA", "data:text/html,OperiumFixtureB")


def until(fn, seconds, label):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            value = fn()
            if value:
                return value
        except (OSError, ValueError, IndexError):
            pass
        time.sleep(0.2)
    raise RuntimeError(label)


def cdp(port, endpoint, method="GET"):
    with urlopen(Request(f"http://127.0.0.1:{port}/{endpoint}", method=method), timeout=2) as response:
        return json.load(response)


def tabs(port):
    return {entry["url"] for entry in cdp(port, "json/list") if entry.get("type") == "page"}


def test(root):
    profile = root / "profile"
    profile.mkdir()
    log = root / "brave.log"
    env = dict(os.environ, HOME=str(root), XDG_CONFIG_HOME=str(root / "config"),
               XDG_CACHE_HOME=str(root / "cache"), XDG_DATA_HOME=str(root / "data"))
    base = ["/usr/bin/brave-browser", "--headless=new", "--user-data-dir=" + str(profile),
            "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
            "--no-first-run", "--no-default-browser-check", "--disable-gpu",
            "--disable-dev-shm-usage", "--disable-background-networking"]
    children = []

    def start(args):
        portfile = profile / "DevToolsActivePort"
        portfile.unlink(missing_ok=True)
        with log.open("ab") as out:
            proc = subprocess.Popen(base + args, env=env, stdout=out, stderr=out, start_new_session=True)
        children.append(proc)

        def ready():
            if proc.poll() is not None:
                raise RuntimeError(f"Brave exited before CDP ready: {proc.returncode}")
            port = int(portfile.read_text().splitlines()[0])
            return port if cdp(port, "json/version").get("webSocketDebuggerUrl") else None

        return proc, until(ready, 15, "Brave CDP startup timeout")

    def close(proc, port):
        subprocess.run(["node", str(HELPER), str(port)], check=True, timeout=30, env=env)
        if proc.wait(timeout=10) != 0:
            raise RuntimeError("Brave did not exit normally")
        print("PASS graceful Browser.close and normal exit", flush=True)

    try:
        proc, port = start([FIXTURES[0]])
        cdp(port, "json/new?" + quote(FIXTURES[1], safe=""), "PUT")
        until(lambda: set(FIXTURES) <= tabs(port), 10, "two fixture tabs not found")
        print("PASS two test tabs open", flush=True)
        close(proc, port)
        sessions = list((profile / "Default/Sessions").glob("Session_*"))
        if not sessions:
            raise RuntimeError("no persisted session files")
        proc, port = start(["--restore-last-session"])
        until(lambda: set(FIXTURES) <= tabs(port), 15, "two fixture tabs not restored")
        print("PASS both fixture tabs restored", flush=True)
        close(proc, port)
    except Exception:
        if log.exists():
            print(log.read_text(errors="replace")[-2000:], flush=True)
        raise
    finally:
        # Only process groups created by this disposable test.
        for proc in children:
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGTERM)
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    os.killpg(proc.pid, signal.SIGKILL)
                    proc.wait()


if __name__ == "__main__":
    status = Path("/proc/self/status").read_text()
    if any(line.split()[-1] == "1" for line in status.splitlines() if line.startswith("NoNewPrivs:")):
        raise SystemExit("NOT_RUN: restricted Unix context cannot initialize Brave sandbox")
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    with tempfile.TemporaryDirectory(prefix="operium-brave-reality-") as directory:
        test(Path(directory))
    print("PASS disposable Brave reality test")
