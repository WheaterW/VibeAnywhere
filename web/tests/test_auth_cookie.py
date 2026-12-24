import asyncio
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
HAS_AIOHTTP = importlib.util.find_spec("aiohttp") is not None
if HAS_AIOHTTP:
    import server


@unittest.skipUnless(HAS_AIOHTTP, "requires server dependencies")
class AuthCookieTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.state = Path(folder.name)
        (self.state / "devices").mkdir()
        self.secret = patch.object(server, "SECRET", "s" * 43, create=True)
        self.secret.start()
        self.addCleanup(self.secret.stop)
        self.state_patch = patch.object(server, "STATE", self.state)
        self.state_patch.start()
        self.addCleanup(self.state_patch.stop)

    def device(self, name="d" * 32):
        (self.state / "devices" / f"{name}.json").write_text("{}")
        return name

    def signed(self, device=None, age=3600):
        payload = f"d.{device}" if device else ""
        expiry = str(int(time.time()) + age)
        payload = f"{payload}.{expiry}" if device else expiry
        return f"{payload}.{server.signature(payload)}"

    def valid(self, cookies):
        return server.authenticated(SimpleNamespace(cookies=cookies))

    def test_only_authenticated_startup_includes_host_inventory_and_clock(self):
        def status(cookies):
            req = SimpleNamespace(cookies=cookies, query={})
            return json.loads(asyncio.run(server.status(req)).body)

        public = status({})
        self.assertNotIn("hosts", public)
        self.assertNotIn("serverTime", public)
        private = status({server.COOKIE: self.signed()})
        self.assertEqual(private["hosts"], [private["local"]])
        self.assertLess(abs(private["serverTime"] - time.time() * 1000), 2000)

    def test_base_and_prefixed_names_are_accepted(self):
        device = self.device()
        self.assertTrue(self.valid({server.COOKIE: self.signed()}))
        self.assertTrue(self.valid({server.COOKIE + "_0123456789ab": self.signed(device)}))

    def test_another_profiles_cookie_does_not_hide_a_valid_one(self):
        mine = self.device("a" * 32)
        other = self.device("b" * 32)
        other_host_secret = "x" * 43
        with patch.object(server, "SECRET", other_host_secret):
            wrong = self.signed(other)
        cookies = {
            server.COOKIE: wrong,
            server.COOKIE + "_aaaaaaaaaaaa": self.signed(mine),
            server.COOKIE + "_bbbbbbbbbbbb": wrong,
        }
        self.assertTrue(self.valid(cookies))
        self.assertFalse(self.valid({server.COOKIE + "_bbbbbbbbbbbb": wrong}))

    def test_invalid_cookies_and_names_are_rejected(self):
        device = self.device()
        self.assertFalse(self.valid({}))
        self.assertFalse(self.valid({"other": self.signed(device)}))
        self.assertFalse(self.valid({server.COOKIE + "X": self.signed(device)}))
        self.assertFalse(self.valid({server.COOKIE: self.signed(device, age=-1)}))
        self.assertFalse(self.valid({server.COOKIE: self.signed("c" * 32)}))
        tampered = self.signed()
        self.assertFalse(self.valid({server.COOKIE: tampered[:-1] + ("0" if tampered[-1] != "0" else "1")}))


if __name__ == "__main__":
    unittest.main()
