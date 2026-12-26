import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
HAS_AIOHTTP = importlib.util.find_spec("aiohttp") is not None
if HAS_AIOHTTP:
    import server


@unittest.skipUnless(HAS_AIOHTTP, "requires server dependencies")
class WorkerCommandTests(unittest.TestCase):
    def test_agy_usage_uses_configured_command_without_a_model_prompt(self):
        with tempfile.TemporaryDirectory() as home:
            env = {"HOME": home, "PATH": os.environ["PATH"], "VIBE_ANYWHERE_AGY": "demo_agy"}
            Path(home, ".bashrc").write_text(
                "demo_agy() { [[ \"$*\" == 'usage --json' ]] || return 1\n"
                "echo '{\"command\":{\"name\":\"usage\",\"data\":{\"groups\":[{\"name\":\"Gemini\","
                "\"buckets\":[{\"window\":\"5h\",\"remaining_fraction\":0.5}]}]}}}'; }\n")
            with patch.object(server, "STATE", Path(home)):
                cmd = server.worker_command("agent-info", dict(kind="agy", id="", refresh=True))
            out = subprocess.check_output(cmd, env=env, stdin=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, timeout=12)
            data = json.loads(out.split("BRIDGE:")[-1])["result"]
            self.assertTrue(data["live"])
            self.assertEqual(data["windows"][0]["remaining"], 50)

    def test_standard_cli_names_and_explicit_overrides(self):
        with tempfile.TemporaryDirectory() as home:
            env = {"HOME": home, "PATH": os.environ["PATH"]}
            rc = Path(home, ".bashrc")
            rc.write_text("demo_codex() { :; }\ndemo_agy() { :; }\n")
            with patch.object(server, "STATE", Path(home)):
                command = server.worker_command("capabilities", {})
            def commands():
                raw = subprocess.check_output(command, env=env, stdin=subprocess.DEVNULL,
                                              stderr=subprocess.PIPE, text=True)
                agents = json.loads(raw.split("BRIDGE:")[-1])["result"]
                return [agents[k]["command"] for k in ("codex", "claude", "agy")]
            self.assertEqual(commands(), ["codex", "claude", "agy"])
            env.update(VIBE_ANYWHERE_CODEX="demo_codex", VIBE_ANYWHERE_CLAUDE="my-claude",
                       VIBE_ANYWHERE_AGY="demo_agy")
            self.assertEqual(commands(), ["demo_codex", "my-claude", "demo_agy"])

    def test_plain_shell_launch_skips_the_interactive_wrapper(self):
        command = server.worker_command("launch", {"kind": "shell", "mode": "new"})
        self.assertEqual(command[1], str(server.WORKER))

    def test_resolve_path_skips_the_interactive_wrapper(self):
        command = server.worker_command("resolve-path", {"path": "README.md"})
        self.assertEqual(command[1], str(server.WORKER))


if __name__ == "__main__":
    unittest.main()
