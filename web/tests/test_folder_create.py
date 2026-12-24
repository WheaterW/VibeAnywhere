from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import worker


class FolderCreateTests(unittest.TestCase):
    def test_create_leaf_in_selected_directory_without_overwriting(self):
        with tempfile.TemporaryDirectory() as root:
            parent = Path(root).resolve() / "现有目录"
            parent.mkdir()
            args = {"path": str(parent), "name": "实验记录"}
            target = parent / args["name"]
            with ThreadPoolExecutor(max_workers=2) as threads:
                outcomes = list(threads.map(worker.create_folder, (args, args)))
            self.assertIn({"path": str(target)}, outcomes)
            self.assertIn({"conflict": True}, outcomes)
            self.assertTrue(target.is_dir())
            self.assertFalse((parent.parent / args["name"]).exists())

            existing = parent / "同名文件"
            existing.write_text("keep")
            self.assertEqual(worker.create_folder({**args, "name": existing.name}), {"conflict": True})
            self.assertEqual(existing.read_text(), "keep")

    def test_create_rejects_unsafe_names_and_missing_parent(self):
        with tempfile.TemporaryDirectory() as root:
            for name in ("", "..", "../escape", "a/b", "a\\b", "a\nb", "a\x7fb", "图" * 86):
                with self.subTest(name=name), self.assertRaises(ValueError):
                    worker.create_folder({"path": root, "name": name})
            with self.assertRaises(FileNotFoundError):
                worker.create_folder({"path": str(Path(root) / "missing"), "name": "leaf"})
            self.assertEqual(list(Path(root).iterdir()), [])
