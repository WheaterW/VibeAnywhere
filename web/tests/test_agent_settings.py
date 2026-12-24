import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import agent_settings
import worker

HAS_AIOHTTP = importlib.util.find_spec("aiohttp") is not None
if HAS_AIOHTTP:
    import server

PROXY = {"mode": "http", "ip": "127.0.0.1", "port": 7890}


class ProxyTests(unittest.TestCase):
    def test_commands_are_single_names_without_shell_expressions(self):
        for invalid in ({"shell": "other"}, {"codex": "demo && bad"}, {"agy": "agy --flag"},
                        {"claude": "$(pwd)"}, {"codex": "../cmd"}, {"claude": 1}, ["name"]):
            with self.subTest(commands=invalid), self.assertRaises(ValueError):
                agent_settings.validate(dict(PROXY, commands=invalid))

    def test_reject_invalid_addresses_and_ports(self):
        for ip in ("", "127.0.0.1:80", "0.0.0.0", "::", "proxy; echo BAD", "http://example.org:80", "::1%1", None):
            with self.subTest(ip=ip), self.assertRaises(ValueError):
                agent_settings.validate(dict(PROXY, ip=ip))
        for port in (-1, 0, 65536, 1.0, "80", True, None):
            with self.subTest(port=port), self.assertRaises(ValueError):
                agent_settings.validate(dict(PROXY, port=port))

    def test_only_child_gets_proxy_and_off_clears_both_cases(self):
        variables = ["http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY", "ALL_PROXY", "all_proxy"]
        env = dict.fromkeys(variables, "previous")
        env.update(NO_PROXY="intranet.test", PATH=os.environ["PATH"])
        for config, url in [(PROXY, "http://127.0.0.1:7890"), (dict(PROXY, ip="::1"), "http://[::1]:7890"),
                            ({"mode": "off"}, None), ({"mode": "inherit"}, "previous")]:
            script = agent_settings.shell_prefix(config) + "env"
            raw = subprocess.check_output(["bash", "--norc", "-c", script], env=env, text=True)
            child = dict(line.split("=", 1) for line in raw.splitlines())
            for key in variables:
                expected = None if config["mode"] == "http" and key.lower() == "all_proxy" else url
                self.assertEqual(child.get(key), expected)
            if config["mode"] == "http":
                self.assertIn("127.0.0.1", child["no_proxy"])
                self.assertIn("intranet.test", child["NO_PROXY"])
        self.assertEqual(env["http_proxy"], "previous")

    def test_warm_launchers_pick_up_changes_without_touching_shell_or_old_daemon(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(worker, "STATE", Path(directory)), \
                patch.object(worker, "run", return_value=SimpleNamespace(returncode=0)) as run, \
                patch.object(worker, "codex_daemon_endpoint", return_value="unix:///tmp/example"):
            state = Path(directory)
            def launch(kind):
                worker.launch_terminal(kind, "new", None, state, None, [], [])
                return run.call_args.args[0][-1]
            self.assertIn("--remote", launch("codex"))
            for port in (8080, 9999):
                config = dict(PROXY, port=port, revision=str(port))
                (state / agent_settings.FILENAME).write_text(json.dumps(config))
                for kind in worker.KINDS:
                    script = launch(kind)
                    self.assertIn(f"HTTPS_PROXY=http://127.0.0.1:{port}", script)
                    self.assertNotIn("--remote", script)
                self.assertNotIn("PROXY", launch("shell"))

    def test_invalid_file_does_not_silently_fall_back(self):
        with tempfile.TemporaryDirectory() as directory:
            state = Path(directory)
            (state / agent_settings.FILENAME).write_text('{"mode":"http"}')
            with self.assertRaises(ValueError):
                agent_settings.read(state)


@unittest.skipUnless(HAS_AIOHTTP, "requires server dependencies")
class ProxySettingsTests(unittest.IsolatedAsyncioTestCase):
    async def request(self, data=None, host="local"):
        req = SimpleNamespace(query={"host": host}, method="POST" if data is not None else "GET",
                              json=AsyncMock(return_value=data))
        return json.loads((await server.configure_agents(req)).body)

    async def test_validate_wrappers_without_running_and_clear_them(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(server, "STATE", Path(directory)), \
                patch.dict(os.environ, HOME=directory), patch.object(server, "COMMAND_GENERATION", 0):
            state = Path(directory)
            rc = state / ".bashrc"
            rc.write_text("my_agent() { touch \"$HOME/ran\"; }\n")
            current = await self.request()
            config = dict(current, commands={"codex": "my_agent"})
            saved = await self.request(config)
            self.assertEqual(saved["commands"], config["commands"])
            self.assertEqual(server.COMMAND_GENERATION, 1)
            self.assertFalse((state / "ran").exists())
            with self.assertRaises(server.web.HTTPBadRequest):
                await self.request(dict(saved, commands={"agy": "missing_cli_for_test_39278"}))
            self.assertEqual(await self.request(), saved)
            with self.assertRaises(server.web.HTTPConflict):
                await self.request(config)
            cleared = await self.request(dict(saved, commands={}))
            self.assertEqual(cleared["commands"], {})
            self.assertEqual(server.COMMAND_GENERATION, 2)

    async def test_devices_share_account_settings_and_reject_stale_writes(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(server, "STATE", Path(directory)):
            first = await self.request()
            self.assertEqual(first["mode"], "inherit")
            saved = await self.request(dict(PROXY, revision=first["revision"]))
            self.assertEqual(saved, await self.request())
            self.assertEqual(saved, agent_settings.read(Path(directory)))
            with self.assertRaises(server.web.HTTPConflict):
                await self.request(first)
            with self.assertRaises(server.web.HTTPBadRequest):
                await self.request(dict(saved, port=65536))
            with self.assertRaises(server.web.HTTPForbidden):
                await self.request(saved, host="different")
            self.assertEqual(saved, await self.request())
            other = agent_settings.read(Path(directory, "other"))
            self.assertEqual(other["mode"], "inherit")
            cleared = await self.request(dict(saved, mode="inherit"))
            self.assertNotIn("ip", cleared)
            self.assertNotIn("port", cleared)
