import importlib.util
from pathlib import Path
import tempfile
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


if __name__ == '__main__':
    unittest.main()
