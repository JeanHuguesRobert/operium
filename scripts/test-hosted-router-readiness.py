"""Isolated real process readiness, including failed startup."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import unittest
from urllib.error import HTTPError
from urllib.request import urlopen

SERVER=Path(__file__).parent/'hosted-router'/'server.py'

class ReadinessTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.registry=self.root/'registry.json'
        self.registry.write_text(json.dumps({'version':1,'workspaces':[]}))
        self.notify=socket.socket(socket.AF_UNIX,socket.SOCK_DGRAM)
        self.addCleanup(self.notify.close)
        self.notify.bind(str(self.root/'notify'))
        self.notify.settimeout(3)
    def launch(self,port):
        env=dict(os.environ,NOTIFY_SOCKET=str(self.root/'notify'),
                 HOSTED_ROUTER_BIND='127.0.0.1',HOSTED_ROUTER_PORT=str(port),
                 HOSTED_ROUTER_REGISTRY=str(self.registry))
        proc=subprocess.Popen([sys.executable,'-B',str(SERVER)],env=env,
                              stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        def cleanup():
            if proc.poll() is None: proc.terminate()
            proc.wait(timeout=5)
        self.addCleanup(cleanup)
        return proc
    def free_port(self):
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            return sock.getsockname()[1]
    def test_ready_means_immediate_http_response(self):
        port=self.free_port()
        proc=self.launch(port)
        self.assertEqual(self.notify.recv(128),b'READY=1')
        with self.assertRaises(HTTPError) as ctx:
            urlopen(f'http://127.0.0.1:{port}/',timeout=2)
        self.assertEqual(ctx.exception.code,401)
        self.assertIsNone(proc.poll())
    def assert_not_ready(self,proc):
        self.assertNotEqual(proc.wait(timeout=5),0)
        self.notify.settimeout(.1)
        with self.assertRaises(TimeoutError): self.notify.recv(128)
    def test_invalid_registry(self):
        self.registry.write_text('invalid')
        self.assert_not_ready(self.launch(self.free_port()))
    def test_port_already_bound(self):
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            sock.listen()
            self.assert_not_ready(self.launch(sock.getsockname()[1]))

if __name__=='__main__': unittest.main()
