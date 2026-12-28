import base64
import contextlib
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import socket
import struct
import sys
import tempfile
import threading
import unittest
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import worker

HAS_AIOHTTP = importlib.util.find_spec("aiohttp") is not None
if HAS_AIOHTTP:
    import aiohttp.web as web
    import server

GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
SID = "01a2923e-524e-7643-bd82-3f9d9bea0929"


class FakeGoalDaemon:
    """Unix WebSocket server that answers Codex app-server goal requests."""

    def __init__(self, extra=None):
        self.extra = extra or (lambda message: [])
        self.requests = []
        self.client_reply = threading.Event()
        self.fail = {}
        self.goal = None
        self.directory = tempfile.TemporaryDirectory()
        self.path = Path(self.directory.name) / "app-server.sock"
        self.server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.server.bind(str(self.path))
        self.server.listen(4)
        self.closed = False
        self.thread = threading.Thread(target=self.serve, daemon=True)
        self.thread.start()

    def close(self):
        self.closed = True
        self.server.close()
        self.directory.cleanup()

    def serve(self):
        while not self.closed:
            try:
                conn, _ = self.server.accept()
            except OSError:
                return
            threading.Thread(target=self.client, args=(conn,), daemon=True).start()

    def client(self, conn):
        with conn:
            head = b""
            while b"\r\n\r\n" not in head:
                chunk = conn.recv(4096)
                if not chunk:
                    return
                head += chunk
            head, buffer = head.split(b"\r\n\r\n", 1)
            key = next(line.split(b":", 1)[1].strip() for line in head.split(b"\r\n")
                       if line.lower().startswith(b"sec-websocket-key")).decode()
            accept = base64.b64encode(hashlib.sha1((key + GUID).encode()).digest())
            conn.sendall(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n"
                         b"Connection: Upgrade\r\nSec-WebSocket-Accept: " + accept + b"\r\n\r\n")

            def read(size):
                nonlocal buffer
                while len(buffer) < size:
                    chunk = conn.recv(4096)
                    if not chunk:
                        raise OSError("closed")
                    buffer += chunk
                data, buffer = buffer[:size], buffer[size:]
                return data

            while True:
                try:
                    first, second = read(2)
                    size = second & 0x7F
                    if size == 126:
                        size, = struct.unpack("!H", read(2))
                    elif size == 127:
                        size, = struct.unpack("!Q", read(8))
                    mask = read(4) if second & 0x80 else None
                    payload = read(size)
                except OSError:
                    return
                if mask:
                    payload = bytes(byte ^ mask[i % 4] for i, byte in enumerate(payload))
                if (first & 0x0F) == 0x8:
                    return
                if (first & 0x0F) != 0x1:
                    continue
                message = json.loads(payload.decode())
                self.requests.append(message)
                if "id" in message and "method" not in message:
                    self.client_reply.set()
                try:
                    for reply in self.answer(message):
                        self.push(conn, reply)
                except OSError:
                    return

    def push(self, conn, value):
        payload = json.dumps(value, ensure_ascii=False).encode()
        size = len(payload)
        head = bytes([0x81])
        if size < 126:
            head += bytes([size])
        elif size < 65536:
            head += bytes([126]) + struct.pack("!H", size)
        else:
            head += bytes([127]) + struct.pack("!Q", size)
        conn.sendall(head + payload)

    def answer(self, message):
        method = message.get("method")
        if method == "initialize":
            return [{"id": message["id"], "result": {"userAgent": "fake-codex"}}]
        extra = self.extra(message)
        if not message.get("id"):
            return extra
        if method in self.fail:
            return extra + [{"id": message["id"], "error": self.fail[method]}]
        if method == "thread/goal/get":
            result = {"goal": self.goal}
        elif method == "thread/goal/set":
            params = message["params"]
            self.goal = {**(self.goal or {"createdAt": 1, "timeUsedSeconds": 0, "tokensUsed": 0}),
                         "threadId": params["threadId"], "updatedAt": 2,
                         "objective": params.get("objective", (self.goal or {}).get("objective", "")),
                         "status": params.get("status", (self.goal or {}).get("status", "active"))}
            result = {"goal": self.goal}
        elif method == "thread/goal/clear":
            self.goal = None
            result = {"cleared": True}
        else:
            return [{"id": message["id"], "error": {"code": -32601, "message": "Method not found"}}]
        return extra + [{"method": "thread/goal/updated", "params": {"threadId": message["params"]["threadId"],
                                                                    "goal": self.goal}},
                        {"id": message["id"], "result": result}]

    def methods(self):
        return [message.get("method") for message in self.requests if message.get("method")]


