from pathlib import Path
from subprocess import CompletedProcess
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import worker


class TerminalStateTests(unittest.TestCase):
    def test_confirm_exit_only_for_a_dead_missing_or_mismatched_pane(self):
        token = "w_" + "a" * 32
        cases = [
            (token, 0, f"{token}\t0\n", "", False),
            (token, 0, f"{token}\t1\n", "", True),
            (token, 1, "", "can't find pane: " + token, True),
            (token, 1, "", "error: temporary transport failure", False),
            (token, 0, "", "", False),
            ("t.1.2.3", 0, "$1.@2.%3\t0\n", "", False),
            ("t.1.2.3", 0, "$1.@9.%3\t0\n", "", True),
        ]
        for value, code, stdout, stderr, exited in cases:
            result = CompletedProcess([], code, stdout, stderr)
            with self.subTest(stdout=stdout, stderr=stderr), patch.object(worker, "run", return_value=result):
                self.assertEqual(worker.terminal_exited({"token": value}), {"exited": exited})

    def test_empty_tmux_display_checks_the_exact_managed_session(self):
        token = "w_" + "a" * 32
        display = CompletedProcess([], 0, "", "")
        checks = [
            (CompletedProcess([], 0, "", ""), False),
            (CompletedProcess([], 1, "", f"can't find session: {token}"), True),
            (CompletedProcess([], 1, "", "tmux temporarily unavailable"), False),
        ]
        for exists, exited in checks:
            with self.subTest(stderr=exists.stderr), patch.object(worker, "run", side_effect=[display, exists]) as run:
                self.assertEqual(worker.terminal_exited({"token": token}), {"exited": exited})
                self.assertEqual(run.call_args.args[0][-3:], ["has-session", "-t", "=" + token])
