import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import worker


class FolderArchiveTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.folder = self.root / "实验 结果"
        self.folder.mkdir()
        self.enterContext(patch.object(worker, "STATE", self.root / "state"))

    def archive(self, *paths):
        return worker.file_actions({"action": "archive", "paths": [str(p) for p in paths]})

    def test_folder_rename_and_confirmed_delete(self):
        other = self.root / "other"
        other.mkdir()
        child = self.folder / "child"
        child.mkdir()
        (child / ".hidden").write_text("ok")
        (child / "link").symlink_to(other)
        operation = {"action": "rename", "paths": [str(self.folder)], "folder": True}
        for name in ("other", "..", "../other", "", "x/y"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                worker.file_actions(dict(operation, name=name))
        renamed = self.root / "新目录.v2"
        self.assertEqual(worker.file_actions(dict(operation, name=renamed.name)), {"path": str(renamed)})
        self.assertEqual((renamed / "child/.hidden").read_text(), "ok")
        operation.update(action="delete", paths=[str(renamed)])
        with self.assertRaises(ValueError):
            worker.file_actions(operation)
        self.assertTrue(worker.file_actions(dict(operation, folder=False, confirmed=True))["failures"])
        self.assertTrue(renamed.exists())
        self.assertEqual(worker.file_actions(dict(operation, confirmed=True))["deleted"], [str(renamed)])
        self.assertFalse(renamed.exists())
        self.assertTrue(other.exists())

    def test_folder_mutations_reject_ambiguous_targets(self):
        link = self.root / "link"
        link.symlink_to(self.folder)
        (self.folder / "child").mkdir()
        self.enterContext(patch.object(worker, "HOME", self.root / "home"))
        self.enterContext(patch.object(worker.shutil, "rmtree", side_effect=AssertionError("unexpected deletion")))
        for path in ("/", "/usr", link, link / "child", self.folder / "..", worker.STATE, worker.HOME):
            with self.subTest(path=path), self.assertRaises(ValueError):
                worker.file_actions(dict(action="delete", paths=[str(path)], folder=True, confirmed=True))
        with self.assertRaises(ValueError):
            worker.file_actions(dict(action="delete", paths=[str(self.folder)] * 2, folder=True, confirmed=True))
        self.assertTrue((self.folder / "child").exists())

    def test_nested_empty_hidden_and_special(self):
        folder = self.folder
        (folder / "空目录").mkdir()
        (folder / ".hidden").write_bytes(b"")
        nested = folder / "第 1 轮"
        nested.mkdir()
        report = nested / "小结.html"
        report.write_text("结果")
        (nested / "loop").symlink_to(folder)
        (self.root / "outside").write_text("outside")
        (nested / "link").symlink_to(self.root / "outside")
        os.mkfifo(folder / "pipe")
        result = self.archive(folder)
        self.assertEqual(Path(result["path"]).name, "实验 结果.zip")
        self.assertEqual((result["files"], result["skipped"]), (2, 3))
        with zipfile.ZipFile(result["path"]) as z:
            self.assertCountEqual(z.namelist(), ["实验 结果/" + key for key in
                ["", ".hidden", "空目录/", "第 1 轮/", "第 1 轮/小结.html"]])
            self.assertEqual(z.read("实验 结果/第 1 轮/小结.html"), "结果".encode())
            self.assertIsNone(z.testzip())

    def test_rejects_root_and_direct_links_and_removes_failed_staging(self):
        link = self.root / "link"
        link.symlink_to(self.folder)
        for path in ("/", link, self.folder / ".."):
            with self.subTest(path=path), self.assertRaises(ValueError):
                self.archive(path)
        with (self.folder / "sparse").open("wb") as f:
            f.truncate(1024**3 + 1)
        with self.assertRaisesRegex(ValueError, "1 GiB"):
            self.archive(self.folder)
        self.assertEqual(list((worker.STATE / "file-archives").iterdir()), [])

    def test_empty_folder_expiry_and_no_self_inclusion(self):
        old = Path(self.archive(self.folder)["path"])
        with zipfile.ZipFile(old) as z:
            self.assertEqual(z.namelist(), ["实验 结果/"])
        os.utime(old.parent, (1, 1))
        result = self.archive(self.root)
        self.assertFalse(old.exists())
        self.assertEqual(result["skipped"], 1)
        with zipfile.ZipFile(result["path"]) as z:
            self.assertFalse(any("file-archives" in key for key in z.namelist()))

    def test_multi_select_and_nested_selection(self):
        files = [self.folder / name for name in ["a.txt", "b.txt"]]
        for p in files:
            p.write_text(p.name)
        with zipfile.ZipFile(self.archive(*files)["path"]) as z:
            self.assertCountEqual(z.namelist(), ["a.txt", "b.txt"])
        with zipfile.ZipFile(self.archive(self.folder, *files)["path"]) as z:
            self.assertCountEqual(z.namelist(), ["实验 结果/", "实验 结果/a.txt", "实验 结果/b.txt"])

    def test_html_is_utf8_source_with_normal_preview_limits(self):
        for suffix in (".HTML", ".htm"):
            page = self.folder / ("报告" + suffix)
            page.write_text("<h1>报告</h1>", encoding="utf-8-sig")
            result = worker.preview_file({"path": str(page)})
            self.assertEqual((result["kind"], result["text"]), ("html", "<h1>报告</h1>"))
            for data in [b"a\0b", b"\xff"]:
                page.write_bytes(data)
                self.assertEqual(worker.preview_file({"path": str(page)})["kind"], "unavailable")

    def test_large_html_stream_and_browser_fallback(self):
        mib = 1024**2
        for suffix in (".HTML", ".htm"):
            page = self.folder / ("报告 +" + suffix)
            page.write_bytes(b"<h1>ok</h1>" + b" " * (8 * mib))
            args = {"path": str(page)}
            self.assertTrue(worker.preview_file(args)["text"].startswith("<h1>ok</h1>"))
            for size in (page.stat().st_size, 32 * mib, 32 * mib + 1):
                with page.open("r+b") as stream:
                    stream.truncate(size)
                result = worker.preview_file({**args, "stream_html": True})
                self.assertNotIn("text", result)
                if size <= 32 * mib:
                    self.assertEqual((result["kind"], result["streamed"], result["size"]), ("html", True, size))
                    self.assertEqual(result["revision"], worker.file_revision(page.stat()))
                else:
                    self.assertEqual(result["kind"], "unavailable")
                    self.assertTrue(result["large_html"])
        for name, limit in (("a.txt", 2), ("a.md", 2), ("a.js", 8), ("a.mjs", 8)):
            other = self.folder / name
            with other.open("wb") as stream:
                stream.truncate(limit * mib + 1)
            result = worker.preview_file({"path": str(other), "stream_html": True})
            self.assertEqual(result["kind"], "unavailable")
            self.assertNotIn("large_html", result)