class CodexGoalWorkerTests(unittest.TestCase):
    def setUp(self):
        self.daemon = FakeGoalDaemon()
        self.addCleanup(self.daemon.close)
        state = patch.object(worker, "STATE", Path(self.daemon.directory.name))
        state.start()
        self.addCleanup(state.stop)
        self.real_endpoints = worker.codex_goal_endpoints
        patcher = patch.object(worker, "codex_goal_endpoints", return_value=[self.daemon.path])
        patcher.start()
        self.addCleanup(patcher.stop)

    def goal(self, action, objective=None):
        args = {"id": SID, "action": action}
        if objective is not None:
            args["objective"] = objective
        return worker.codex_goal(args)

    def request(self, method):
        return next(message for message in self.daemon.requests if message.get("method") == method)

    def test_set_initializes_and_registers_an_active_goal(self):
        result = self.goal("set", "  完成实验\n并汇报  ")
        self.assertEqual(result["goal"]["status"], "active")
        self.assertEqual(result["goal"]["objective"], "完成实验\n并汇报")
        initialize = self.request("initialize")
        self.assertEqual(initialize["id"], 1)
        self.assertEqual(initialize["params"]["clientInfo"]["name"], "vibe-anywhere")
        self.assertTrue(initialize["params"]["capabilities"]["experimentalApi"])
        self.assertIn({"method": "initialized"}, self.daemon.requests)
        call = self.request("thread/goal/set")
        self.assertEqual(call["params"], {"threadId": SID, "objective": "完成实验\n并汇报",
                                          "status": "active", "origin": "user"})

    def test_management_actions_map_to_goal_rpcs(self):
        self.goal("set", "原目标")
        self.daemon.requests.clear()
        self.assertEqual(self.goal("pause")["goal"]["status"], "paused")
        self.assertEqual(self.request("thread/goal/set")["params"],
                         {"threadId": SID, "status": "paused", "origin": "user"})
        self.daemon.requests.clear()
        self.assertEqual(self.goal("resume")["goal"]["status"], "active")
        self.assertEqual(self.request("thread/goal/set")["params"],
                         {"threadId": SID, "status": "active", "origin": "user"})
        self.daemon.requests.clear()
        self.assertEqual(self.goal("edit", "新目标")["goal"]["objective"], "新目标")
        self.assertEqual(self.request("thread/goal/set")["params"],
                         {"threadId": SID, "objective": "新目标", "origin": "user", "status": "active"})
        self.daemon.requests.clear()
        self.assertEqual(self.goal("get")["goal"]["objective"], "新目标")
        self.assertEqual(self.request("thread/goal/get")["params"], {"threadId": SID})
        self.daemon.requests.clear()
        self.assertEqual(self.goal("clear"), {"cleared": True})
        self.assertEqual(self.request("thread/goal/clear")["params"],
                         {"threadId": SID, "origin": "user"})

    def test_replacing_even_the_same_text_resets_time_on_one_connection(self):
        for action in ("set", "edit"):
            self.goal("set", "原目标")
            self.daemon.goal.update(timeUsedSeconds=21549, tokensUsed=200, createdAt=0)
            revision = self.goal("get")["goal"]["revision"]
            self.daemon.goal.update(timeUsedSeconds=21550, updatedAt=12)
            self.daemon.requests.clear()
            result = worker.codex_goal({"id": SID, "action": action, "objective": "原目标", "expected": revision})
            self.assertTrue(result["replaced"])
            self.assertEqual(result["goal"]["timeUsedSeconds"], 0)
            self.assertEqual(result["goal"]["createdAt"], 1)
            self.assertEqual(self.daemon.methods(), ["initialize", "initialized"] +
                             ["thread/goal/" + op for op in ("get", "clear", "get", "set", "get")])

    def test_pause_and_resume_preserve_usage_and_stale_replacement_is_rejected(self):
        self.goal("set", "原目标")
        self.daemon.goal.update(timeUsedSeconds=109)
        version = self.goal("get")["goal"]["revision"]
        self.assertEqual(self.goal("pause")["goal"]["timeUsedSeconds"], 109)
        for action in ("clear", "set", "resume"):
            with self.assertRaisesRegex(ValueError, "已变更"):
                worker.codex_goal({"id": SID, "action": action, "objective": "替换", "expected": version})
        self.assertEqual(self.goal("resume")["goal"]["timeUsedSeconds"], 109)
        self.assertNotIn("thread/goal/clear", self.daemon.methods())

    def test_failed_clear_never_sets_and_failed_set_reports_partial_result(self):
        self.goal("set", "原目标")
        self.daemon.requests.clear()
        self.daemon.fail = {"thread/goal/clear": {"message": "clear failed"}}
        with self.assertRaisesRegex(ValueError, "clear failed"):
            self.goal("set", "替换")
        self.assertNotIn("thread/goal/set", self.daemon.methods())
        self.daemon.fail = {"thread/goal/set": {"message": "set failed"}}
        with self.assertRaisesRegex(ValueError, "旧目标已清除"):
            self.goal("set", "替换")
        self.assertIsNone(self.daemon.goal)
        self.assertEqual(self.daemon.methods().count("thread/goal/set"), 1)

    def test_clear_must_be_verified_and_disconnect_does_not_retry(self):
        calls = []
        def send(name, params, ident):
            calls.append(name)
            if name.endswith("clear"):
                return {"cleared": True}
            return {"goal": {"threadId": SID, "objective": "原目标", "status": "active"}}
        with self.assertRaisesRegex(ValueError, "未确认目标已清除"):
            worker.manage_codex_goal(send, SID, "set", "新目标", None)
        self.assertNotIn("thread/goal/set", calls)
        @contextlib.contextmanager
        def channel(*args, **kwargs):
            def disconnected(name, params, ident):
                if name.endswith("clear"):
                    raise OSError("socket closed")
                return send(name, params, ident)
            yield disconnected
        with patch.object(worker, "codex_app_connection", channel), patch.object(worker, "agent_rpc") as fallback:
            with self.assertRaisesRegex(ValueError, "未确认目标更新"):
                self.goal("set", "新目标")
            fallback.assert_not_called()

    def test_replacement_rejects_inherited_time_even_with_new_creation_date(self):
        before = {"threadId": SID, "status": "active", "objective": "原目标", "timeUsedSeconds": 21549, "createdAt": 1}
        after = {**before, "objective": "新目标", "createdAt": 2}
        reads = iter([before, None, after])
        def send(name, params, ident):
            return {"goal": next(reads)} if name.endswith("/get") else {}
        with self.assertRaisesRegex(ValueError, "未确认新目标已重新计时"):
            worker.manage_codex_goal(send, SID, "set", "新目标", None)

    def test_invalid_requests_are_rejected_before_connecting(self):
        cases = [
            ({"id": "not-a-thread", "action": "set", "objective": "x"}, "会话 ID 无效"),
            ({"id": SID, "action": "explode"}, "目标操作无效"),
            ({"id": SID, "action": "set"}, "请输入目标内容"),
            ({"id": SID, "action": "edit", "objective": "   "}, "请输入目标内容"),
            ({"id": SID, "action": "set", "objective": "x" * 4001}, "目标内容不能超过 4000 个字符"),
            ({"id": SID, "action": "set", "objective": "坏\x07目标"}, "目标含有控制字符"),
        ]
        for args, message in cases:
            with self.subTest(args=args), self.assertRaises(ValueError) as caught:
                worker.codex_goal(args)
            self.assertIn(message, str(caught.exception))
        self.assertEqual(self.daemon.requests, [])

    def test_notifications_and_daemon_requests_do_not_block_the_reply(self):
        daemon = FakeGoalDaemon(extra=lambda message: [
            {"method": "remoteControl/status/changed", "params": {"status": "disabled"}},
            {"id": 77, "method": "account/read", "params": {}},
        ] if message.get("method") == "thread/goal/get" else [])
        self.addCleanup(daemon.close)
        with patch.object(worker, "codex_goal_endpoints", return_value=[daemon.path]):
            self.assertEqual(worker.codex_goal({"id": SID, "action": "get"}), {"goal": None})
        self.assertTrue(daemon.client_reply.wait(2), "Daemon did not receive the client reply")
        self.assertIn({"id": 77, "error": {"code": -32601, "message": "Unsupported"}}, daemon.requests)

    def test_falls_back_to_the_next_endpoint_and_then_stdio(self):
        with patch.object(worker, "codex_goal_endpoints",
                          return_value=[Path("/nonexistent/app-server.sock"), self.daemon.path]):
            self.assertEqual(self.goal("get"), {"goal": None})

        @contextlib.contextmanager
        def fake_rpc(command, cwd, label, jsonrpc=False, timeout=22):
            calls = []

            def send(method, params=None, request_id=None, update=None):
                calls.append((method, params, request_id))
                if request_id == 2:
                    return {"goal": None}
            yield send
            fake_rpc.calls = calls

        with patch.object(worker, "codex_goal_endpoints", return_value=[]), \
                patch.object(worker, "agent_rpc", fake_rpc):
            self.assertEqual(self.goal("get"), {"goal": None})
        self.assertIn(("thread/goal/get", {"threadId": SID}, 2), fake_rpc.calls)

    def test_control_socket_symlink_is_discovered(self):
        with tempfile.TemporaryDirectory() as home:
            control = Path(home) / "app-server-control"
            control.mkdir()
            (control / "app-server-control.sock").symlink_to(self.daemon.path)
            with patch.object(worker, "CODEX", Path(home)), \
                    patch.object(worker, "codex_supports_remote", return_value=True), \
                    patch.object(worker, "codex_goal_endpoints", self.real_endpoints), \
                    patch.object(worker, "codex_writer_daemon", return_value=None), \
                    patch.object(worker, "codex_daemon_endpoint", return_value=None):
                endpoints = list(self.real_endpoints(SID))
            self.assertEqual(endpoints, [self.daemon.path.resolve()])
            endpoint = "unix://" + str(self.daemon.path.resolve())
            with patch.object(worker, "CODEX", Path(home)), \
                    patch.object(worker, "codex_supports_remote", return_value=True):
                self.assertEqual(worker.codex_daemon_endpoint(), endpoint)
                self.assertEqual(list(self.real_endpoints(SID)), [self.daemon.path.resolve()])
            with patch.object(worker, "CODEX", Path(home)), \
                    patch.object(worker, "codex_supports_remote", return_value=False):
                self.assertIsNone(worker.codex_daemon_endpoint())

    def test_direct_goal_socket_does_not_require_cli_remote_flag(self):
        with patch.object(worker, "codex_writer_daemon", return_value=None) as writer, \
                patch.object(worker, "codex_control_endpoint", return_value=str(self.daemon.path)), \
                patch.object(worker, "codex_supports_remote") as probe:
            self.assertEqual(list(self.real_endpoints(SID)), [self.daemon.path.resolve()])
            writer.assert_called_once_with(SID, require_cli=False)
            probe.assert_not_called()

    def test_goal_read_skips_cli_probe_if_control_socket_succeeds(self):
        with patch.object(worker, "codex_goal_endpoints", self.real_endpoints), \
                patch.object(worker, "codex_writer_daemon", return_value=None), \
                patch.object(worker, "codex_control_endpoint", return_value=str(self.daemon.path)), \
                patch.object(worker, "codex_daemon_endpoint") as fallback:
            worker.codex_goal({"id": SID, "action": "get"})
            fallback.assert_not_called()

    def test_semantic_rpcs_errors_become_actionable_messages(self):
        cases = [
            ({"action": "get"}, {"code": -32603, "message": f"thread not found: {SID}"}, "先发送一条消息"),
            ({"action": "set", "objective": "目标"},
             {"code": -32603, "message": f"failed to record goal instruction: thread {SID} already has an active writer"},
             "未连接到共享服务"),
            ({"action": "set", "objective": "目标"}, {"code": -32601, "message": "Method not found"},
             "不支持 Goal 接口"),
            ({"action": "clear"}, {"code": -32603, "message": "No goal to clear"}, "没有可操作的目标"),
        ]
        for request, error, message in cases:
            self.daemon.fail = {f"thread/goal/{request['action']}" if request["action"] != "set" else "thread/goal/set":
                                error}
            with self.subTest(request=request), self.assertRaises(ValueError) as caught:
                worker.codex_goal({"id": SID, **request})
            self.assertIn(message, str(caught.exception))


