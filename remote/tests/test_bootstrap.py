import hashlib
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import bootstrap


class InstallationTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.base = Path(folder.name)
        self.root = self.base / ".vibe-anywhere"
        self.unit = self.base / ".config/systemd/user/vibe-anywhere.service"
        self.commands = []
        self.active = False
        self.enabled = False
        for name, replacement in (
            ("ROOT", self.root), ("unit_path", lambda: self.unit),
            ("prerequisite_issues", lambda: []), ("available_port", lambda preferred=0: preferred or 18888),
            ("systemctl", self.systemctl), ("install_dependencies", self.prepare),
            ("smoke_test", lambda *args: None), ("verify_endpoint", lambda *args: self.active),
        ):
            patcher = patch.object(bootstrap, name, replacement)
            patcher.start()
            self.addCleanup(patcher.stop)

    def systemctl(self, *args, check=True):
        self.commands.append(args)
        action = args[0]
        returncode = 0
        if action == "enable":
            self.enabled = True
        elif action == "disable":
            self.enabled = False
        elif action in ("start", "restart"):
            self.active = True
        elif action == "stop":
            self.active = False
        elif action == "is-active":
            returncode = 0 if self.active else 3
        elif action == "is-enabled":
            returncode = 0 if self.enabled else 1
        return subprocess.CompletedProcess(args, returncode, stdout="", stderr="")

    def prepare(self, release):
        executable = release / ".venv/bin/python"
        executable.parent.mkdir(parents=True)
        executable.touch()

    def archive(self, version, extra=None):
        archive = self.base / (version + ".tar.gz")
        files = {
            "server.py": b"", "worker.py": b"", "conversation.py": b"", "requirements.lock": b"",
            "static/index.html": b"", "static/app.js": b"", "static/style.css": b"",
            "node_modules/@xterm/xterm/lib/xterm.js": b"", "node_modules/@xterm/addon-fit/lib/addon-fit.js": b"",
            "node_modules/marked/lib/marked.umd.js": b"", "node_modules/dompurify/dist/purify.min.js": b"",
            "node_modules/katex/dist/katex.min.js": b"", "mermaid-12.4.1.min.js.gz": b"",
            "wheelhouse/dependency.whl": b"",
            "manifest.json": json.dumps({"version": version, "protocol": 1}).encode(),
        }
        files.update(extra or {})
        with tarfile.open(archive, "w:gz") as out:
            for name, contents in files.items():
                entry = tarfile.TarInfo(name)
                entry.size = len(contents)
                out.addfile(entry, io.BytesIO(contents))
        return str(archive), hashlib.sha256(archive.read_bytes()).hexdigest()

    def test_install_idempotent_and_rolls_back(self):
        first = self.archive("0.1.0")
        self.assertTrue(bootstrap.install(*first, b"first bootstrap")["healthy"])
        before = self.unit.read_bytes()
        self.assertEqual(bootstrap.install(*first, b"unchanged")["version"], "0.1.0")
        self.assertEqual(sum(command[0] == "restart" for command in self.commands), 1)
        self.assertEqual((self.root / "bin/bootstrap.py").read_bytes(), b"first bootstrap")
        self.assertEqual((self.root / "bin/vibe-anywhere").readlink(), Path("bootstrap.py"))
        artifact = self.root / "state/test-artifact"
        artifact.write_bytes(b"preserve")
        self.assertEqual(bootstrap.install(*self.archive("0.1.1"), b"second")["version"], "0.1.1")
        self.assertEqual(bootstrap.rollback()["version"], "0.1.0")
        self.assertEqual(self.unit.read_bytes(), before)
        self.assertEqual(artifact.read_bytes(), b"preserve")

    def test_failed_upgrade_preserves_running_version_and_entrypoint(self):
        bootstrap.install(*self.archive("0.1.0"), b"original bootstrap")
        record = bootstrap.read_record()

        def wait(entry, state):
            if entry["version"] == "0.1.1":
                raise bootstrap.InstallError("unhealthy")
            self.assertTrue(self.active)

        with patch.object(bootstrap, "wait_healthy", wait):
            with self.assertRaisesRegex(bootstrap.InstallError, "unhealthy"):
                bootstrap.install(*self.archive("0.1.1"), b"broken bootstrap")
        self.assertEqual(bootstrap.read_record(), record)
        self.assertTrue(self.active)
        self.assertEqual(self.root.joinpath("bin/bootstrap.py").read_bytes(), b"original bootstrap")
        self.assertEqual(self.unit.read_bytes(), bootstrap.unit_contents(record["current"]))
        self.assertEqual(self.root.joinpath("current").readlink(), Path("releases") / bootstrap.release_name(record["current"]))

    def test_foreign_unit_is_never_replaced(self):
        self.unit.parent.mkdir(parents=True)
        self.unit.write_text("User-owned unit")
        with self.assertRaisesRegex(bootstrap.InstallError, "同名"):
            bootstrap.install(*self.archive("0.1.0"), b"local bootstrap")
        self.assertEqual(self.unit.read_text(), "User-owned unit")
        self.assertIsNone(bootstrap.read_record())
        self.assertFalse((self.root / "bin/bootstrap.py").exists())
        self.assertFalse((self.root / "bin/vibe-anywhere").is_symlink())

    def test_incomplete_release_is_recreated(self):
        archive = self.archive("0.1.0")
        entry = {"version": "0.1.0", "digest": archive[1]}
        stale = self.root / "releases" / bootstrap.release_name(entry)
        stale.mkdir(mode=0o700, parents=True)
        stale.parent.chmod(0o700)
        stale.parent.parent.chmod(0o700)
        (stale / "stale").touch()
        self.assertTrue(bootstrap.install(*archive, b"bootstrap")["healthy"])
        self.assertFalse((stale / "stale").exists())
        self.assertTrue((stale / ".ready").is_file())

    def test_cached_release_linked_to_current_is_rebuilt_before_switch(self):
        bootstrap.install(*self.archive("0.1.0"), b"original")
        archive = self.archive("0.1.1")
        release = self.root / "releases" / bootstrap.release_name({"version": "0.1.1", "digest": archive[1]})
        exe = release / ".venv/bin/python"
        exe.parent.mkdir(parents=True)
        exe.symlink_to("python3")
        (exe.parent / "python3").symlink_to(self.root / "current/.venv/bin/python")
        (release / ".ready").write_text(archive[1])
        self.assertTrue(exe.is_file())
        self.assertFalse(bootstrap.stable_interpreter(release))
        self.assertTrue(bootstrap.install(*archive, b"updated")["healthy"])
        self.assertTrue(bootstrap.stable_interpreter(release))
        self.assertTrue(exe.is_file())

    def test_invalid_archives_leave_no_service(self):
        source, _ = self.archive("0.1.0")
        with self.assertRaisesRegex(bootstrap.InstallError, "SHA-256"):
            bootstrap.install(source, "a" * 64, b"bootstrap")
        unsafe = self.archive("0.1.0", {"../outside": b"ignored"})
        with self.assertRaisesRegex(bootstrap.InstallError, "不受支持"):
            bootstrap.install(*unsafe, b"bootstrap")
        self.assertFalse(self.unit.exists())
        self.assertIsNone(bootstrap.read_record())

    def test_install_provisions_python_when_no_interpreter_is_suitable(self):
        with patch.object(bootstrap, "suitable_python", return_value=None), \
                patch.object(bootstrap, "python_download_available", return_value=True), \
                patch.object(bootstrap, "provision_python", return_value="/managed/python") as provision:
            self.assertTrue(bootstrap.install(*self.archive("0.1.0"), b"bootstrap")["healthy"])
        provision.assert_called_once_with()

    def test_session_is_short_lived_and_does_not_return_long_term_key(self):
        bootstrap.install(*self.archive("0.1.0"), b"bootstrap")
        secret = self.root / "state/access-key"
        secret.write_text("private-development-fixture-key" * 2)
        secret.chmod(0o600)
        challenge = "7" * 32
        data = bootstrap.session(challenge)
        expiry, signature = data["cookie"]["value"].split(".")
        self.assertEqual(signature, bootstrap.digest(secret.read_bytes(), expiry))
        self.assertEqual(data["proof"], bootstrap.prove(secret.read_bytes(), challenge))
        self.assertNotIn(secret.read_text(), json.dumps(data))


class PythonProvisionTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.base = Path(folder.name)
        self.root = self.base / ".vibe-anywhere"

    def standalone_archive(self, script):
        archive = self.base / "python.tar.gz"
        with tarfile.open(archive, "w:gz") as out:
            launcher = tarfile.TarInfo("python/bin/python3.12")
            launcher.mode = 0o755
            launcher.size = len(script)
            out.addfile(launcher, io.BytesIO(script))
            link = tarfile.TarInfo("python/bin/python")
            link.type = tarfile.SYMTYPE
            link.linkname = "python3.12"
            out.addfile(link)
            module = tarfile.TarInfo("python/lib/python3.12/os.py")
            module.mode = 0o644
            module.size = 1
            out.addfile(module, io.BytesIO(b"x"))
        return archive, hashlib.sha256(archive.read_bytes()).hexdigest()

    def test_provision_installs_pinned_standalone_python_once(self):
        script = b'#!/bin/sh\ncase "$3" in *print*) printf "3 12 cpython\\n\\n" ;; esac\nexit 0\n'
        archive, digest = self.standalone_archive(script)
        with patch.object(bootstrap, "ROOT", self.root), \
                patch.object(bootstrap.platform, "system", return_value="Linux"), \
                patch.object(bootstrap.platform, "machine", return_value="x86_64"), \
                patch.dict(bootstrap.PYTHON_RELEASE, {"x86_64": (archive.as_uri(), digest)}, clear=True):
            path = bootstrap.provision_python()
            self.assertEqual(Path(path), self.root / "python/bin/python3.12")
            self.assertTrue(os.access(path, os.X_OK))
            self.assertEqual((self.root / "python/bin/python").resolve(), Path(path).resolve())
            self.assertEqual(stat.S_IMODE((self.root / "python/lib/python3.12/os.py").stat().st_mode), 0o600)
            self.assertEqual(bootstrap.managed_python(), path)
            self.assertEqual(bootstrap.provision_python(), path)

    def test_provision_rejects_archive_with_wrong_digest(self):
        archive, _ = self.standalone_archive(b"#!/bin/sh\nexit 0\n")
        with patch.object(bootstrap, "ROOT", self.root), \
                patch.object(bootstrap.platform, "system", return_value="Linux"), \
                patch.object(bootstrap.platform, "machine", return_value="x86_64"), \
                patch.dict(bootstrap.PYTHON_RELEASE, {"x86_64": (archive.as_uri(), "0" * 64)}, clear=True):
            with self.assertRaisesRegex(bootstrap.InstallError, "SHA-256"):
                bootstrap.provision_python()
        self.assertFalse((self.root / "python").exists())

    def test_extract_python_rejects_escaping_links(self):
        archive = self.base / "evil.tar.gz"
        with tarfile.open(archive, "w:gz") as out:
            link = tarfile.TarInfo("python/bin/evil")
            link.type = tarfile.SYMTYPE
            link.linkname = "../../../outside"
            out.addfile(link)
        with self.assertRaisesRegex(bootstrap.InstallError, "不安全的链接"):
            bootstrap.extract_python(archive, self.base / "unpacked")

    def test_python_issues_reports_version_and_missing_modules(self):
        old = self.base / "old-python"
        old.write_text('#!/bin/sh\nprintf "3 9 cpython\\nvenv\\n"\n')
        old.chmod(0o700)
        self.assertEqual(bootstrap.python_issues(str(old)), [
            "远端需要 CPython 3.10–3.14。", "远端 Python 缺少 venv 模块。"])
        good = self.base / "good-python"
        good.write_text('#!/bin/sh\nprintf "3 12 cpython\\n\\n"\n')
        good.chmod(0o700)
        self.assertEqual(bootstrap.python_issues(str(good)), [])

    def test_python_range_and_implementation(self):
        for minor in (9, 10, 11, 12, 13, 14, 15):
            for runtime in ("cpython", "pypy"):
                probe = self.base / "probe"
                probe.write_text(f'#!/bin/sh\necho "3 {minor} {runtime}"\n')
                probe.chmod(0o700)
                supported = 10 <= minor <= 14 and runtime == "cpython"
                with self.subTest(minor=minor, runtime=runtime):
                    self.assertEqual(not bootstrap.python_issues(str(probe)), supported)

    def test_candidate_selection_skips_broken_interpreters_and_duplicates(self):
        bad, good = self.base / "python3", self.base / "python3.11"
        alias = self.base / "python3.9"
        for path in (bad, good):
            path.touch(mode=0o700)
        alias.symlink_to(bad)
        with patch.object(bootstrap, "python_candidates", return_value=[None, bad, alias, good]), \
                patch.object(bootstrap, "python_suitable", side_effect=[False, True]) as check:
            self.assertEqual(bootstrap.suitable_python(), good)
            self.assertEqual(check.call_count, 2)

    def test_status_marks_when_python_can_be_provisioned(self):
        with patch.object(bootstrap, "prerequisite_issues", return_value=[
                "远端需要 CPython 3.10–3.14。", "远端 Python 缺少 venv 模块。"]), \
                patch.object(bootstrap.platform, "system", return_value="Linux"), \
                patch.object(bootstrap.platform, "machine", return_value="x86_64"):
            report = bootstrap.status(None)
        self.assertFalse(report["canInstall"])
        self.assertTrue(report["canProvidePython"])
        with patch.object(bootstrap, "prerequisite_issues", return_value=["远端缺少 tmux。"]), \
                patch.object(bootstrap.platform, "system", return_value="Linux"), \
                patch.object(bootstrap.platform, "machine", return_value="x86_64"):
            self.assertFalse(bootstrap.status(None)["canProvidePython"])


if __name__ == "__main__":
    unittest.main()
