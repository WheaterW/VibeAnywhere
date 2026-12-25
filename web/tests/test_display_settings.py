import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
HAS_AIOHTTP = importlib.util.find_spec("aiohttp") is not None
if HAS_AIOHTTP:
    from aiohttp import web
    import server


class PostRequest:
    def __init__(self, client, payload):
        self.query = {"client": client}
        self.method = "POST"
        self.payload = payload

    async def json(self):
        return self.payload


@unittest.skipUnless(HAS_AIOHTTP, "requires server dependencies")
class DisplaySettingsTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.state = Path(folder.name)
        patcher = patch.object(server, "STATE", self.state)
        patcher.start()
        self.addCleanup(patcher.stop)

    async def get(self, client="android"):
        response = await server.display_settings(SimpleNamespace(query={"client": client}, method="GET"))
        return json.loads(response.body)["sizes"]

    async def post(self, payload, client="android"):
        response = await server.display_settings(PostRequest(client, payload))
        return json.loads(response.body)["sizes"]

    async def test_default_font_size_is_stored_and_cleared(self):
        self.assertEqual(await self.get(), {})
        self.assertEqual(await self.post({"module": "base", "size": 20}), {"base": 20})
        saved = json.loads((self.state / "display-settings.json").read_text(encoding="utf-8"))
        self.assertEqual(saved, {"android": {"base": 20}})
        self.assertEqual(await self.get("mac"), {})
        self.assertEqual(await self.get("windows"), {})
        self.assertEqual(await self.post({"module": "base", "size": 18}, "windows"), {"base": 18})
        self.assertEqual(await self.get("ios"), {})
        self.assertEqual(await self.post({"module": "base", "size": 19}, "ios"), {"base": 19})
        self.assertEqual(await self.get("ios"), {"base": 19})
        self.assertEqual(await self.get("windows"), {"base": 18})
        self.assertEqual(await self.get("mac"), {})
        self.assertEqual(await self.get(), {"base": 20})
        self.assertEqual(await self.post({"module": "base", "size": None}), {})

    async def test_draggable_widths_are_bounded_integers(self):
        for module, values, invalid in (
            ("chat-width", (0, 300, 913, 16384), (-1, 299, 16385)),
            ("sidebar-width", (248, 317, 4096), (0, 247, 4097)),
        ):
            for size in values:
                self.assertEqual((await self.post({"module": module, "size": size}, "mac"))[module], size)
            for size in (*invalid, 400.5, True, "500"):
                with self.assertRaises(web.HTTPBadRequest):
                    await self.post({"module": module, "size": size}, "mac")

    async def test_invalid_default_font_sizes_are_rejected(self):
        with self.assertRaises(web.HTTPBadRequest):
            await self.get("desktop")
        for payload in (
            {"module": "base", "size": 11},
            {"module": "base", "size": 25},
            {"module": "base", "size": "18"},
            {"module": "base", "size": True},
            {"module": "unknown", "size": 16},
            {"module": "base"},
        ):
            with self.subTest(payload=payload), self.assertRaises(web.HTTPBadRequest):
                await self.post(payload)


if __name__ == "__main__":
    unittest.main()