class CodexLaunchTests(unittest.TestCase):
    def test_new_codex_sessions_use_the_shared_daemon(self):
        with tempfile.TemporaryDirectory() as directory:
            state = Path(directory)
            calls = []

            def fake_run(args, **kwargs):
                calls.append(args)
                return type("Result", (), {"returncode": 0, "stdout": "", "stderr": ""})()

            with patch.object(worker, "STATE", state), patch.object(worker, "run", fake_run), \
                    patch.object(worker, "codex_daemon_endpoint", return_value="unix:///tmp/codex-daemon-1/x"):
                item = worker.launch_terminal("codex", "new", None, Path(directory), None, [], [])
            self.assertEqual(item["kind"], "codex")
            script = calls[-1][-1]
            self.assertIn("--remote unix:///tmp/codex-daemon-1/x", script)
            self.assertIn("--no-alt-screen", script)

            calls.clear()
            with patch.object(worker, "STATE", state), patch.object(worker, "run", fake_run), \
                    patch.object(worker, "codex_daemon_endpoint", return_value=None):
                worker.launch_terminal("codex", "new", None, Path(directory), None, [], [])
            self.assertNotIn("--remote", calls[-1][-1])


class PostRequest:
    def __init__(self, payload):
        self.query = {}
        self.method = "POST"
        self.payload = payload

    async def json(self):
        return self.payload


