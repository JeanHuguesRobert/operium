#!/usr/bin/env python3
"""Regression: Caddy wildcard imports must define the snippet before its users."""
import importlib.util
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

if __name__=='__main__':unittest.main()
