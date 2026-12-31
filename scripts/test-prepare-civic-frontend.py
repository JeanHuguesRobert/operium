import importlib.util
from pathlib import Path
import tempfile
import subprocess
from unittest.mock import patch
import unittest

spec = importlib.util.spec_from_file_location('prepare', Path(__file__).parent / 'ops/prepare-civic-frontend.py')
prepare = importlib.util.module_from_spec(spec); spec.loader.exec_module(prepare)


class ProjectionTest(unittest.TestCase):
    def fixture(self, root):
        (root / 'assets').mkdir(parents=True)
        (root / 'images').mkdir()
        (root / 'docs').mkdir()
        (root / 'docs/private.md').write_text('not a shared frontend file')
        (root / 'index.html').write_text('<script src="/assets/index-test.js"></script>')
        (root / 'assets/index-test.js').write_text('export {}')
        for name in prepare.IMAGES:
            (root / 'images' / name).write_text('test')

    def test_only_shared_frontend_projection(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / 'source'; self.fixture(root)
            dest = Path(directory) / 'target'
            manifest = prepare.project_frontend(root, dest)
            self.assertEqual(set(manifest), {'index.html', 'assets/index-test.js',
                                            'images/favicon.svg', 'images/og-image.png'})
            self.assertFalse((dest / 'docs').exists())

    def test_refuse_source_map_and_missing_asset(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / 'source'; self.fixture(root)
            (root / 'assets/index-test.js.map').write_text('source')
            with self.assertRaisesRegex(ValueError, 'unexpected_frontend_asset'):
                prepare.project_frontend(root, Path(directory) / 'target')
            (root / 'assets/index-test.js.map').unlink()
            (root / 'assets/index-test.js').unlink()
            with self.assertRaisesRegex(ValueError, 'missing_referenced_asset'):
                prepare.project_frontend(root, Path(directory) / 'target')


    def test_only_exact_non_input_delta_avoids_build(self):
        a, b = 'a' * 40, 'b' * 40
        self.assertTrue(prepare.frontend_current(None, a, a))
        for name, expected in [('apps/platform/docs/LEPP_DATA_MIGRATION_STRATEGY.md', True),
                               ('apps/platform/fracta/civic-platform-server.mjs', True),
                               ('apps/platform/scripts/civic-instance-api.test.mjs', True),
                               ('apps/platform/public/docs/civic-public-participation-v1.md', False)]:
            with patch.object(prepare, 'run', side_effect=[None, subprocess.CompletedProcess([], 0, (name+'\0').encode())]):
                self.assertEqual(prepare.frontend_current(None, a, b), expected)


if __name__ == '__main__':
    unittest.main()
