import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from conversation import claude_history, history


class ClaudeQueueTest(unittest.TestCase):
    def replay(self, *rows):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "session.jsonl"
            path.write_text("".join(json.dumps(row) + "\n" for row in rows))
            return claude_history("sid", path, None)[:2]

    def prompt(self, uid, stamp):
        return {"type": "attachment", "timestamp": stamp, "attachment": {
            "type": "queued_command", "source_uuid": uid, "commandMode": "prompt",
            "prompt": "继续", "origin": {"kind": "human"}}}

    def operation(self, name, stamp):
        return {"type": "queue-operation", "operation": name, "timestamp": stamp, "content": "继续"}

    def test_repeated_prompt_can_be_both_submitted_and_queued(self):
        rows = [self.operation("enqueue", 1), self.prompt("first", 1), self.operation("remove", 2),
                self.operation("enqueue", 3), self.prompt("second", 3)]
        sent, pending = self.replay(*rows)
        self.assertEqual([item["time"] for item in sent], [1])
        self.assertEqual([item["time"] for item in pending], [3])
        sent, pending = self.replay(*rows, self.operation("dequeue", 4))
        self.assertEqual([item["time"] for item in sent], [1, 3])
        self.assertEqual(pending, [])

    def test_withdrawn_attachment_does_not_resurface_on_resubmit(self):
        sent, pending = self.replay(self.operation("enqueue", 1), self.prompt("old", 1),
                                   self.operation("popAll", 2), self.operation("enqueue", 3),
                                   self.operation("remove", 4), self.prompt("new", 3))
        self.assertEqual([item["time"] for item in sent], [3])
        self.assertEqual(pending, [])

    def test_native_user_and_queue_attachment_share_one_source(self):
        user = {"type": "user", "uuid": "first", "timestamp": 3, "message": {"content": "继续"}}
        sent, pending = self.replay(self.operation("enqueue", 1), self.prompt("first", 1),
                                   self.operation("dequeue", 2), user, {**user, "uuid": "second"})
        self.assertEqual([item["id"] for item in sent], ["sid:first", "sid:second"])
        self.assertEqual(pending, [])

    def test_named_dequeue_does_not_consume_another_prompt(self):
        sent, pending = self.replay({**self.operation("enqueue", 1), "content": "别的输入"},
                                   self.operation("enqueue", 2), self.prompt("second", 2),
                                   self.operation("dequeue", 3))
        self.assertEqual([item["text"] for item in pending], ["别的输入"])
        self.assertEqual([item["text"] for item in sent], ["继续"])

    def test_sidechain_and_unrelated_queue_are_not_local_input(self):
        sent, pending = self.replay({**self.prompt("one", 1), "isSidechain": True},
                                   {**self.operation("enqueue", 2), "isSidechain": True},
                                   {**self.prompt("other", 3), "sessionId": "other"})
        self.assertEqual((sent, pending), ([], []))

    def test_enqueue_dequeue_and_removal_are_separate_from_dialogue(self):
        sid = "b76ffcd7-aac8-4c9e-9fe3-c9ecfae15fe3"
        stamp = "2026-12-14T04:00:00Z"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = root / "projects/project" / f"{sid}.jsonl"
            path.parent.mkdir(parents=True)

            def operation(name, content=None, session=sid):
                return {"type": "queue-operation", "operation": name, "content": content,
                        "sessionId": session, "timestamp": stamp}

            def append(*rows):
                with path.open("a", encoding="utf-8") as out:
                    for row in rows:
                        print(json.dumps(row, ensure_ascii=False), file=out)

            append(operation("enqueue", "第一条\n继续"), operation("enqueue", "第二条"),
                   operation("enqueue", "别的会话", session="other"))
            queued = history(root, root, "claude", sid, {})
            self.assertEqual(queued["total"], 0)
            self.assertEqual([item["text"] for item in queued["queued"]], ["第一条 继续", "第二条"])
            self.assertEqual(queued["queued"][0]["time"], stamp)
            append(operation("dequeue"), {"type": "user", "sessionId": sid, "timestamp": stamp,
                                          "message": {"content": "第一条\n继续"}})
            updated = history(root, root, "claude", sid, {"revision": queued["revision"]})
            self.assertEqual([item["text"] for item in updated["queued"]], ["第二条"])
            self.assertEqual([item["text"] for item in updated["anchors"]], ["第一条 继续"])
            append(operation("remove", "第二条"))
            self.assertEqual(history(root, root, "claude", sid, {})["queued"], [])


if __name__ == "__main__":
    unittest.main()
