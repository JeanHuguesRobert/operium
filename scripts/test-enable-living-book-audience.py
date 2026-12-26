#!/usr/bin/env python3
"""Regression: Caddy wildcard imports must define the snippet before its users."""
import importlib.util
import json
import socket
import time
import http.client
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('enrollment',ROOT/'scripts/ops/enable-living-book-audience.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

@unittest.skipUnless(shutil.which('caddy'),'Caddy not installed')
class ImportOrder(unittest.TestCase):
    def test_real_glob_order(self):
        with tempfile.TemporaryDirectory() as td:
            edge=Path(td)/'edge';edge.mkdir()
            main=Path(td)/'Caddyfile';main.write_text(f'import {edge}/*.caddy\n')
            target=edge/'capable-tls.caddy'
            original=b'https://fixture.example {\n root * /srv/www/fixture/current\n file_server\n}\n'
            target.write_bytes(original)
            new=original.replace(b' root',b' import living_book_audience fixture\n root',1)
            source=(ROOT/'templates/fracta2-public-edge/living-book-audience.caddy').read_bytes()
            m.qualify_imports(source,target,new,edge=edge,main=main)
            self.assertEqual(target.read_bytes(),original)
            self.assertEqual(list(edge.iterdir()),[target])
            installed=m.INSTALLED_SNIPPET
            try:
                m.INSTALLED_SNIPPET='living-book-audience.caddy'
                with self.assertRaises(subprocess.CalledProcessError):
                    m.qualify_imports(source,target,new,edge=edge,main=main)
            finally:m.INSTALLED_SNIPPET=installed

    def test_exact_page_scope_and_discovery(self):
        with tempfile.TemporaryDirectory() as td:
            root=Path(td);logs=root/'logs';state=root/'state';logs.mkdir();state.mkdir();(logs/'nasa-public').mkdir()
            (state/'nasa-public.json').write_text('{"fixture":true}')
            with socket.socket() as sock:
                sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
            source=(ROOT/'templates/fracta2-public-edge/public-surface-audience.caddy').read_text().replace('/var/log/caddy/living-book-audience',str(logs)).replace('/var/lib/cogentia/state/living-book-audience',str(state))
            cfg=root/'Caddyfile';cfg.write_text('{\n admin off\n auto_https off\n}\n'+(ROOT/'templates/fracta2-public-edge/audience-request-class.caddy').read_text()+'\n'+source+f'\nhttp://:{port} {{\n bind 127.0.0.1\n import public_surface_audience nasa-public nasa.example /ops/dashboard\n @ops path /ops/dashboard /ops/dashboard/* /ops/status /ops/private\n handle @ops {{\n respond "existing ops" 200\n }}\n handle {{\n respond "existing fallback" 404\n }}\n}}\n')
            def request(route,host='nasa.example',method='GET',ua='ordinary'):
                c=http.client.HTTPConnection('127.0.0.1',port,timeout=2)
                try:
                    c.request(method,route,headers={'Host':host,'User-Agent':ua,'Authorization':'Bearer PRIVATE_TEST','Cookie':'private=PRIVATE_TEST'})
                    r=c.getresponse();return r.status,r.read().decode(),dict(r.getheaders())
                finally:c.close()
            with (root/'server.log').open('wb') as out:
                proc=subprocess.Popen(['caddy','run','--config',str(cfg),'--adapter','caddyfile'],stdout=out,stderr=out)
                try:
                    for _ in range(30):
                        try:
                            self.assertEqual(request('/robots.txt')[0],200);break
                        except OSError:time.sleep(.1)
                    else:self.fail('fixture did not start')
                    self.assertEqual(request('/ops/dashboard?secret=PRIVATE_TEST',ua='Operium-Public-Web PRIVATE_TEST')[:2],(200,'existing ops'))
                    for route in ('/ops/status','/ops/private'):self.assertEqual(request(route)[0],200)
                    self.assertEqual(request('/ops/dashboard',host='alias.example')[0],200)
                    self.assertEqual(request('/ops/dashboard',method='HEAD')[0],200)
                    self.assertEqual(json.loads(request('/ops/dashboard/audience.json')[1]),{'fixture':True})
                    self.assertIn('<loc>https://nasa.example/ops/dashboard</loc>',request('/sitemap.xml')[1])
                    self.assertIn('Sitemap: https://nasa.example/sitemap.xml',request('/robots.txt')[1])
                    self.assertEqual(request('/sitemap.xml',host='alias.example')[0],404)
                finally:
                    proc.terminate();proc.wait(timeout=10)
            raw=(logs/'nasa-public/access.jsonl').read_text();rows=[json.loads(line) for line in raw.splitlines()]
            self.assertEqual(len(rows),2);self.assertTrue(all(r['request']['uri']=='.html' for r in rows));self.assertEqual({r['request']['method']:r['audience_agent'] for r in rows},{'GET':'synthetic_probe','HEAD':'unclassified'})
            self.assertNotIn('PRIVATE_TEST',raw);self.assertNotIn('headers',rows[0]['request'])
            self.assertNotIn('remote_ip',rows[0]['request']);self.assertNotIn('alias.example',raw)

if __name__=='__main__':unittest.main()
