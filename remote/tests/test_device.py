import contextlib
import io
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import device


class DeviceTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        base = Path(folder.name)
        self.root = base / ".vibe-anywhere"
        self.state = self.root / "state"
        self.state.mkdir(parents=True)
        self.keys = base / ".ssh/authorized_keys"
        self.keys.parent.mkdir()
        self.original = b"# unrelated SSH key\nssh-ed25519 aGVsbG8= existing\n"
        self.keys.write_bytes(self.original)
        for name, value in (("ROOT", self.root), ("STATE", self.state), ("key_list", lambda: self.keys)):
            patcher = patch.object(device, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_add_and_revoke_exact_device_entry(self):
        item = device.add("phone", "mock-phone-key", "SHA256:example")
        self.assertEqual(set(item), {"id", "fingerprint", "name", "created"})
        self.assertEqual(device.add("same phone", "mock-phone-key", "SHA256:example"), item)
        authorized = self.keys.read_bytes()
        self.assertTrue(authorized.startswith(self.original))
        self.assertIn(b'restrict,command="', authorized)
        self.assertIn(b"/current/.venv/bin/python", authorized)
        self.assertIn(b"/current/device.py command " + item["id"].encode(), authorized)
        self.assertEqual(len(device.active_devices()), 1)
        device.revoke(item["id"])
        self.assertFalse(device.active_record(item["id"]).exists())
        self.assertEqual(self.keys.read_bytes(), self.original)
        device.revoke(item["id"])
        reintroduced = device.add("phone", "mock-phone-key", "SHA256:example")
        self.assertNotEqual(reintroduced["id"], item["id"])

    def test_repairing_detects_conflicting_grant_in_either_order(self):
        item = device.add("phone", "phone-key", "SHA256:example")
        valid = self.keys.read_bytes()
        plain = b"ecdsa-sha2-nistp256 phone-key phone\n"
        for data in (plain + valid, valid + plain, valid + valid):
            with self.subTest(data=data):
                self.keys.write_bytes(data)
                with self.assertRaisesRegex(ValueError, "其他 SSH"):
                    device.add("phone", "phone-key", "SHA256:example")
                self.assertEqual(self.keys.read_bytes(), data)
        self.keys.write_bytes(b"  # disabled " + plain + valid)
        self.assertEqual(device.add("phone", "phone-key", "SHA256:example"), item)

    def test_managed_jump_grant_restored_after_target_key_migration(self):
        old = device.add("phone", "jump-key", "SHA256:old")
        target = device.add("phone-target", "target-key", "SHA256:new")
        device.revoke(old["id"])
        # The directory service rewrites its block before the local Vibe grant.
        sync = b"# managed\necdsa-sha2-nistp256 jump-key\n# end\n"
        self.keys.write_bytes(sync + self.keys.read_bytes())
        self.assertEqual(device.add("phone-target", "target-key", "SHA256:new"), target)
        grants = [line for line in self.keys.read_bytes().splitlines() if b"target-key" in line.split()]
        self.assertEqual(grants, [device.encoded_line(target["id"], "target-key")])
        device.revoke(target["id"])
        self.assertEqual(self.keys.read_bytes(), sync + self.original)

    def test_reject_already_unrestricted_key(self):
        with self.assertRaisesRegex(ValueError, "其他 SSH"):
            device.add("phone", "aGVsbG8=", "SHA256:example")
        self.assertEqual(self.keys.read_bytes(), self.original)
        self.assertEqual(device.active_devices(), [])

    def test_allow_only_fixed_commands_and_sign_login(self):
        item = device.add("phone", "device-key", "SHA256:example")
        identity = item["id"]
        for command in ("agent-session-open", "agent-session-http", "agent-session-update-info",
                        "vibe-anywhere-open; unexpected", f"vibe-anywhere-open {'a' * 32}"):
            with self.subTest(command=command), patch.dict(device.os.environ, {"SSH_ORIGINAL_COMMAND": command}):
                with self.assertRaisesRegex(ValueError, "仅供"):
                    device.device_command(identity)
        access_key = b"fake-device-secret-used-for-this-test"
        out = io.StringIO()
        with (
            patch.dict(device.os.environ, {"SSH_ORIGINAL_COMMAND": "vibe-anywhere-open"}),
            patch.object(device, "load_access", lambda: access_key),
            patch.object(device, "server_port", lambda _: 18765),
            contextlib.redirect_stdout(out),
        ):
            device.device_command(identity)
            signature = out.getvalue().removeprefix("VIBE-ANYWHERE-WEB ").strip()
            token, mac = signature.rsplit(".", 1)
            self.assertTrue(token.startswith(f"d.{identity}."))
            self.assertEqual(mac, device.sign(access_key, token))
            device.revoke(identity)
            with self.assertRaisesRegex(ValueError, "已撤销"):
                device.device_command(identity)

    def test_revocation_preserves_the_other_devices_exact_grant(self):
        first = device.add("first", "device-one", "SHA256:example-one")
        second = device.add("second", "device-two", "SHA256:example-two")
        second_grant = device.encoded_line(second["id"], "device-two")
        device.revoke(first["id"])
        self.assertEqual(self.keys.read_bytes(), self.original + second_grant + b"\n")
        self.assertTrue(device.active_record(second["id"]).is_file())


if __name__ == "__main__":
    unittest.main()
