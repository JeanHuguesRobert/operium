"""Regression: idle is not a failure, a stalled writer is bounded."""
import contextlib
import io
import socket
import sys
import threading
import time
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).parent/'hosted-router'))
from server import relay_websocket

def pair():
    with socket.socket() as listener:
        listener.bind(('127.0.0.1',0))
        listener.listen(1)
        peer=socket.create_connection(listener.getsockname(),timeout=2)
        relay,_=listener.accept()
    return peer,relay

class RelayTests(unittest.TestCase):
    def setUp(self):
        self.client,self.a=pair()
        self.backend,self.b=pair()
        for s in (self.client,self.a,self.backend,self.b):
            self.addCleanup(s.close)
        self.log=io.StringIO()
        self.ctx=contextlib.redirect_stderr(self.log)
        self.ctx.__enter__()
        self.addCleanup(self.ctx.__exit__,None,None,None)
    def start(self):
        self.thread=threading.Thread(target=relay_websocket,args=(self.a,self.b),
             kwargs={'io_timeout':.2,'poll_seconds':.03},daemon=True)
        self.thread.start()
    def test_idle_then_bidirectional_and_close(self):
        self.start()
        time.sleep(.15)
        self.assertTrue(self.thread.is_alive())
        self.client.sendall(b'hello')
        self.assertEqual(self.backend.recv(5),b'hello')
        self.backend.sendall(b'world')
        self.assertEqual(self.client.recv(5),b'world')
        self.client.shutdown(socket.SHUT_RDWR)
        self.thread.join(1)
        self.assertFalse(self.thread.is_alive())
        self.assertEqual(self.backend.recv(1),b'')
        self.assertIn('reason=peer_closed side=client',self.log.getvalue())
    def test_backend_close_identified(self):
        self.start()
        self.backend.shutdown(socket.SHUT_RDWR)
        self.thread.join(1)
        self.assertFalse(self.thread.is_alive())
        self.assertIn('reason=peer_closed side=upstream',self.log.getvalue())
    def test_stalled_reader_is_closed(self):
        self.a.setsockopt(socket.SOL_SOCKET,socket.SO_SNDBUF,4096)
        self.client.setsockopt(socket.SOL_SOCKET,socket.SO_RCVBUF,4096)
        self.start()
        def produce():
            try:
                self.backend.sendall(b'x'*(8*1024*1024))
            except OSError:
                pass
        t=threading.Thread(target=produce,daemon=True);t.start()
        self.thread.join(3)
        self.assertFalse(self.thread.is_alive())
        self.assertIn('reason=write_timeout',self.log.getvalue())
        t.join(2)

if __name__=='__main__': unittest.main()
