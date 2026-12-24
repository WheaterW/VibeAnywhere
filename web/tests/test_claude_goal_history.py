import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from conversation import claude_history, message_time_ms


def row(kind, timestamp, **values):
    return {"type": kind, "timestamp": timestamp, "uuid": f"u-{timestamp}", **values}


class ClaudeGoalHistoryTest(unittest.TestCase):
    def history(self, rows):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "claude.jsonl"
            path.write_text("".join(json.dumps(value, ensure_ascii=False) + "\n" for value in rows),
                            encoding="utf-8")
            claude_history.cache_clear()
            return claude_history("sid", path, None)

    def test_goal_status_attachments_become_goal_cards(self):
        first = "让全部测试通过"
        second = "整理并提交报告"
        entries, queued, goals = self.history([
            row("user", "2026-12-22T16:00:20.000Z",
                message={"role": "user", "content":
                         "<command-name>/goal</command-name>\n<command-args>" + first + "</command-args>"}),
            row("attachment", "2026-12-22T16:00:21.569Z",
                attachment={"type": "goal_status", "met": False, "sentinel": True, "condition": first}),
            row("user", "2026-12-22T16:00:21.570Z", isMeta=True,
                message={"role": "user", "content": 'A session-scoped Stop hook is now active with condition: "' + first + '"'}),
            row("attachment", "2026-12-22T16:06:06.211Z",
                attachment={"type": "goal_status", "met": False, "condition": first, "reason": "还没跑完"}),
            row("attachment", "2026-12-23T00:49:23.463Z",
                attachment={"type": "goal_status", "met": True, "condition": first, "reason": "测试通过",
                            "iterations": 2, "durationMs": 31741895, "tokens": 195222}),
            row("attachment", "2026-12-23T03:14:15.470Z",
                attachment={"type": "goal_status", "met": False, "sentinel": True, "condition": second}),
        ])
        self.assertEqual([entry["text"] for entry in entries if entry["role"] == "user"],
                         ["/goal " + first])
        self.assertEqual([(goal["text"], goal["status"]) for goal in goals], [
            (first, "complete"), (second, "active"),
        ])
        self.assertEqual(goals[0]["time"], message_time_ms("2026-12-22T16:00:21.569Z"))
        self.assertEqual(goals[1]["time"], message_time_ms("2026-12-23T03:14:15.470Z"))
        self.assertEqual(goals[0]["label"], "Goal")

    def test_clear_impossible_and_replaced_goals_have_distinct_statuses(self):
        condition = "一件可验证的事"
        _, _, goals = self.history([
            row("attachment", "2026-12-22T16:00:21.569Z",
                attachment={"type": "goal_status", "met": False, "sentinel": True, "condition": condition}),
            row("attachment", "2026-12-22T16:05:00.000Z",
                attachment={"type": "goal_status", "met": True, "sentinel": True, "condition": condition}),
            row("attachment", "2026-12-22T16:06:00.000Z",
                attachment={"type": "goal_status", "met": False, "sentinel": True, "condition": condition + " A"}),
            row("attachment", "2026-12-22T16:07:00.000Z",
                attachment={"type": "goal_status", "met": False, "sentinel": True, "condition": condition + " B"}),
            row("attachment", "2026-12-22T16:08:00.000Z",
                attachment={"type": "goal_status", "met": False, "failed": True, "condition": condition + " B",
                            "reason": "不可能完成"}),
        ])
        self.assertEqual([goal["status"] for goal in goals], ["cleared", "replaced", "failed"])

    def test_sidechain_goal_status_is_ignored(self):
        _, _, goals = self.history([
            row("attachment", "2026-12-22T16:00:21.569Z", isSidechain=True,
                attachment={"type": "goal_status", "met": False, "sentinel": True, "condition": "子 Agent 目标"}),
        ])
        self.assertEqual(goals, [])


if __name__ == "__main__":
    unittest.main()


class ClaudeQueuedInputTest(unittest.TestCase):
    def test_queued_input_keeps_full_text_and_hides_task_notifications(self):
        text = "第一行，里面有完整内容。\n第二行，继续说明。\n" + "很长的内容" * 80
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "claude.jsonl"
            rows = [
                {"type": "queue-operation", "operation": "enqueue",
                 "timestamp": "2026-12-23T05:41:47.633Z", "content": text},
                {"type": "queue-operation", "operation": "enqueue",
                 "timestamp": "2026-12-23T05:41:48.000Z",
                 "content": "<task-notification>后台任务完成</task-notification>"},
            ]
            path.write_text("".join(json.dumps(value, ensure_ascii=False) + "\n" for value in rows),
                            encoding="utf-8")
            claude_history.cache_clear()
            _, queued, _ = claude_history("sid", path, None)
        self.assertEqual(len(queued), 1)
        self.assertEqual(queued[0]["body"], text.strip())
        self.assertNotEqual(queued[0]["text"], text.strip())
        self.assertNotIn("<task-notification>", json.dumps(queued))


