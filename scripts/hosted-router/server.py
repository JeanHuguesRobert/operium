"""Loopback HTTP/WebSocket gateway for independent KasmVNC browser instances.

Caddy terminates public TLS. This process owns Basic authentication and routing.
It never trusts client-provided identity, workspace or upstream headers.
"""
import json
import hashlib
import hmac
import threading
import uuid
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
import select
import socket
import ssl
import sys
import time
from urllib.parse import urlsplit
from core import authorize, load_registry, load_registry_snapshot

HOP = {'connection','keep-alive','proxy-connection','te','trailer','transfer-encoding','upgrade'}
DENY = {'proxy-authorization','proxy-authenticate','x-forwarded-user','x-authenticated-user','x-remote-user','x-workspace-id'}
REGISTRY = os.environ.get('HOSTED_ROUTER_REGISTRY', '/etc/operium/hosted-browser/router.json')

# Process-local opaque correlation; never persist the key, credentials, login,
# registry contents or even their hashes. No new journal or external probe.
DIAGNOSTIC_KEY = os.urandom(32)
DIAGNOSTIC_LOCK = threading.Lock()
ACTIVE = {}
INCIDENTS = {}
MAX_INCIDENTS = 128

def opaque(label, value):
    return hmac.new(DIAGNOSTIC_KEY, (label + ':' + str(value)).encode(), hashlib.sha256).hexdigest()[:24]

def elapsed_ms(start):
    return round((time.monotonic() - start) * 1000)

