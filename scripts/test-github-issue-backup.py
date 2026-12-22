import importlib.util
import pathlib
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('backup', pathlib.Path(__file__).parent / 'ops/github-issue-backup.py')
b = importlib.util.module_from_spec(spec)
spec.loader.exec_module(b)


class IssueBackupTests(unittest.TestCase):
    def test_paginated_json(self):
        self.assertEqual(b.decode_pages('[1,2]\n[3]'), [1,2,3])
        with self.assertRaises(ValueError):
            b.decode_pages('[1]{}')

    def test_capture_preserves_prior_version_and_verifies_offline(self):
        issue = {'id': 1, 'number': 1, 'url': 'issue/1', 'state': 'open', 'comments': 1}
        comment = {'id': 2, 'issue_url': 'issue/1', 'body': 'original'}
        pr = {'id': 3, 'number': 2, 'url': 'issue/2', 'pull_request': {}, 'comments': 1}
        pr_comment = {'id': 4, 'issue_url': 'issue/2', 'body': 'PR only'}
        def read(url):
            return [comment, pr_comment] if '/comments?' in url else [issue, pr]
        with tempfile.TemporaryDirectory() as d, patch.object(b.shutil, 'disk_usage') as disk:
            disk.return_value.free = 10 * 1024**3
            root = pathlib.Path(d)
            first = b.capture(root, 'fixture/repo', read)
            b.capture(root, 'fixture/repo', read)
            self.assertEqual(len(list((root / 'objects').iterdir())), 1)
            comment['body'] = 'edited'
            b.capture(root, 'fixture/repo', read)
            self.assertEqual(len(list((root / 'objects').iterdir())), 2)
            sweep = b.put(root, 'refs', {'schema': 'cop.github-issue-backup-sweep/v1', 'repositories': [first], 'errors': []})
            self.assertEqual(b.verify(root, sweep)['comments'], 1)
            m = b.read_verified(root, 'refs', first['manifest'])
            h = m['issues'][0]['sha256']
            self.assertEqual(b.read_verified(root, 'objects', h)['comments'][0]['body'], 'original')
            (root / 'objects' / (h + '.json.gz')).write_bytes(b'corrupt')
            with self.assertRaises((ValueError, OSError)):
                b.verify(root, sweep)

    def test_missing_and_duplicate_comments_are_rejected(self):
        i = {'id': 1, 'number': 1, 'url': 'issue/1', 'state': 'open', 'comments': 1}
        c = {'id': 2, 'issue_url': 'issue/1'}
        for comments in ([], [c,c], [{'id':3,'issue_url':'unknown'}]):
            with self.assertRaises(ValueError):
                b.validate_and_group([i], comments)


if __name__ == '__main__':
    unittest.main()