class ClaudeQueuedPromptHistoryTest(unittest.TestCase):
    def history(self, rows):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "claude.jsonl"
            path.write_text("".join(json.dumps(value, ensure_ascii=False) + "\n" for value in rows),
                            encoding="utf-8")
            claude_history.cache_clear()
            return claude_history("sid", path, None)

    def queued_rows(self, text, removed=True, origin="human"):
        rows = [
            {"type": "assistant", "uuid": "a0", "timestamp": "2026-12-23T07:42:20.000Z",
             "message": {"role": "assistant", "content": [{"type": "text", "text": "前一条回答"}]}},
            {"type": "queue-operation", "operation": "enqueue", "sessionId": "sid",
             "timestamp": "2026-12-23T07:42:33.110Z", "content": text},
            {"type": "attachment", "uuid": "q0", "timestamp": "2026-12-23T07:42:33.110Z",
             "attachment": {"type": "queued_command", "prompt": text, "source_uuid": "source-1",
                            "commandMode": "prompt", "origin": {"kind": origin},
                            "timestamp": "2026-12-23T07:42:33.110Z"}},
            {"type": "assistant", "uuid": "a1", "timestamp": "2026-12-23T07:42:54.000Z",
             "message": {"role": "assistant", "content": [{"type": "text", "text": "回答这条输入"}]}},
        ]
        if removed:
            rows.append({"type": "queue-operation", "operation": "remove", "sessionId": "sid",
                         "timestamp": "2026-12-23T07:42:43.361Z", "content": text})
        return rows

    def test_dequeued_human_prompt_becomes_a_user_message_in_order(self):
        text = "什么叫做按 4 份上限核对后只有 1 个合格配置，未超限"
        entries, queued, _ = self.history(self.queued_rows(text))
        self.assertEqual(queued, [])
        self.assertEqual([(entry["role"], entry["text"]) for entry in entries], [
            ("assistant", "前一条回答"), ("user", text), ("assistant", "回答这条输入"),
        ])

    def test_pending_prompt_stays_in_the_queue_without_being_duplicated(self):
        text = "排队中的问题"
        entries, queued, _ = self.history(self.queued_rows(text, removed=False))
        self.assertEqual([entry["role"] for entry in entries], ["assistant", "assistant"])
        self.assertEqual(len(queued), 1)
        self.assertEqual(queued[0].get("body") or queued[0]["text"], text)

    def test_auto_continuation_and_task_notification_are_not_user_messages(self):
        for origin, mode, text in [
            ("auto-continuation", "prompt", "Goal set: automated instruction"),
            (None, "task-notification", "<task-notification>done</task-notification>"),
        ]:
            rows = [
                {"type": "attachment", "uuid": "q1", "timestamp": "2026-12-23T07:42:33.110Z",
                 "attachment": {"type": "queued_command", "prompt": text, "source_uuid": "source-2",
                                "commandMode": mode,
                                **({"origin": {"kind": origin}} if origin else {})}},
            ]
            entries, queued, _ = self.history(rows)
            self.assertEqual([entry for entry in entries if entry["role"] == "user"], [])


class ClaudeQueueWithdrawalTest(unittest.TestCase):
    def history(self, rows):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "claude.jsonl"
            path.write_text("".join(json.dumps(value, ensure_ascii=False) + "\n" for value in rows),
                            encoding="utf-8")
            claude_history.cache_clear()
            return claude_history("sid", path, None)

    def test_popall_clears_withdrawn_prompts_and_only_edited_prompt_is_shown(self):
        first, second, edited = "第一条待提交", "第二条待提交", "第一条修改后重新提交"
        rows = [
            {"type": "queue-operation", "operation": "enqueue", "timestamp": "2026-12-23T07:51:42Z", "content": first},
            {"type": "queue-operation", "operation": "enqueue", "timestamp": "2026-12-23T07:52:09Z", "content": second},
            {"type": "queue-operation", "operation": "popAll", "timestamp": "2026-12-23T07:52:25Z", "content": first},
            {"type": "queue-operation", "operation": "popAll", "timestamp": "2026-12-23T07:52:25Z", "content": second},
            {"type": "queue-operation", "operation": "enqueue", "timestamp": "2026-12-23T07:52:32Z", "content": edited},
            {"type": "queue-operation", "operation": "remove", "timestamp": "2026-12-23T07:52:54Z", "content": edited},
            {"type": "attachment", "uuid": "edited-q", "timestamp": "2026-12-23T07:52:32Z",
             "attachment": {"type": "queued_command", "prompt": edited, "source_uuid": "edited-source",
                            "commandMode": "prompt", "origin": {"kind": "human"}}},
        ]
        entries, queued, _ = self.history(rows)
        self.assertEqual(queued, [])
        self.assertEqual([entry["text"] for entry in entries if entry["role"] == "user"], [edited])
        self.assertNotIn(first, json.dumps(entries, ensure_ascii=False))
        self.assertNotIn(second, json.dumps(entries, ensure_ascii=False))
