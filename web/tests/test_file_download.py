import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import worker

HAS_AIOHTTP = importlib.util.find_spec("aiohttp") is not None
if HAS_AIOHTTP:
    from aiohttp import web
    from aiohttp.test_utils import make_mocked_request
    import server


@unittest.skipUnless(HAS_AIOHTTP, "requires server dependencies")
class DownloadRangeTests(unittest.TestCase):
    """Range negotiation that lets the Mac and Android clients resume interrupted downloads."""

    @staticmethod
    def request(headers, method="GET"):
        return SimpleNamespace(method=method, headers=headers)

    def test_ranges_need_the_matching_revision(self):
        size, tag = 100, '"rev1"'
        self.assertEqual(server.download_range(self.request({}), size, tag), (0, size, False))
        self.assertEqual(server.download_range(self.request({"Range": "bytes=40-"}), size, tag),
                         (40, size, True))
        self.assertEqual(server.download_range(self.request({"Range": "bytes=40-49", "If-Range": tag}),
                                               size, tag), (40, 50, True))
        self.assertEqual(server.download_range(self.request({"Range": "bytes=-25", "If-Range": tag}),
                                               size, tag), (75, size, True))
        # A changed file or another validator restarts from the beginning instead of mixing revisions.
        self.assertEqual(server.download_range(self.request({"Range": "bytes=40-", "If-Range": '"old"'}),
                                               size, tag), (0, size, False))
        self.assertEqual(server.download_range(self.request({"Range": "bytes=40-"}, method="HEAD"),
                                               size, tag), (0, size, False))
        for invalid in ("bytes=100-", "bytes=50-20", "items=0-1", "bytes=-0", "bytes=a-b"):
            with self.subTest(invalid=invalid), self.assertRaises(web.HTTPRequestRangeNotSatisfiable):
                server.download_range(self.request({"Range": invalid, "If-Range": tag}), size, tag)


