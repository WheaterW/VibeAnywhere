import importlib.util
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import worker

HAS_AIOHTTP = importlib.util.find_spec("aiohttp") is not None
if HAS_AIOHTTP:
    import aiohttp.web as web
    import server


class ResolvePathTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.home = self.root
        self.project = self.root / "project"
        target = self.project / "docs/reports/20261220_recovery_v73/1545/README.md"
        target.parent.mkdir(parents=True)
        target.write_text("# Report\n", encoding="utf-8")
        self.target = target
        self.root_readme = self.project / "README.md"
        self.root_readme.write_text("# Root\n", encoding="utf-8")
        patcher = patch.object(worker, "HOME", self.home)
        patcher.start()
        self.addCleanup(patcher.stop)

    def resolve(self, query, cwd=None, directory=None):
        return worker.resolve_path({"path": query, "cwd": str(cwd) if cwd else None,
                                    "directory": str(directory) if directory else None})

    def paths(self, result):
        return [entry["path"] for entry in result["matches"]]

    def test_relative_path_resolves_against_current_directory(self):
        result = self.resolve("docs/reports/20261220_recovery_v73/1545/README.md", cwd=self.project)
        self.assertTrue(result["exact"])
        self.assertIsNone(result["directory"])
        self.assertEqual(self.paths(result), [str(self.target)])
        self.assertEqual(result["matches"][0]["relative"],
                         "docs/reports/20261220_recovery_v73/1545/README.md")
        self.assertFalse(result["truncated"])

    def test_directory_wins_over_cwd_for_relative_exact_paths(self):
        browser = self.root / "browser"
        browser.mkdir()
        (browser / "README.md").write_text("browser\n", encoding="utf-8")
        result = self.resolve("README.md", cwd=self.project, directory=browser)
        self.assertTrue(result["exact"])
        self.assertEqual(self.paths(result), [str(browser / "README.md")])
        self.assertEqual(result["matches"][0]["relative"], "README.md")

    def test_absolute_tilde_quoted_and_file_uri_paths_are_exact(self):
        for query in (str(self.target), str(self.target).replace(str(self.project), "~/project", 1),
                      f"`{self.target}`", self.target.as_uri()):
            with self.subTest(query=query):
                result = self.resolve(query, cwd=self.home)
                self.assertTrue(result["exact"])
                self.assertEqual(self.paths(result), [str(self.target)])
        home_result = self.resolve("~", cwd=self.project)
        self.assertTrue(home_result["exact"])
        self.assertEqual(home_result["directory"], str(self.home))
        # The file sidebar passes scope paths such as "~" before a directory is chosen.
        relative_home = self.resolve("project/docs/reports/20261220_recovery_v73/1545/README.md", cwd="~")
        self.assertTrue(relative_home["exact"])
        self.assertEqual(self.paths(relative_home), [str(self.target)])
        self.assertEqual(relative_home["matches"][0]["relative"],
                         "project/docs/reports/20261220_recovery_v73/1545/README.md")

    def test_exact_directory_is_returned_for_navigation(self):
        result = self.resolve("docs/reports", cwd=self.project)
        self.assertTrue(result["exact"])
        self.assertEqual(result["directory"], str(self.project / "docs/reports"))
        self.assertEqual(result["matches"], [])

    def test_fuzzy_match_skips_missing_leading_and_middle_directories(self):
        result = self.resolve("reports/20261220_recovery_v73/1545/README.md", cwd=self.project)
        self.assertFalse(result["exact"])
        self.assertEqual(self.paths(result), [str(self.target)])
        self.assertEqual(result["matches"][0]["relative"],
                         "docs/reports/20261220_recovery_v73/1545/README.md")

        mixed = self.resolve("docs/1545/readme.md", cwd=self.project)
        self.assertFalse(mixed["exact"])
        self.assertIn(str(self.target), self.paths(mixed))

    def test_fuzzy_absolute_path_with_skipped_directory_finds_file(self):
        query = str(self.project / "docs/reports/1545/README.md")
        result = self.resolve(query)
        self.assertFalse(result["exact"])
        self.assertEqual(self.paths(result), [str(self.target)])
        self.assertEqual(result["matches"][0]["relative"], "")

    def test_hidden_and_dependency_directories_are_skipped_unless_requested(self):
        for relative in (".hidden/secret.md", "node_modules/pkg/secret.md", "pkg/__pycache__/secret.md"):
            path = self.project / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("secret\n", encoding="utf-8")
        self.assertEqual(self.resolve("secret.md", cwd=self.project)["matches"], [])
        hidden = self.resolve(".hidden/secret.md", cwd=self.project)
        self.assertTrue(hidden["exact"])
        self.assertEqual(self.paths(hidden), [str(self.project / ".hidden/secret.md")])

    def test_multiple_matches_are_ordered_and_labelled(self):
        for name in ("a", "b"):
            path = self.project / name / "notes/target.md"
            path.parent.mkdir(parents=True)
            path.write_text(name, encoding="utf-8")
        result = self.resolve("notes/target.md", cwd=self.project)
        self.assertFalse(result["exact"])
        self.assertEqual(self.paths(result), [str(self.project / "a/notes/target.md"),
                                              str(self.project / "b/notes/target.md")])
        self.assertEqual([entry["relative"] for entry in result["matches"]],
                         ["a/notes/target.md", "b/notes/target.md"])

    def test_basename_fuzzy_search_and_relative_ties(self):
        nested = self.project / "deep/only.md"
        nested.parent.mkdir(parents=True)
        nested.write_text("nested\n", encoding="utf-8")
        result = self.resolve("only.md", cwd=self.project)
        self.assertFalse(result["exact"])
        self.assertEqual(self.paths(result), [str(nested)])

    def test_limit_marks_results_truncated(self):
        for index in range(4):
            path = self.project / f"dir{index}/many.md"
            path.parent.mkdir(parents=True)
            path.write_text("x", encoding="utf-8")
        with patch.object(worker, "RESOLVE_MATCH_LIMIT", 2):
            result = self.resolve("many.md", cwd=self.project)
        self.assertEqual(len(result["matches"]), 2)
        self.assertTrue(result["truncated"])

    def test_invalid_queries_are_rejected(self):
        for query in ("", "   ", "a\x00b", "x" * 4097):
            with self.subTest(query=query), self.assertRaises(ValueError):
                worker.resolve_path({"path": query})
        with self.assertRaises(ValueError):
            worker.resolve_path({"path": 5})


