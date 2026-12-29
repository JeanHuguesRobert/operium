#!/usr/bin/env python3
"""A cold consumer recovers committed output; altered bytes cannot satisfy it."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("build", Path(__file__).parent / "ops/reconcile-living-books-build.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class Recovery(unittest.TestCase):
    def test_test_script_only_drift_does_not_change_dependencies(self):
        original = {"dependencies": {"x": "1"}, "scripts": {"test:query-cache": "old", "postinstall": "setup"}}
        changed = {**original, "scripts": {**original["scripts"], "test:query-cache": "new", "test:extra": "extra"}}
        signature = lambda data: m.dependency_manifest(json.dumps(data))
        self.assertEqual(signature(original), signature(changed))
        self.assertEqual(signature(original), signature({**changed, "scripts": {**changed["scripts"], "reality:git-write": "node smoke.js"}}))
        self.assertNotEqual(signature(original), signature({**changed, "dependencies": {"x": "2"}}))
        self.assertNotEqual(signature(original), signature({**changed, "scripts": {**changed["scripts"], "postinstall": "changed"}}))

    def test_receipt_and_tree_integrity(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "artifact").mkdir()
            (root / "tracts").mkdir()
            receipt = root / "artifact/build-receipt.json"
            receipt.write_text("{}")
            page = root / "artifact/page.html"
            page.write_text("verified")
            (root / "tracts/tract.pdf").write_bytes(b"fixture")
            rev, pin = "a"*40, "b"*40
            r = {"schema": "operium.local-compute-result/v1", "desired": rev, "active": rev,
                 "factory_revision": pin, "outcome": "BUILD_VERIFIED",
                 "publication": "not_attempted", "receipt_sha256": m.file_digest(receipt),
                 "tree_sha256": m.inventory_digest(root)}
            m.write_json(root / "result.json", r)
            self.assertEqual(m.verified_result(root, rev, pin), r)
            self.assertIsNone(m.verified_result(root, "c"*40, pin))
            page.write_text("altered")
            self.assertIsNone(m.verified_result(root, rev, pin))
            page.write_text("verified")
            self.assertEqual(m.verified_result(root, rev, pin), r)
            (root / "alias").symlink_to(page)
            self.assertIsNone(m.verified_result(root, rev, pin))
            (root / "alias").unlink()
            receipt.write_text('{"altered":true}')
            self.assertIsNone(m.verified_result(root, rev, pin))
    def test_busy_consumer_defers_without_fetch_or_build(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            with (root / "build.lock").open("w") as lock:
                m.fcntl.flock(lock, m.fcntl.LOCK_EX | m.fcntl.LOCK_NB)
                self.assertEqual(m.reconcile(root, root / "no-repos")["detail"]["state"],
                                 "deferred_busy")
    def test_preview_predecessor_requires_exact_committed_revision(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            rev = "a"*40
            self.assertFalse(m.preview_current(root, rev))
            path = root / "preview-latest.json"
            r = {"schema": "living-books.preview-build/v1", "outcome": "BUILD_VERIFIED",
                 "active": rev, "desired": rev, "publication": "committed_projection_verified",
                 "files": {"preview": {"sha256": "b"*64}}}
            path.write_text(json.dumps(r))
            self.assertTrue(m.preview_current(root, rev))
            self.assertFalse(m.preview_current(root, "c"*40))
            path.write_text(json.dumps({**r, "publication": "not_attempted"}))
            self.assertFalse(m.preview_current(root, rev))
    def test_explicit_self_hosted_profile_required(self):
        for source,profiles in [('cogentia',None),('cogentia','../profiles.json'),
                                ('other','projects/cogentia/deploy/publication-profiles.json')]:
            with tempfile.TemporaryDirectory() as td:
                with self.assertRaisesRegex(ValueError,'invalid_living_book_source'):
                    m.reconcile(Path(td),source=source,profiles=profiles)
    def test_incomplete_candidate_not_accepted(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            self.assertIsNone(m.verified_result(root, "a"*40, "b"*40))

    def test_terminal_renderer_failures_share_bounded_repair_decision(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td)/'failure.json'; a,b,c = 'a'*40,'b'*40,'c'*40
            key = m.local_repair_key(a,b,adapter=m.__file__)
            self.assertEqual(m.local_failure_count(path,key),0)
            for i in range(1,3):
                r=m.local_failure_result(path,key,a,write_json=m.write_json,sync_dir=m.sync_dir)
                self.assertEqual(r['detail']['build_runs'],i)
                self.assertEqual(r['detail']['recovery_exhausted'],i==2)
            self.assertEqual(m.local_failure_count(path,key),2)
            self.assertEqual(m.local_failure_count(path,m.local_repair_key(c,b,adapter=m.__file__)),0)
            self.assertEqual(m.local_failure_count(path,m.local_repair_key(a,c,adapter=m.__file__)),0)
            other=Path(td)/'adapter.py'; other.write_text('fixed renderer')
            self.assertEqual(m.local_failure_count(path,m.local_repair_key(a,b,adapter=other)),0)

if __name__ == "__main__":
    unittest.main()
