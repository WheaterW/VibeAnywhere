import importlib.util
import json
import os
from pathlib import Path
import select
import sys
import tempfile
import tty
import unittest
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import worker

if importlib.util.find_spec("aiohttp"):
    import server


class AgentInfo(unittest.TestCase):
    sid = "a1234567-1234-1234-1234-123456789abc"

    def info(self, kind, *rows, refresh=False):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "events.jsonl"
            path.write_text("".join(json.dumps(row) + "\n" for row in rows) + '{"partial":')
            with patch.object(worker.conversation, kind + "_log", return_value=path):
                return worker.agent_session_info(dict(kind=kind, id=self.sid, refresh=refresh))

    def test_summary_filters_content_and_distinguishes_context(self):
        data = self.info("codex", dict(type="turn_context", payload=dict(model="demo", effort="high")),
                         dict(type="event_msg", timestamp="2026-01-01T00:00:00Z", payload=dict(
                             type="token_count", private="sensitive",
                             info=dict(model_context_window=1000, last_token_usage=dict(total_tokens=400)),
                             rate_limits=dict(primary=dict(used_percent=100), secondary=dict(used_percent=0)))))
        self.assertEqual([w["remaining"] for w in data["windows"]], [0, 100])
        self.assertEqual(data["context"], {"tokens": 400, "size": 1000})
        self.assertEqual((data["model"], data["effort"]), ("demo", "high"))
        self.assertNotIn("sensitive", str(data))
        self.assertFalse(worker.limit_windows({"primary": {"usedPercent": True}, "secondary": {"usedPercent": -1}}))
        with self.assertRaises(ValueError):
            worker.agent_session_info({"kind": "codex", "id": "../../x"})

    def test_refresh_only_on_writer(self):
        with patch.object(worker, "codex_writer_daemon", return_value="unix:///tmp/example"), \
                patch.object(worker, "codex_app_rpc") as rpc:
            rpc.return_value = {"rateLimits": {"primary": {"usedPercent": 37, "windowDurationMins": 300}}}
            self.assertFalse(self.info("codex")["windows"])
            rpc.assert_not_called()
            data = self.info("codex", refresh=True)
            rpc.assert_called_once_with(Path("/tmp/example"), "account/rateLimits/read", {}, timeout=4)
            self.assertTrue(data["live"])
            self.assertEqual(data["windows"][0]["remaining"], 63)
            rpc.side_effect = TimeoutError()
            self.assertFalse(self.info("codex", refresh=True)["windows"])

    def test_claude_no_fabricated_usage(self):
        data = self.info("claude", dict(type="assistant", message=dict(model="sonnet", content="secret")),
                         dict(type="assistant", message=dict(model="<synthetic>")))
        self.assertEqual(data, dict(kind="claude", id=self.sid, model="sonnet", windows=[]))


@unittest.skipUnless(importlib.util.find_spec("aiohttp"), "needs aiohttp")
class Delivery(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.master, self.slave = os.openpty()
        tty.setraw(self.slave)
        self.socket = AsyncMock()
        self.owner = object()
        self.addCleanup(os.close, self.master)
        self.addCleanup(os.close, self.slave)
        self.addCleanup(server.SUBMISSIONS.clear)

    async def frame(self, phase, ident="a", owner=None, token="session"):
        await server.submit_frame(self.socket, self.master, token, owner or self.owner,
                                  dict(id=ident*32, phase=phase, value="hello"))
        return self.socket.send_json.call_args.args[0]["stage"]

    def received(self):
        buf = b""
        while select.select([self.slave], [], [], .01)[0]:
            buf += os.read(self.slave, 2048)
        return buf

    async def test_two_clients_and_repeated_text(self):
        await self.frame("paste")
        self.assertEqual([c.args[0]["stage"] for c in self.socket.send_json.call_args_list], ["received", "pasted"])
        self.assertEqual(await self.frame("paste"), "duplicate")
        self.assertEqual(await self.frame("paste", "b"), "busy")
        self.assertEqual(await self.frame("check", owner=object()), "pasted")
        self.assertEqual(await self.frame("enter", owner=object()), "duplicate")
        self.assertEqual(self.received(), b"hello")
        self.assertEqual(await self.frame("enter"), "written")
        self.assertEqual(await self.frame("enter"), "duplicate")
        self.assertEqual(await self.frame("check", owner=object()), "written")
        self.assertGreater(self.socket.send_json.call_args.args[0]["enteredAt"], 0)
        self.assertEqual(await self.frame("check", token="different"), "unknown")
        self.assertEqual(await self.frame("paste", "b"), "pasted")
        self.assertEqual(await self.frame("enter", "b"), "written")
        self.assertEqual(self.received(), b"\rhello\r")
        self.assertNotIn("hello", str(server.SUBMISSIONS))

    async def test_expired_and_partial_writes(self):
        await self.frame("paste")
        item = next(iter(server.SUBMISSIONS.values()))
        item["start"] -= 13
        self.assertEqual(await self.frame("enter"), "duplicate")
        item["start"] -= server.SUBMISSION_TTL
        self.assertEqual(await self.frame("check"), "unknown")
        self.assertEqual(self.received(), b"hello")
        with patch.object(server, "write_terminal", side_effect=OSError()):
            with self.assertRaises(OSError):
                await self.frame("paste", "b")
        self.assertEqual(await self.frame("check", "b"), "unknown")
        self.assertEqual(await self.frame("paste", "b"), "duplicate")
        self.assertEqual(self.received(), b"")


class QuestionReplies(unittest.TestCase):
    def test_projection_and_mirrored_rollout(self):
        body = "<send_user_message_question_reply>" + json.dumps([
            dict(question="Pick a language", answer="Rust", questionItemId="internal"),
            dict(question="Output", answer=["Text", "HTML"]),
        ]) + "</send_user_message_question_reply>"
        conv = worker.conversation
        item = {"type": "userMessage", "content": [{"type": "text", "text": body}]}
        entry = conv.projected_message(item, None, "demo")
        self.assertEqual(entry["text"], "Rust\n\nText\nHTML")
        self.assertNotIn("internal", str(entry))
        self.assertEqual(len(entry["answers"]), 2)
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "demo.jsonl"
            rows = [
                dict(type="event_msg", payload=dict(type="user_message", message=body)),
                dict(type="response_item", payload=dict(type="message", role="user", content=item["content"])),
                dict(type="event_msg", payload=dict(type="user_message", message=entry["text"])),
            ]
            path.write_text("".join(json.dumps(row) + "\n" for row in rows))
            first, second = conv.from_rollout(path, "demo", None)
            self.assertEqual(first["answers"], entry["answers"])
            self.assertNotIn("answers", second)
            self.assertNotEqual(first["id"], second["id"])
        for literal in ["Explain " + body, "<send_user_message_question_reply>bad</send_user_message_question_reply>"]:
            self.assertEqual(conv.codex_message("user", literal, None, "demo")["text"], literal)
