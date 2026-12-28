import base64
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import bootstrap
import workspace_update as update


class MobileUpdateTests(unittest.TestCase):
    target = "0.2.1-beta.17"

    def test_version_neutral_query(self):
        cmd = "vibe-anywhere-workspace-info"
        info = update.execute(cmd, lambda: True, None)
        self.assertEqual(info, {k: self.info[k] for k in ("current", "previous", "token")})
        for bad in (cmd + ":", cmd + ":1.2.3:" + info["token"], cmd + " extra",
                    "vibe-anywhere-workspace-upgrade", "vibe-anywhere-workspace-rollback:1.0.0"):
            self.assertIsNone(update.COMMAND.fullmatch(bad))
        with self.assertRaises(ValueError):
            update.execute(cmd, lambda: False, None)
        with patch.object(bootstrap, "read_record", return_value={"current": {"version": "1.0.0-preview.1"}}):
            self.assertEqual(update.execute(cmd, lambda: True, None)["current"], "1.0.0-preview.1")

    def test_rc_upgrade_order(self):
        versions = ["0.2.1-beta.28", "0.3.0-beta.999", "0.3.0-rc.2", "0.3.0-rc.10", "0.3.0"]
        for current, target in zip(versions, versions[1:]):
            self.assertLess(update.order(current), update.order(target))
        for invalid in ("0.3.0-rc.0", "0.3.0-rc.01", "0.3.0-rc", "0.3.0-rc.1 extra"):
            self.assertIsNone(update.COMMAND.fullmatch("vibe-anywhere-workspace-info:" + invalid))

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        for obj, name, value in [(bootstrap, "ROOT", self.root), (update, "__file__", str(self.root / "module.py"))]:
            patcher = patch.object(obj, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.record = {"current": dict(version="0.2.1-beta.16", port=18765, protocol=1, digest="1"*64),
                       "previous": dict(version="0.2.1-beta.15", port=18765, protocol=1, digest="2"*64)}
        bootstrap.record_path().write_text(json.dumps(self.record))
        self.info = update.execute("vibe-anywhere-workspace-info:" + self.target, lambda: True, None)
        self.command = "vibe-anywhere-workspace-upgrade:" + self.target + ":" + self.info["token"]

    def fixture(self):
        key = self.root / "test.pem"
        subprocess.run(["openssl", "genpkey", "-algorithm", "ED25519", "-out", key], check=True)
        pub = subprocess.check_output(["openssl", "pkey", "-in", key, "-pubout", "-outform", "DER"])
        encode = lambda data: base64.b64encode(data).decode()
        (self.root / "update.json").write_text(json.dumps(dict(publicKey=encode(pub[-32:]), repository="test/app")))
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr(f"remote-{self.target}/bootstrap.py", "from bootstrap import install")
            archive.writestr(f"remote-{self.target}/server.tar.gz", b"bundle")
        data = buffer.getvalue()
        meta = dict(repository="test/app", schema=1, version=self.target,
                    remote=dict(size=len(data), sha256=hashlib.sha256(data).hexdigest()))
        payload = json.dumps(meta).encode()
        message = self.root / "payload"
        message.write_bytes(payload)
        signature = subprocess.check_output(["openssl", "pkeyutl", "-sign", "-rawin", "-inkey", key, "-in", message])
        return json.dumps(dict(payload=encode(payload), signature=encode(signature))).encode() + b"\n", data

    def test_signed_transfer(self):
        self.check_signed_transfer()

    def test_signed_rc_transfer(self):
        self.target = "0.3.0-rc.1"
        info = update.execute("vibe-anywhere-workspace-info", lambda: True, None)
        self.assertNotIn("newer", info)
        self.command = "vibe-anywhere-workspace-upgrade:" + self.target + ":" + info["token"]
        self.check_signed_transfer()

    def check_signed_transfer(self):
        header, data = self.fixture()
        def install(source, expected, *, guard, target):
            guard(bootstrap.read_record())
            self.assertEqual(self.target, target)
            self.assertEqual(Path(source).read_bytes(), b"bundle")
            self.assertEqual(expected, hashlib.sha256(b"bundle").hexdigest())
        with patch.object(bootstrap, "install", side_effect=install) as installer:
            result = update.execute(self.command, lambda: True, io.BytesIO(header + data))
            self.assertTrue(result["ok"])
            installer.assert_called_once()

    def test_reject_tampering_truncation_wrong_target_and_revocation(self):
        header, data = self.fixture()
        damaged = json.loads(header)
        damaged["signature"] = base64.b64encode(bytes(64)).decode()
        with patch.object(bootstrap, "install") as installer:
            for packet, command in [
                (json.dumps(damaged).encode() + b"\n" + data, self.command),
                (header + data[:-1], self.command), (header + b"X" + data[1:], self.command),
                (header + data, self.command.replace(".17:", ".18:")),
                (header + data, self.command.replace(".17:", ".15:")),
                (b"x" * 20000, self.command),
            ]:
                with self.assertRaises((ValueError, subprocess.CalledProcessError)):
                    update.execute(command, lambda: True, io.BytesIO(packet))
            installer.assert_not_called()
        with self.assertRaises(ValueError):
            update.execute(self.command, lambda: False, io.BytesIO(header + data))

    def test_confirmation_tracks_both_versions_under_lock(self):
        cmd = "vibe-anywhere-workspace-rollback:0.2.1-beta.15:" + self.info["token"]
        with patch.object(bootstrap, "read_record", side_effect=[self.record, dict(self.record, previous=None)]):
            with self.assertRaisesRegex(ValueError, "stale"):
                update.execute(cmd, lambda: True, None)
        with self.assertRaisesRegex(ValueError, "stale"):
            update.execute(cmd, iter([True, False]).__next__, None)
        self.assertTrue(self.info["newer"])
        self.assertLess(update.order("0.2.1-beta.9"), update.order("0.2.1-beta.10"))
        self.assertLess(update.order(self.target), update.order("0.2.1"))
        self.assertIsNone(update.COMMAND.fullmatch(cmd + " extra"))
