import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import conversation
from conversation import (
    codex_goal_history, from_rollout, goal_command_objective, goal_command_status,
    message_time_ms, projected_message,
)


def goal_event(created, updated, objective, status, ordinal=1):
    return (ordinal, ordinal, "session", f"2026-12-22T08:00:00Z",
            {"createdAt": created, "updatedAt": updated, "objective": objective, "status": status})


class CodexGoalRecognitionTest(unittest.TestCase):
    def test_goal_blocks_keep_offsets_ordinals_and_partial_appends(self):
        with tempfile.TemporaryDirectory() as home:
            log = Path(home) / "rollout.jsonl"
            event = json.dumps({"payload": {"type": "thread_goal_updated", "threadId": "one",
                                             "goal": {"objective": "测试"}}}).encode()
            prefix = b"{}\n" + b" " * (1024 * 1024 - 15) + b"{}\n"
            body = prefix + event + b"\n" + event + b"\nnoise\n"
            log.write_bytes(body + event[:35])

            def positions():
                return [(row[0], row[1]) for row in conversation.codex_goal_events(log, conversation.stat_key(log))]

            first = [(2, len(prefix)), (3, len(prefix) + len(event) + 1)]
            self.assertEqual(positions(), first)
            with log.open("ab") as out:
                out.write(event[35:] + b"\n")
            self.assertEqual(positions(), first + [(5, len(body))])
            self.assertEqual(positions(), first + [(5, len(body))])
            log.write_bytes(event + b"\n")
            self.assertEqual(positions(), [(0, 0)])

    def history(self, events, commands=(), current=None, entries=()):
        segment = ("session", Path("rollout.jsonl"), None, None, {"session"})
        with patch.object(conversation, "codex_goal_events", return_value=events):
            return codex_goal_history([segment], list(commands), current, list(entries))

    def test_internal_goal_context_is_not_a_user_message(self):
        context = '<codex_internal_context source="user_goal">\nUser set goal status: "active".\n</codex_internal_context>'
        content = [{"type": "text", "text": context}]
        self.assertIsNone(projected_message(
            {"type": "userMessage", "content": content}, "2026-12-22T08:21:39.142Z", "session:1"))
        self.assertEqual(
            projected_message({"type": "userMessage", "content": [{"type": "text", "text": "正常输入"}]},
                              "2026-12-22T08:21:39.142Z", "session:2")["text"], "正常输入")

        stamp = "2026-12-22T08:21:39.142Z"
        def log(kind, **payload):
            return json.dumps({"type": kind, "timestamp": stamp, "payload": payload}) + "\n"
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "rollout.jsonl"
            path.write_text(
                log("response_item", type="message", role="user", content=content)
                + log("event_msg", type="user_message", message=context)
                + log("response_item", type="message", role="user",
                      content=[{"type": "input_text", "text": "真正的输入"}]),
                encoding="utf-8")
            entries = from_rollout(path, "session", None)
        self.assertEqual([entry["text"] for entry in entries], ["真正的输入"])

    def test_pause_then_resume_clears_the_paused_status(self):
        events = [
            goal_event(1000, 1000, "目标", "active"),
            goal_event(1000, 1100, "目标", "paused"),
            goal_event(1000, 1200, "目标", "active"),
        ]
        goals = self.history(events)
        self.assertEqual(len(goals), 1)
        self.assertEqual(goals[0]["status"] if "status" in goals[0] else None, None)
        self.assertEqual(goals[0]["time"], 1000 * 1000)

        paused = self.history(events[:2])
        self.assertEqual(paused[0]["status"], "paused")

    def test_edited_objective_is_placed_at_the_update_that_introduced_it(self):
        events = [
            goal_event(1000, 1000, "旧目标", "active"),
            goal_event(1000, 2000, "新目标", "active"),
        ]
        goals = self.history(events)
        self.assertEqual([(goal["text"], goal["time"]) for goal in goals],
                         [("旧目标", 1000 * 1000), ("新目标", 2000 * 1000)])

        current = {"id": "session:goal:g", "role": "goal", "text": "新目标", "time": 1000 * 1000,
                   "label": "Goal", "status": "active"}
        goals = self.history(events, current=current)
        self.assertEqual(goals[-1]["time"], 2000 * 1000)
        self.assertEqual(goals[-1]["status"], "active")

    def test_goal_management_commands_keep_only_bare_words_as_actions(self):
        self.assertEqual(goal_command_status("/goal pause"), "paused")
        self.assertEqual(goal_command_status("/goal resume"), "active")
        self.assertEqual(goal_command_status("/goal clear"), "cleared")
        self.assertIsNone(goal_command_status("/goal pause the workers"))
        self.assertEqual(goal_command_objective("/goal pause the workers"), "pause the workers")
        self.assertEqual(goal_command_objective("/goal edit 新目标"), "新目标")
        self.assertEqual(goal_command_objective("/goal resume"), "")

        commands = [
            {"id": "session:goal-input:1", "role": "goal", "text": "/goal pause", "time": 1000 * 1000,
             "label": "你 · Goal"},
            {"id": "session:goal-input:2", "role": "goal", "text": "/goal resume", "time": 2000 * 1000,
             "label": "你 · Goal"},
        ]
        goals = self.history([], commands=commands)
        self.assertEqual([(goal["text"], goal.get("status")) for goal in goals],
                         [("/goal pause", "paused"), ("/goal resume", "active")])

    def test_snapshot_status_is_attached_to_matching_set_command(self):
        events = [
            goal_event(1000, 1000, "新目标", "active"),
            goal_event(1000, 1100, "新目标", "paused"),
        ]
        command = {"id": "session:goal-input:1", "role": "goal", "text": "/goal 新目标", "time": 1000 * 1000,
                   "label": "你 · Goal"}
        goals = self.history(events, commands=[command])
        self.assertEqual(goals[0]["label"], "你 · Goal")
        self.assertEqual(goals[0]["status"], "paused")


if __name__ == "__main__":
    unittest.main()