def relay_websocket(client, upstream, *, io_timeout=30, poll_seconds=120, request_id=None):
    """Bound blocked I/O, not idle sessions. No payload inspection or logging."""
    started = time.monotonic()
    transferred = [0, 0]
    reason = 'peer_closed'
    side = 'unknown'
    for pipe in (client, upstream):
        pipe.settimeout(io_timeout)
        pipe.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
    try:
        while True:
            # SSL may already have decrypted bytes even if select() sees no fd data.
            pending = getattr(upstream, 'pending', lambda: 0)()
            side = 'unknown'
            readable, _, _ = select.select([client, upstream], [], [],
                                           0 if pending else poll_seconds)
            if pending and upstream not in readable:
                readable.append(upstream)
            for source in readable:
                direction = 0 if source is client else 1
                target = upstream if direction == 0 else client
                side = 'client' if direction == 0 else 'upstream'
                try:
                    data = source.recv(65536)
                except TimeoutError:
                    reason = 'read_timeout'
                    return
                if not data:
                    return
                side = 'upstream' if direction == 0 else 'client'
                try:
                    target.sendall(data)
                except TimeoutError:
                    reason = 'write_timeout'
                    return
                transferred[direction] += len(data)
    except (OSError, ssl.SSLError):
        reason = 'transport_error'
    finally:
        sys.stderr.write(
            f"hosted-router ws_end reason={reason} side={side} request_id={request_id or 'none'} "
            f'duration_s={time.monotonic()-started:.1f} '
            f'client_to_backend_bytes={transferred[0]} '
            f'backend_to_client_bytes={transferred[1]}\n')
        # A dead downstream must not leave the upstream session attached.
        for pipe in (client, upstream):
            try:
                pipe.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'HostedRouter/1'
    def handle_one_request(self):
        # Reset for each HTTP request on a persistent connection.
        self.request_id = uuid.uuid4().hex
        self.request_started = time.monotonic()
        self.response_status = None
        self.upstream_status = None
        self.auth_result = 'not_checked'
        self.request_kind = 'http'
        self.outcome = 'completed'
        self.target_ref = None
        self.registry_generation = None
        self.timings = {}
        self.active_at_admission = None
        self.auth_diagnostic = None
        try:
            super().handle_one_request()
        except Exception:
            self.outcome = 'handler_error'
            raise
        finally:
            if self.target_ref is not None:
                with DIAGNOSTIC_LOCK:
                    count = ACTIVE[self.target_ref] - 1
                    if count: ACTIVE[self.target_ref] = count
                    else: del ACTIVE[self.target_ref]
            if self.response_status is not None or self.outcome != 'completed':
                sys.stderr.write('hosted-router request '+json.dumps({
                    'request_id': self.request_id,
                    'kind': self.request_kind,
                    'status': self.response_status,
                    'upstream_status': self.upstream_status,
                    'auth': self.auth_result,
                    'outcome': self.outcome,
                    'duration_ms': elapsed_ms(self.request_started),
                }, separators=(',', ':'))+'\n')

    def observe_upstream_auth(self, status):
        # Only accepted requests reaching the backend participate. HTTP and
        # WebSocket observations are separate: an asset 200 proves no WS recovery.
        if self.target_ref is None:
            return
        key = (self.target_ref, self.request_kind)
        now = time.monotonic()
        with DIAGNOSTIC_LOCK:
            if status in (401, 403):
                if key not in INCIDENTS and len(INCIDENTS) >= MAX_INCIDENTS:
                    del INCIDENTS[next(iter(INCIDENTS))]
                first, count = INCIDENTS.get(key, (now, 0))
                INCIDENTS[key] = (first, count + 1)
                state = 'upstream_auth_refused'
                count += 1
            elif (status == 101 if self.request_kind == 'websocket' else 200 <= status < 300) and key in INCIDENTS:
                first, count = INCIDENTS.pop(key)
                state = 'upstream_response_recovered'
            else:
                return
            active = ACTIVE.get(self.target_ref, 0)
        self.auth_diagnostic = {
            'state': state, 'target_ref': self.target_ref,
            'registry_generation': self.registry_generation,
            'consecutive_refusals': count,
            'elapsed_since_first_refusal_ms': round((now-first)*1000),
            'stage_ms': dict(self.timings),
            'active_at_admission': self.active_at_admission,
            'active_at_observation': active,
        }
        if state == 'upstream_auth_refused':
            try:
                self.auth_diagnostic['host_load_1m'] = round(os.getloadavg()[0], 2)
            except OSError:
                pass
        # Immediate evidence, including long-lived successful WS handshakes.
        sys.stderr.write('hosted-router auth_observation '+json.dumps({
            'request_id': self.request_id, 'kind': self.request_kind,
            'upstream_status': status, **self.auth_diagnostic,
        }, separators=(',', ':'))+'\n')

    def log_message(self, fmt, *args):
        # Never log raw request strings, headers, usernames or URLs.
        pass

    def send_response_only(self, code, message=None):
        self.response_status = int(code)
        return super().send_response_only(code, message)

    def reply(self, status):
        self.send_response(status)
        self.send_header('Content-Length','0')
        self.send_header('Cache-Control','no-store')
        if status == 401:
            self.send_header('WWW-Authenticate','Basic realm="Hosted Browser"')
        self.end_headers()

    def do_GET(self): self.dispatch()
    def do_POST(self): self.dispatch()
    def do_HEAD(self): self.dispatch()
    def do_PUT(self): self.dispatch()
    def do_DELETE(self): self.dispatch()
    def do_OPTIONS(self): self.dispatch()

    def dispatch(self):
        auth = self.headers.get('Authorization')
        self.request_kind = 'websocket' if self.headers.get('Upgrade','').lower() == 'websocket' else 'http'
        started = time.monotonic()
        try:
            registry, generation = load_registry_snapshot(REGISTRY)
            self.timings['registry'] = elapsed_ms(started)
            started = time.monotonic()
            entry = authorize(registry, auth)
            self.timings['router_auth'] = elapsed_ms(started)
        except (OSError, ValueError):
            self.auth_result = 'registry_unavailable'
            return self.reply(503)
        if not entry:
            self.auth_result = 'missing' if not auth else 'rejected'
            return self.reply(401)
        self.auth_result = 'accepted'
        self.target_ref = opaque('target', entry['id'])
        self.registry_generation = opaque('registry', generation)
        with DIAGNOSTIC_LOCK:
            ACTIVE[self.target_ref] = ACTIVE.get(self.target_ref, 0) + 1
            self.active_at_admission = ACTIVE[self.target_ref]
        parts = urlsplit(self.path)
        if parts.scheme or parts.netloc or not self.path.startswith('/'):
            return self.reply(400)
        if self.headers.get('Upgrade','').lower() == 'websocket':
            return self.websocket(entry)
        if 'upgrade' in self.headers.get('Connection','').lower():
            return self.reply(400)
        return self.http_proxy(entry)

    def outgoing_headers(self, ws=False):
        headers = {}
        for k, v in self.headers.items():
            key=k.lower()
            if key in DENY or key == 'host':
                continue
            if not ws and key in HOP:
                continue
            if key in {'authorization','content-length', 'content-type','accept', 'accept-encoding','accept-language','cookie', 'origin','sec-websocket-key','sec-websocket-version','sec-websocket-protocol','sec-websocket-extensions','sec-websocket-origin','user-agent','referer','cache-control','pragma','range','if-none-match','if-modified-since','connection','upgrade'}:
                headers[k] = v
        headers['Host']='127.0.0.1'
        return headers

    def http_proxy(self, entry):
        conn = http.client.HTTPSConnection(entry['host'],entry['port'],timeout=30,context=ssl._create_unverified_context())
        started = False
        try:
            n = self.headers.get('Content-Length')
            if self.headers.get('Transfer-Encoding'):
                return self.reply(400)
            if n is not None and (not n.isdecimal() or int(n)>1024*1024):
                return self.reply(413)
            body = self.rfile.read(int(n)) if n else None
            started_at = time.monotonic()
            conn.connect()
            self.timings['tcp_tls'] = elapsed_ms(started_at)
            started_at = time.monotonic()
            conn.request(self.command,self.path,body=body,headers=self.outgoing_headers())
            response=conn.getresponse()
            self.timings['upstream_headers'] = elapsed_ms(started_at)
            self.upstream_status=response.status
            self.observe_upstream_auth(response.status)
            # Preserve upstream payload semantics, without buffering a browser
            # download or allocating an attacker-controlled response size.
            self.send_response_only(response.status,response.reason)
            for k,v in response.getheaders():
                if k.lower() not in HOP and k.lower() not in {'content-length','server','date'}:
                    self.send_header(k,v)
            if self.command != 'HEAD' and response.status not in (204,304) and response.status >= 200:
                self.send_header('Transfer-Encoding','chunked')
                streaming = True
            else:
                self.send_header('Content-Length','0')
                streaming = False
            self.end_headers()
            started = True
            if streaming:
                while chunk := response.read(65536):
                    self.wfile.write(f'{len(chunk):X}\r\n'.encode('ascii'))
                    self.wfile.write(chunk)
                    self.wfile.write(b'\r\n')
                self.wfile.write(b'0\r\n\r\n')
        except (OSError, http.client.HTTPException, ssl.SSLError):
            self.outcome = 'http_transport_error'
            if started:
                self.close_connection = True
            else:
                self.reply(502)
        finally:
            conn.close()

    def websocket(self,entry):
        if self.command != 'GET' or self.headers.get('Connection','').lower().find('upgrade')<0:
            return self.reply(400)
        tls = None
        try:
            started_at = time.monotonic()
            upstream=socket.create_connection((entry['host'],entry['port']),timeout=12)
            self.timings['tcp'] = elapsed_ms(started_at)
            started_at = time.monotonic()
            tls=ssl._create_unverified_context().wrap_socket(upstream,server_hostname='localhost')
            self.timings['tls'] = elapsed_ms(started_at)
            tls.settimeout(12)
            headers=self.outgoing_headers(ws=True)
            headers['Connection']='Upgrade'; headers['Upgrade']='websocket'
            request=f'{self.command} {self.path} HTTP/1.1\r\n'+''.join(f'{k}: {v}\r\n' for k,v in headers.items())+'\r\n'
            started_at = time.monotonic()
            tls.sendall(request.encode('latin-1'))
            head=b''
            while b'\r\n\r\n' not in head and len(head)<32768:
                chunk=tls.recv(4096)
                if not chunk: break
                head+=chunk
            if b'\r\n\r\n' not in head or not head.startswith(b'HTTP/1.1 '):
                return self.reply(502)
            status=int(head.split(b' ',2)[1])
            self.timings['upstream_headers'] = elapsed_ms(started_at)
            self.upstream_status=status
            self.observe_upstream_auth(status)
            if status != 101:
                # Never leak upstream response or login challenge to a different realm.
                self.outcome = 'upstream_upgrade_rejected'
                return self.reply(502)
            self.close_connection=True
            self.response_status=101
            self.connection.settimeout(30)
            self.connection.sendall(head)
            sys.stderr.write('hosted-router ws_start '+json.dumps({
                'request_id': self.request_id, 'status': 101,
                'auth': self.auth_result,
                'duration_ms': round((time.monotonic()-self.request_started)*1000),
            }, separators=(',', ':'))+'\n')
            relay_websocket(self.connection, tls, request_id=self.request_id)
        except (OSError, ssl.SSLError, ValueError):
            self.outcome = 'websocket_transport_error'
            if not self.close_connection:
                self.reply(502)
        finally:
            if tls is not None:
                tls.close()

def notify_ready():
    """Notify systemd only after startup prerequisites are satisfied."""
    address = os.environ.get('NOTIFY_SOCKET')
    if not address:
        return
    if address.startswith('@'):
        address = '\0' + address[1:]
    with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as notifier:
        notifier.sendto(b'READY=1', address)


if __name__ == '__main__':
    host=os.environ.get('HOSTED_ROUTER_BIND','127.0.0.1')
    port=int(os.environ.get('HOSTED_ROUTER_PORT','8768'))
    if host != '127.0.0.1':
        raise SystemExit('refusing non-loopback bind')
    # Validate without logging registry contents. Per-request reload remains
    # authoritative, including changes made after readiness.
    load_registry(REGISTRY)
    with ThreadingHTTPServer((host,port),Handler) as server:
        notify_ready()
        server.serve_forever()