@unittest.skipUnless(HAS_AIOHTTP, "requires server dependencies")
class CodexGoalRouteTests(unittest.IsolatedAsyncioTestCase):
    async def test_catalog_and_usage_reuse_separate_readers(self):
        calls = []

        async def request(channel, args):
            calls.append((channel, args))
            return {"result": {}}

        with patch.dict(server.CATALOG_CHANNELS, {}, clear=True), \
                patch.dict(server.USAGE_CHANNELS, {}, clear=True), \
                patch.object(server.ReadChannel, "request", request):
            for op in ("catalog", "capabilities"):
                await server.work("local", op, {})
            for _ in range(2):
                await server.work("local", "agent-info", {"kind": "codex", "id": SID,
                                                           "refresh": True, "live_only": True})
            self.assertIs(calls[0][0], calls[1][0])
            self.assertIs(calls[2][0], calls[3][0])
            self.assertIsNot(calls[1][0], calls[2][0])
            self.assertEqual(calls[2][1], {"id": SID, "live_only": True})

    async def test_only_get_reuses_the_read_channel(self):
        with patch.dict(server.GOAL_CHANNELS, {}, clear=True), \
                patch.object(server.ReadChannel, "request", new=AsyncMock(return_value={"result": {"goal": None}})) as read, \
                patch.object(server, "capture", new=AsyncMock(return_value=(b'BRIDGE:{"result":{"goal":null}}', b"", 0))) as capture, \
                patch.object(server, "worker_command", return_value=["worker"]):
            for _ in range(2):
                self.assertEqual(await server.work("local", "codex-goal", {"id": SID, "action": "get"}), {"goal": None})
            self.assertEqual(server.goal_channel("local").stream, "goal")
            self.assertEqual(read.await_count, 2)
            read.assert_awaited_with({"id": SID})
            capture.assert_not_awaited()
            await server.work("local", "codex-goal", {"id": SID, "action": "pause"})
            capture.assert_awaited_once()
            self.assertEqual(read.await_count, 2)

    async def test_forwards_goal_actions_to_the_worker(self):
        payload = {"id": SID, "action": "set", "objective": "完成实验", "expected": "none"}
        with patch.object(server, "work", new=AsyncMock(return_value={"goal": {"status": "active"}})) as work:
            response = await server.codex_goal(PostRequest(payload))
        self.assertEqual(json.loads(response.body), {"goal": {"status": "active"}})
        work.assert_awaited_once_with("local", "codex-goal", payload)

    async def test_invalid_payloads_are_rejected(self):
        cases = [
            {"id": "bad", "action": "set", "objective": "x"},
            {"id": SID, "action": "explode"},
            {"id": SID, "action": "set", "objective": 5},
            {"id": SID, "action": "set", "objective": "x" * 4001},
        ]
        for payload in cases:
            with self.subTest(payload=payload), self.assertRaises(web.HTTPBadRequest):
                await server.codex_goal(PostRequest(payload))


if __name__ == "__main__":
    unittest.main()