class DownloadWorkerTests(unittest.TestCase):
    """The worker streams BRIDGE-FILE metadata followed by the requested byte range."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "分析 报告.bin"
        self.payload = bytes((index * 31 + 7) % 256 for index in range(10000))
        self.path.write_bytes(self.payload)

    def run_download(self, path, request=None):
        output = io.BytesIO()
        incoming = io.BytesIO(b"" if request is None else json.dumps(request).encode("ascii"))
        stdout = io.TextIOWrapper(output, encoding="utf-8")
        stdin = io.TextIOWrapper(incoming, encoding="utf-8")
        with patch.object(worker.sys, "stdout", stdout), patch.object(worker.sys, "stdin", stdin):
            try:
                worker.download_file({"path": str(path)})
            finally:
                stdout.flush()
        return output.getvalue()

    def test_metadata_and_resumed_range_match_the_file(self):
        raw = self.run_download(self.path)
        line, separator, body = raw.partition(b"\n")
        self.assertTrue(line.startswith(b"BRIDGE-FILE:"), line)
        self.assertEqual(separator, b"\n")
        self.assertEqual(body, b"")
        info = json.loads(line[len(b"BRIDGE-FILE:"):])
        self.assertEqual(info["size"], len(self.payload))
        self.assertEqual(info["name"], self.path.name)
        self.assertEqual(info["revision"], worker.file_revision(os.stat(self.path)))

        raw = self.run_download(self.path, [1234, 4321])
        line, _, body = raw.partition(b"\n")
        self.assertEqual(json.loads(line[len(b"BRIDGE-FILE:"):]), info)
        self.assertEqual(body, self.payload[1234:4321])

    def test_invalid_ranges_and_missing_files(self):
        for request in ([-1, 10], [10, 9], [0, len(self.payload) + 1]):
            with self.subTest(request=request), self.assertRaises(ValueError):
                self.run_download(self.path, request)
        missing = self.path.with_name("不存在.bin")
        self.assertEqual(self.run_download(missing), b'BRIDGE-FILE:{"unavailable":true}\n')


class FakeSource:
    """Stands in for the worker subprocess streaming one requested byte range."""

    def __init__(self, payload, revision="rev1", fail_after=None, name="报告.bin", chunk=4):
        self.payload, self.revision, self.fail_after = payload, revision, fail_after
        self.name, self.chunk = name, chunk
        self.start = self.end = self.sent = 0
        self.ranges = []
        self.stdin = self.Stdin(self)

    class Stdin:
        def __init__(self, outer):
            self.outer = outer

        def write(self, data):
            start, end = json.loads(data)
            self.outer.ranges.append((start, end))
            self.outer.start, self.outer.end, self.outer.sent = start, end, 0

        async def drain(self):
            pass

        def close(self):
            pass

    @property
    def stdout(self):
        outer = self

        class Out:
            async def read(self, limit):
                if outer.fail_after is not None and outer.sent >= outer.fail_after:
                    raise OSError("interrupted")
                position = outer.start + outer.sent
                if position >= outer.end:
                    return b""
                size = min(limit, outer.end - position, outer.chunk)
                data = outer.payload[position:position + size]
                outer.sent += len(data)
                return data

        return Out()


class Transport:
    def __init__(self):
        self.closed = False

    def is_closing(self):
        return self.closed

    def close(self):
        self.closed = True

    def get_extra_info(self, name, default=None):
        return default


async def no_sleep(_delay):
    pass


@unittest.skipUnless(HAS_AIOHTTP, "requires server dependencies")
class DownloadApiTests(unittest.IsolatedAsyncioTestCase):
    payload = b"hello world"

    @staticmethod
    def written(response):
        return b"".join(call.args[0] for call in response._payload_writer.mock_calls
                        if call[0] == "write")

    @contextlib.asynccontextmanager
    async def sources(self, *specs):
        created = []

        @contextlib.asynccontextmanager
        async def source(_args):
            item = FakeSource(**specs[min(len(created), len(specs) - 1)])
            created.append(item)
            yield item, {"size": len(item.payload), "name": item.name, "revision": item.revision}

        yield source, created

    async def download(self, specs, headers=None):
        transport = Transport()
        async with self.sources(*specs) as (source, created):
            with patch.object(server, "file_source", source), patch.object(server, "LOG"), \
                    patch.object(server.asyncio, "sleep", no_sleep):
                request = make_mocked_request("GET", "/api/file-download?path=/data.bin",
                                              headers=headers, transport=transport)
                response = await server.file_download(request)
        return response, created, transport

    async def test_partial_content_resumes_from_the_requested_offset(self):
        response, created, transport = await self.download(
            [{"payload": self.payload}], headers={"Range": "bytes=4-7", "If-Range": '"rev1"'})
        self.assertEqual(response.status, 206)
        self.assertEqual(response.headers["Content-Range"], "bytes 4-7/11")
        self.assertEqual(response.headers["Content-Length"], "4")
        self.assertEqual(response.headers["Accept-Ranges"], "bytes")
        self.assertEqual(response.headers["ETag"], '"rev1"')
        self.assertIn("attachment", response.headers["Content-Disposition"])
        self.assertEqual(created[0].ranges, [(4, 8)])
        self.assertEqual(self.written(response), b"o wo")
        self.assertFalse(transport.closed)

    async def test_interrupted_transfer_retries_from_the_last_written_byte(self):
        response, created, transport = await self.download(
            [{"payload": self.payload, "fail_after": 5}, {"payload": self.payload}])
        self.assertEqual(response.status, 200)
        self.assertEqual(response.headers["Content-Length"], str(len(self.payload)))
        self.assertEqual([item.ranges for item in created], [[(0, 11)], [(8, 11)]])
        self.assertEqual(self.written(response), self.payload)
        self.assertFalse(transport.closed)

    async def test_changed_source_aborts_the_partial_response(self):
        response, created, transport = await self.download(
            [{"payload": self.payload, "fail_after": 5},
             {"payload": b"hello again", "revision": "rev2"}])
        self.assertEqual(response.status, 200)
        self.assertEqual(self.written(response), b"hello wo")
        self.assertLess(len(self.written(response)), len(self.payload))
        self.assertTrue(transport.closed)


@unittest.skipUnless(HAS_AIOHTTP, "requires server dependencies")
class FolderActionTests(unittest.IsolatedAsyncioTestCase):
    async def test_folder_validation_and_favorites(self):
        req = make_mocked_request("POST", "/api/file-actions")
        self.enterContext(patch.object(server, "get_host", return_value="host"))
        body = self.enterContext(patch.object(server, "parse_body"))
        work = self.enterContext(patch.object(server, "work"))
        other = [{"host": "host", "path": "/work/docs2/a"}, {"host": "other", "path": "/work/docs/a"}]
        self.enterContext(patch.object(server, "load_file_favorites",
                                       return_value=[{"host": "host", "path": "/work/docs/a"}, *other]))
        write = self.enterContext(patch.object(server, "write_state_json"))
        args = dict(action="delete", folder=True, paths=["/work/docs"], confirmed=True)
        for invalid in (dict(confirmed=1), dict(paths=["/work/docs/.."]), dict(paths=["/"]),
                        dict(paths=["/work/docs", "/work/b"]), dict(folder=1), dict(action="move")):
            body.return_value = {**args, **invalid}
            with self.assertRaises(web.HTTPBadRequest):
                await server.file_actions(req)
        work.assert_not_called()
        body.return_value = dict(args, action="rename", name="reports", confirmed=False)
        work.return_value = {"path": "/work/reports"}
        await server.file_actions(req)
        write.assert_called_once_with("file-favorites.json", [{"host": "host", "path": "/work/reports/a"}, *other])
        body.return_value = args
        work.return_value = {"deleted": args["paths"], "failures": []}
        await server.file_actions(req)
        work.assert_called_with("host", "file-actions", dict(args, name=None))
        write.assert_called_with("file-favorites.json", other)


if __name__ == "__main__":
    unittest.main()
