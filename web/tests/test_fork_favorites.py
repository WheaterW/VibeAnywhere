import importlib.util
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import conversation
import worker

HAS_AIOHTTP = importlib.util.find_spec("aiohttp") is not None
if HAS_AIOHTTP:
    import server

PARENT, CHILD, GRANDCHILD = (str(UUID(int=i)) for i in range(1, 4))


def log(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")


def claude_turn(n):
    return [{"type": role, "sessionId": PARENT, "uuid": str(UUID(int=100 + 2*n + i)),
             "timestamp": 1000*n + i, "message": {"content": "again" if i == 0 else "ok"}}
            for i, role in enumerate(("user", "assistant"))]


def request(kind, sid, **kwargs):
    body = dict(kind=kind, id=sid, **kwargs)
    return SimpleNamespace(query={} if kwargs else body, method="POST" if kwargs else "GET",
                           json=AsyncMock(return_value=body))


@unittest.skipUnless(HAS_AIOHTTP, "requires server dependencies")
class ForkFavoritesTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for module, name, value in [(worker, "CLAUDE", self.root), (worker, "CODEX", self.root),
                                    (worker, "AGY", self.root), (server, "STATE", self.root),
                                    (server, "CACHED", {}), (server, "CATALOG_DETAILS", {}),
                                    (server, "work", self.work)]:
            self.enterContext(patch.object(module, name, value))
        self.launch_id = CHILD
        self.reads = 0

    async def work(self, host, operation, args):
        self.assertEqual(host, "local")
        if operation == "launch":
            return dict(kind=args["kind"], id=self.launch_id, parent=args["id"])
        self.assertEqual(operation, "history")
        self.reads += 1
        return worker.history(args)

    async def stars(self, kind, sid, **kwargs):
        response = await server.input_favorites(request(kind, sid, **kwargs))
        return json.loads(response.body)["favorites"]

    async def test_reply_stars_and_notes_are_independent_and_persistent(self):
        async def marks(**kwargs):
            response = await server.input_favorites(request("codex", PARENT, **kwargs))
            return json.loads(response.body)

        await self.add("codex", PARENT, "u1")
        await marks(anchor="u1", action="note", note="  复现实验\n检查样本  ", previous="")
        for reply in ("a1", "a2", "a1"):
            data = await marks(anchor="u1", action="add-output", output=reply)
        self.assertEqual(data["outputs"], {"u1": ["a1", "a2"]})
        self.assertEqual(data["favorites"], ["u1"])
        await marks(anchor="u1", action="remove")
        await marks(anchor="u1", action="remove-output", output="a2")
        data = await marks()
        self.assertEqual(data["outputs"], {"u1": ["a1"]})
        self.assertEqual(data["favorites"], [])
        self.assertEqual(data["notes"], {"u1": "复现实验\n检查样本"})
        for kind, sid in [("claude", PARENT), ("codex", CHILD)]:
            other = json.loads((await server.input_favorites(request(kind, sid))).body)
            self.assertEqual(other["notes"], {})
            self.assertEqual(other["outputs"], {})
        await marks(anchor="u1", action="remove-output", output="a1")
        with self.assertRaises(server.web.HTTPConflict):
            await marks(anchor="u1", action="note", note="过期修改", previous="")
        self.assertEqual((await marks())["notes"], data["notes"])
        await marks(anchor="u1", action="note", note=" ", previous=data["notes"]["u1"])
        self.assertEqual((await marks())["notes"], {})
        self.assertEqual((await marks())["outputs"], {})
        self.assertEqual(self.reads, 0)

    async def marks(self, kind, sid, **kwargs):
        return json.loads((await server.input_favorites(request(kind, sid, **kwargs))).body)

    async def test_fork_copies_unstarred_notes_at_cutoff_and_edits_stay_local(self):
        path = self.root / "projects" / "demo" / (PARENT + ".jsonl")
        log(path, [row for n in range(1, 4) for row in claude_turn(n)])
        a, b, c = self.inputs("claude", PARENT)
        for key, text in zip((a, b, c), ("first", "second", "after")):
            await self.marks("claude", PARENT, anchor=key, action="note", note=text)
        await self.marks("claude", PARENT, anchor=a, action="add-output", output="answer")
        await server.launch(request("claude", PARENT, mode="fork", after=b))
        self.assertTrue((await self.marks("claude", CHILD))["pending"])
        await self.marks("claude", PARENT, anchor=b, action="note", note="changed")
        conversation.fork_claude_at(self.root, PARENT, b, CHILD)
        x, y = self.inputs("claude", CHILD)
        result = await self.marks("claude", CHILD)
        self.assertEqual(result["notes"], {x: "first", y: "second"})
        self.assertEqual(result["favorites"], [])
        self.assertEqual(result["outputs"], {})
        await self.marks("claude", CHILD, anchor=x, action="note", note="", previous="first")
        self.assertEqual((await self.marks("claude", CHILD))["notes"], {y: "second"})
        self.assertEqual((await self.marks("claude", PARENT))["notes"][a], "first")

    async def test_pending_child_note_deletion_wins(self):
        log(self.root / "projects/demo" / (PARENT + ".jsonl"), claude_turn(1))
        a, = self.inputs("claude", PARENT)
        x = a.replace(PARENT, CHILD)
        await self.marks("claude", PARENT, action="note", anchor=a, note="parent")
        await server.launch(request("claude", PARENT, mode="fork"))
        await self.marks("claude", CHILD, action="note", anchor=x, note="child")
        await self.marks("claude", CHILD, action="note", anchor=x, note="")
        conversation.fork_claude_at(self.root, PARENT, a, CHILD)
        self.assertEqual((await self.marks("claude", CHILD))["notes"], {})

    async def test_annotation_validation(self):
        for fields in [dict(action="add-output", output=value) for value in ("u1", "", ["x"], "x\n", None)] + [
                dict(action="note", note="x" * 2001), dict(action="note", note=1),
                dict(action="remove-output"), dict(action="clear")]:
            with self.subTest(fields=fields), self.assertRaises(server.web.HTTPBadRequest):
                await server.input_favorites(request("agy", PARENT, anchor="u1", **fields))

    async def add(self, kind, sid, *anchors):
        for anchor in anchors:
            await self.stars(kind, sid, action="add", anchor=anchor)

    def inputs(self, kind, sid):
        return [x["id"] for x in worker.history(dict(kind=kind, id=sid))["anchors"]]

    async def test_claude_real_cutoff_repeated_inputs_goals_and_independent_edits(self):
        path = self.root / "projects" / "demo" / (PARENT + ".jsonl")
        goal = {"sessionId": PARENT, "type": "attachment", "uuid": "goal", "timestamp": 1500,
                "attachment": {"type": "goal_status", "sentinel": True, "condition": "Fix tests"}}
        log(path, [*claude_turn(1), goal, *claude_turn(2), *claude_turn(3)])
        a, b, c = self.inputs("claude", PARENT)
        g = PARENT + ":goal-status:goal"
        await self.add("claude", PARENT, a, b, c, g)
        await server.launch(request("claude", PARENT, mode="fork", after=b))
        self.assertEqual(self.reads, 0)
        # The CLI may publish the log later. Parent edits must not change the snapshot.
        self.assertEqual(await self.stars("claude", CHILD), [])
        await self.stars("claude", PARENT, action="remove", anchor=b)
        conversation.fork_claude_at(self.root, PARENT, b, CHILD)
        expected = [x.replace(PARENT, CHILD) for x in [a, b, g]]
        self.assertEqual(await self.stars("claude", CHILD), expected)
        for key in expected:
            await self.stars("claude", CHILD, action="remove", anchor=key)
        self.assertEqual(await self.stars("claude", CHILD), [])
        self.assertEqual(await self.stars("claude", PARENT), [a, c, g])
        self.assertEqual(self.reads, 2)

    async def test_cutoff_even_when_later_message_remains_and_nested_fork_before_first_open(self):
        rows = [row for n in range(1, 4) for row in claude_turn(n)]
        for sid in [PARENT, CHILD, GRANDCHILD]:
            log(self.root / "projects/demo" / (sid + ".jsonl"), rows)
        a, b, c = self.inputs("claude", PARENT)
        await self.add("claude", PARENT, b, c)
        await self.marks("claude", PARENT, action="note", anchor=a, note="nested")
        await server.launch(request("claude", PARENT, mode="fork", after=b))
        self.launch_id = GRANDCHILD
        await server.launch(request("claude", CHILD, mode="fork"))
        self.assertEqual((await self.marks("claude", GRANDCHILD))["notes"], {a.replace(PARENT, GRANDCHILD): "nested"})
        self.assertEqual(await self.stars("claude", GRANDCHILD), [b.replace(PARENT, GRANDCHILD)])
        self.assertEqual(await self.stars("claude", CHILD), [b.replace(PARENT, CHILD)])
        self.assertEqual(await self.stars("codex", CHILD), [])

    async def test_codex_inherited_segments_across_pages(self):
        def rows(n):
            return [{"type": "event_msg", "timestamp": i * 1000, "payload": {
                "type": "user_message", "message": "again", "turn_id": f"turn-{i}"}} for i in range(n)]
        log(self.root / "sessions" / f"rollout-demo-{PARENT}.jsonl", rows(80))
        log(self.root / "sessions" / f"rollout-demo-{CHILD}.jsonl", [
            {"type": "session_meta", "payload": {"history_base": {
                "thread_id": PARENT, "end_ordinal_exclusive": 74}}}])
        keys = self.inputs("codex", PARENT)
        for key in keys[73:75]:
            await self.marks("codex", PARENT, action="note", anchor=key, note="boundary")
        await self.add("codex", PARENT, keys[0], keys[73], keys[74])
        await server.launch(request("codex", PARENT, mode="fork", after=keys[73]))
        self.assertEqual(await self.stars("codex", CHILD), [keys[0], keys[73]])
        self.assertEqual((await self.marks("codex", CHILD))["notes"], {keys[73]: "boundary"})

    async def test_agy_catalog_fork_matches_only_shared_occurrences(self):
        for sid, stamps in [(PARENT, [1000, 2000]), (CHILD, [1000, 3000])]:
            log(self.root / f"brain/{sid}/.system_generated/logs/transcript.jsonl",
                [{"type": "USER_INPUT", "step_index": i, "created_at": t, "content": "go"}
                 for i, t in enumerate(stamps)])
        await self.add("agy", PARENT, *self.inputs("agy", PARENT))
        for key in self.inputs("agy", PARENT):
            await self.marks("agy", PARENT, action="note", anchor=key, note="shared")
        server.CACHED["local"] = (0, {"sessions": [dict(kind="agy", id=CHILD, parent=PARENT)]})
        shared = self.inputs("agy", CHILD)[0]
        self.assertEqual(await self.stars("agy", CHILD), [shared])
        self.assertEqual((await self.marks("agy", CHILD))["notes"], {shared: "shared"})
        await self.stars("agy", CHILD, action="remove", anchor=shared)
        self.assertEqual(await self.stars("agy", CHILD), [])

    async def test_failure_no_snapshot_and_no_stars_no_history_reads(self):
        with patch.object(server, "work", side_effect=ValueError("fork failed")):
            with self.assertRaises(ValueError):
                await server.launch(request("codex", PARENT, mode="fork"))
        self.assertFalse(server.load_input_favorites())
        await server.launch(request("codex", PARENT, mode="fork"))
        await self.add("codex", PARENT, PARENT + ":later")
        self.assertEqual(await self.stars("codex", CHILD), [])
        self.assertEqual(self.reads, 0)


class MappingTests(unittest.TestCase):
    def test_reindexed_turn_and_missing_goal_do_not_shift_later_inputs(self):
        def item(key, n, text="again", role="user"):
            return dict(id=key, index=n, role=role, text=text, time=n*1000, turn=f"turn-{n}")
        parent = [item("p:1", 1), item("p:2", 2), item("p:3", 3), item("p:4", 4),
                  item("p:goal:x", 1, role="goal"), item("p:goal:y", 2, role="goal")]
        child = [item("c:1", 1), item("c:turnId", 2), item("c:3", 3, "changed"),
                 item("c:4", 4), item("c:goal:y", 2, role="goal")]
        result = conversation.inherited_favorites(parent, child, [x["id"] for x in parent[1:]], "p:3")
        self.assertEqual(result, ["c:turnId", "c:goal:y"])
