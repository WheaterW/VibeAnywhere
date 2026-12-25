import importlib.util
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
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
class PinnedTabsTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        patcher = patch.object(server, "STATE", Path(folder.name))
        patcher.start()
        self.addCleanup(patcher.stop)

    async def get(self, client):
        response = await server.pinned_tabs(SimpleNamespace(query={"client": client}, method="GET"))
        return json.loads(response.body)["tabs"]

    async def post(self, client, tabs):
        response = await server.pinned_tabs(PostRequest(client, {"tabs": tabs}))
        return json.loads(response.body)["tabs"]

    async def test_round_trip_is_per_client_and_deduplicated(self):
        token = "w_" + "a" * 32
        record = {"kind": "shell", "id": None, "token": token, "title": "终端 · 实验",
                  "cwd": "/root", "attached": True, "pinnedAt": 1700000000000}
        saved = await self.post("mac", [record, record, {"kind": "codex", "id": "s-1", "title": "会话"}])
        self.assertEqual(saved[0], record)
        self.assertEqual(saved[1], {"kind": "codex", "id": "s-1", "token": None, "title": "会话",
                                    "cwd": "", "attached": False, "pinnedAt": 0})
        self.assertEqual(await self.get("mac"), saved)
        self.assertEqual(await self.get("android"), [])
        self.assertEqual(await self.get("windows"), [])
        await self.post("windows", [record])
        self.assertEqual(await self.get("ios"), [])
        self.assertEqual(await self.post("ios", [record, record]), [record])
        self.assertEqual(await self.get("mac"), saved)
        await self.post("mac", [])
        self.assertEqual(await self.get("ios"), [record])
        await self.post("ios", [])
        self.assertEqual(await self.get("windows"), [record])
        self.assertEqual(await self.get("mac"), [])

    async def test_invalid_payloads_are_rejected(self):
        with self.assertRaises(web.HTTPBadRequest):
            await self.get("other")
        for tabs in ("nope", [{"kind": "codex"}], [{"kind": "vim", "id": "x"}],
                     [{"kind": "shell", "token": "not-a-token"}],
                     [{"kind": "codex", "id": "x", "title": "t" * 201}],
                     [{"kind": "codex", "id": "x", "attached": "yes"}],
                     [{"kind": "codex", "id": "x", "pinnedAt": -1}],
                     [{"kind": "codex", "id": f"s{i}"} for i in range(server.PINNED_LIMIT + 1)]):
            with self.subTest(tabs=tabs), self.assertRaises(web.HTTPBadRequest):
                await self.post("mac", tabs)
