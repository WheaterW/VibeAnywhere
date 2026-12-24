import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from conversation import history


class AgyHistoryTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.path = self.root / "brain/demo/.system_generated/logs/transcript.jsonl"
        self.path.parent.mkdir(parents=True)
        self.db = self.root / "conversations/demo.db"
        self.db.parent.mkdir()
        conn = sqlite3.connect(self.db)
        self.addCleanup(conn.close)
        with conn:
            conn.execute("CREATE TABLE steps(idx INTEGER PRIMARY KEY, step_type, metadata, step_payload, step_format)")
            # Minimal AGY USER_INPUT records at 10 and 11 seconds, both saying "go".
            for idx in (10, 11):
                conn.execute("INSERT INTO steps VALUES (?, 14, ?, ?, 0)",
                             (idx, bytes([10, 2, 8, idx]), b"\x9a\x01\x04\x12\x02go"))
        self.path.touch()

    def export(self, step, text="go", stamp=None):
        with self.path.open("a") as out:
            print(json.dumps({"type": "USER_INPUT", "step_index": step, "created_at": stamp or step * 1000,
                              "content": text}), file=out)

    def read(self):
        return history(self.root, self.root, "agy", "demo", {}, agy=self.root)

    def test_empty_partial_and_complete_exports_each_show_both_messages_once(self):
        for step in (None, 10, 11):
            if step:
                self.export(step)
            page = self.read()
            self.assertEqual([row["time"] for row in page["anchors"]], [10000, 11000])
            self.assertEqual(len(page["messages"]), 2)
        self.assertNotIn(":db:", page["messages"][-1]["id"])

    def test_reused_step_number_does_not_join_unrelated_data(self):
        self.export(10, stamp=45000)
        self.assertEqual(self.read()["total"], 1)

    def test_content_mismatch_keeps_the_export(self):
        self.export(10, "other")
        self.assertEqual([row["text"] for row in self.read()["anchors"]], ["other"])
