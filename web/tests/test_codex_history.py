import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from conversation import codex_segment_entries, from_rollout, history, stat_key


class CodexHistoryTest(unittest.TestCase):
    def test_live_tail_does_not_open_parent_indexes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "sessions").mkdir()
            path = root / "sessions/rollout-now-child.jsonl"
            def append(text):
                with path.open("a") as out:
                    print(json.dumps({"type": "event_msg", "payload": {
                        "type": "user_message", "message": text}}), file=out)
            append("first")
            with patch("conversation.projection", side_effect=AssertionError("opened the index")):
                tail = history(root, root, "codex", "child", {"tail": "1"})
                params = {"tail": "1", "revision": tail["revision"]}
                self.assertTrue(history(root, root, "codex", "child", params)["unchanged"])
                append("second")
                updated = history(root, root, "codex", "child", params)
                self.assertEqual([row["text"] for row in updated["receipts"]], ["first", "second"])

    def test_large_unbranched_history_previews_before_indexing(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "sessions").mkdir()
            path = root / "sessions/rollout-now-session.jsonl"
            path.write_text('{"type":"session_meta","payload":{}}\n' + " " * (4 * 1024**2) + "\n" +
                            '{"type":"event_msg","payload":{"type":"user_message","message":"latest"}}\n')
            preview = history(root, root, "codex", "session", {"preview": "1"})
            self.assertTrue(preview["pending_full"])
            self.assertEqual(preview["messages"][-1]["text"], "latest")
            self.assertTrue(history(root, root, "codex", "session",
                                    {"tail": "1", "revision": preview["revision"]})["unchanged"])

    def test_native_id_survives_rollout_mirrors_and_projection_checkpoint(self):
        sid, turn = "session", "turn"
        text = "已完成"

        def log(kind, **payload):
            return json.dumps({"type": kind, "timestamp": "2026-12-15T13:45:51.351Z", "payload": payload}) + "\n"

        def response(item_id):
            return log("response_item", type="message", role="assistant", id=item_id,
                       content=[{"type": "output_text", "text": text}])

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "rollout.jsonl"
            indexed = log("event_msg", type="item_completed", turn_id=turn)
            native_event = log("event_msg", type="agent_message", turn_id=turn, message=text)
            path.write_text(indexed + response("msg_first") + native_event + response("msg_next"), encoding="utf-8")
            raw = from_rollout(path, sid, None, tail_bytes=4096)
            self.assertEqual([entry["item_id"] for entry in raw], ["session:msg_first", "session:msg_next"])

            db = Path(directory) / "thread_history.sqlite"
            with sqlite3.connect(db) as conn:
                conn.execute("""CREATE TABLE thread_items (thread_id, item_type, rollout_ordinal,
                              item_id, created_at_ms, item_json, turn_id)""")
                conn.execute("INSERT INTO thread_items VALUES (?, ?, ?, ?, ?, ?, ?)",
                             (sid, "agentMessage", 0, "msg_first", 1797342346640,
                              json.dumps({"type": "agentMessage", "text": text}), turn))
            checkpoint = (1, len(indexed.encode("utf-8")))
            full = codex_segment_entries(sid, path, stat_key(path), db, checkpoint, None)
            self.assertEqual([entry["item_id"] for entry in full], ["session:msg_first", "session:msg_next"])
            self.assertEqual(full[0]["id"], "session:msg_first")
