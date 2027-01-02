#!/usr/bin/env bash
# Deterministic fixtures; no real service or network calls.
set -euo pipefail
source "$(dirname "$0")/../templates/hosted-browser/check-hosted-browser-health.sh"
# Real handshake fixture: the probe must never write an HTTP request.
python3 - "$(dirname "$0")/../templates/hosted-browser/check-hosted-browser-health.sh" <<'PYTEST'
import pathlib, socket, ssl, subprocess, sys, tempfile, threading
script = str(pathlib.Path(sys.argv[1]).resolve())
with tempfile.TemporaryDirectory() as d:
    key, cert = pathlib.Path(d)/"key", pathlib.Path(d)/"cert"
    subprocess.run(["openssl","req","-x509","-newkey","rsa:2048","-nodes","-days","1",
                    "-subj","/CN=fixture","-keyout",str(key),"-out",str(cert)],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert, key)
    for tls, expected in [(True, "tls_ready"), (False, "tls_unavailable")]:
        received = []
        errors = []
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen(1)
            listener.settimeout(10)
            def serve():
                try:
                    conn, _ = listener.accept()
                    with conn:
                        conn.settimeout(10)
                        if tls:
                            with context.wrap_socket(conn, server_side=True) as secure:
                                received.append(secure.recv(1024))
                        else:
                            conn.recv(4096)
                            conn.sendall(b"not TLS")
                except Exception as exc:
                    errors.append(exc)
            worker = threading.Thread(target=serve)
            worker.start()
            result = subprocess.run(["bash","-c",
                'source "$1"; systemctl(){ return 0; }; probe_listener fixture "$2"',
                "fixture",script,str(listener.getsockname()[1])],
                check=True,capture_output=True,text=True,timeout=12)
            worker.join(12)
            assert not worker.is_alive() and not errors, errors
            assert result.stdout.strip() == expected, result
            if tls:
                assert received == [b""], received
print("PASS TLS negotiation only; no HTTP/authentication request; non-TLS rejected")
PYTEST
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
logger() { printf '%s\n' "$*" >>"$tmp/log"; }
systemctl() {
  if [[ "$1" == is-active ]]; then
    [[ "$(next_value "$tmp/states")" == active ]]
    return
  fi
  printf '%s\n' "$*" >>"$tmp/actions"
}
sleep() { :; }
next_value() {
  local file="$1" line
  IFS= read -r line < "$file"
  sed -i '1d' "$file"
  printf '%s\n' "$line"
}
probe_listener() { next_value "$tmp/probes"; }
pressure_state() { next_value "$tmp/pressure"; }
scenario() {
  local name="$1" codes="$2" pressures="$3" expected="$4" states="${5:-active\nactive}"
  printf '%b\n' "$codes" >"$tmp/probes"
  printf '%b\n' "$pressures" >"$tmp/pressure"
  printf '%b\n' "$states" >"$tmp/states"
  : >"$tmp/actions"; : >"$tmp/log"
  check_health hosted-fixture hosted-browser@hosted-fixture.service 8450
  if [[ "$expected" == restart ]]; then
    [[ "$(cat "$tmp/actions")" == 'try-restart hosted-browser@hosted-fixture.service' ]]
    grep -q 'evidence=two_failed_probes_normal_pressure' "$tmp/log"
  else
    [[ ! -s "$tmp/actions" ]]
    if [[ "$expected" != healthy ]]; then grep -q "result=$expected" "$tmp/log"; fi
  fi
  printf 'PASS %s\n' "$name"
}
scenario healthy tls_ready '' healthy
scenario saturated tls_unavailable stalled deferred_pressure
scenario unavailable tls_unavailable unknown deferred_pressure
scenario transient 'tls_unavailable\ntls_ready' normal transient_recovered
scenario onset 'tls_unavailable\ntls_unavailable' 'normal\nstalled' deferred_pressure
scenario unknown_after_recheck 'tls_unavailable\ntls_unavailable' 'normal\nunknown' deferred_pressure
scenario confirmed_local_failure 'tls_unavailable\ntls_unavailable' 'normal\nnormal' restart

scenario owner_stopped '' '' deferred_inactive inactive
scenario owner_stopped_during_probe tls_unavailable normal deferred_inactive 'active\ninactive'
# The main entry must not even call the renderer helper for an inactive unit.
printf 'inactive\n' >"$tmp/states"
: >"$tmp/actions"; : >"$tmp/log"
main hosted-fixture
[[ ! -s "$tmp/actions" ]]
grep -q 'result=deferred_inactive' "$tmp/log"
printf 'PASS inactive_main_entry\n'