@unittest.skipUnless(HAS_AIOHTTP, "requires server dependencies")
class ResolvePathRouteTests(unittest.IsolatedAsyncioTestCase):
    async def test_forwards_resolution_arguments(self):
        request = SimpleNamespace(query={"path": "docs/README.md", "cwd": "/project",
                                         "directory": "/project/docs"}, method="GET")
        result = {"exact": True, "directory": None, "truncated": False,
                  "matches": [{"path": "/project/docs/README.md", "name": "README.md", "relative": "docs/README.md"}]}
        with patch.object(server, "work", new=AsyncMock(return_value=result)) as work:
            response = await server.resolve_path(request)
        self.assertEqual(json.loads(response.body), result)
        work.assert_awaited_once_with("local", "resolve-path",
                                      {"path": "docs/README.md", "cwd": "/project", "directory": "/project/docs"})

    async def test_invalid_arguments_are_rejected(self):
        for query in ({"path": ""}, {"path": "a\x00b"}, {"path": "x" * 4097}, {"path": "ok", "cwd": "y" * 4097}):
            request = SimpleNamespace(query=query, method="GET")
            with self.subTest(query=query), self.assertRaises(web.HTTPBadRequest):
                await server.resolve_path(request)


if __name__ == "__main__":
    unittest.main()
