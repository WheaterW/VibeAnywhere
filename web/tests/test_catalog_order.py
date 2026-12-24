from pathlib import Path
from subprocess import CompletedProcess
import json
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import worker


class CatalogActivityTests(unittest.TestCase):
    def test_live_terminals_report_their_last_activity(self):
        token = "w_" + "a" * 32
        managed = json.dumps({"kind": "shell", "title": "终端 · 实验", "started": 1000})
        quiet = json.dumps({"kind": "shell", "title": "旧终端", "started": 900})
        broken = json.dumps({"kind": "shell", "title": "坏时间", "started": 950})
        sessions = (f"{token}\t\t123\t{managed}\t1700\n"
                    f"w_{'b' * 32}\t\t124\t{quiet}\t\n"
                    f"w_{'c' * 32}\t\t125\t{broken}\tbad\n")
        panes = "$1\t@2\t%3\tclaude\t/home/user\t456\t0\t1600\n"
        calls = []

        def run(args, **kwargs):
            calls.append(args)
            if "list-sessions" in args:
                return CompletedProcess(args, 0, sessions, "")
            if "list-panes" in args:
                return CompletedProcess(args, 0, panes, "")
            raise AssertionError(args)

        with patch.object(worker.shutil, "which", return_value="/usr/bin/tmux"), \
                patch.object(worker, "run", side_effect=run):
            items = {item["token"]: item for item in worker.tmux_list()}
        self.assertEqual(items[token]["updated"], 1700)
        # Older or odd tmux output falls back to the recorded start time.
        self.assertEqual(items["w_" + "b" * 32]["updated"], 900)
        self.assertEqual(items["w_" + "c" * 32]["updated"], 950)
        self.assertEqual(items["t.1.2.3"]["updated"], 1600)
        self.assertIn("#{session_activity}", calls[0][-1])
        self.assertIn("#{session_activity}", calls[1][-1])
