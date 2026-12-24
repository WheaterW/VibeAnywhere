import base64
from contextlib import asynccontextmanager
import importlib.util
import json
from pathlib import Path
import shutil
import struct
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import worker

HAS_POPPLER = all(shutil.which(name) for name in ("pdfinfo", "pdftoppm"))
HAS_AIOHTTP = importlib.util.find_spec("aiohttp") is not None
if HAS_AIOHTTP:
    from aiohttp import web
    from aiohttp.test_utils import make_mocked_request
    import server


def two_page_pdf():
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 600] /Resources <<>> /Contents 5 0 R >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 300] /Resources <<>> /Contents 5 0 R >>",
        b"<< /Length 22 >>\nstream\n0 0 1 rg 1 1 2 2 re f\nendstream",
    ]
    content = bytearray(b"%PDF-1.4\n")
    offsets = []
    for index, obj in enumerate(objects, 1):
        offsets.append(len(content))
        content.extend(f"{index} 0 obj\n".encode() + obj + b"\nendobj\n")
    xref = len(content)
    content.extend(b"xref\n0 6\n0000000000 65535 f \n")
    for offset in offsets:
        content.extend(f"{offset:010d} 00000 n \n".encode())
    content.extend(f"trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n{xref}\n%%EOF\n".encode())
    return content


def dimensions(page):
    image = base64.b64decode(page["image"], validate=True)
    return struct.unpack_from(">II", image, 16)


class PdfPreviewTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "测试文档.pdf"
        self.path.write_bytes(two_page_pdf())

    @unittest.skipUnless(HAS_POPPLER, "requires pdfinfo and pdftoppm")
    def test_poppler_single_page_detail_and_default_first(self):
        args = {"path": str(self.path)}
        first = worker.preview_file({**args, "first": 1})
        self.assertEqual((first["pages"], first["page"], dimensions(first)), (2, 1, (725, 1450)))
        self.assertEqual(dimensions(worker.preview_file({**args, "page": 2})), (1450, 725))
        detail = worker.preview_file({**args, "page": 2, "detail": True})
        self.assertEqual(detail["kind"], "pdf")
        self.assertEqual(dimensions(detail), (2400, 1200))
        with self.assertRaises(ValueError):
            worker.preview_file({**args, "page": 3, "detail": True})
        self.path.write_bytes(b"invalid PDF")
        self.assertEqual(worker.preview_file(args)["kind"], "unavailable")
        with self.assertRaises(ValueError):
            worker.preview_file({**args, "page": 1, "detail": True})

    def test_bounded_output_and_missing_renderer(self):
        args = {"path": str(self.path), "page": 1, "detail": True}
        with patch.object(worker.subprocess, "run", side_effect=FileNotFoundError):
            with self.assertRaisesRegex(ValueError, "Poppler"):
                worker.preview_file(args)

        def oversized(*args, stdout, **kwargs):
            stdout.truncate(worker.PDF_OUTPUT_LIMIT + 1)

        with patch.object(worker.subprocess, "run", side_effect=oversized):
            with self.assertRaisesRegex(ValueError, "渲染结果过大"):
                worker.preview_file(args)

    @unittest.skipUnless(HAS_POPPLER, "requires pdfinfo and pdftoppm")
    def test_pdf_cache_reuses_rendered_pages_until_the_source_changes(self):
        args = {"path": str(self.path)}
        with patch.object(worker, "preview_pdf", wraps=worker.preview_pdf) as render:
            original = worker.preview_file({**args, "first": 1})
            self.assertEqual(render.call_count, 2)
            self.assertEqual(worker.preview_file({**args, "page": 1})["image"], original["image"])
            self.assertEqual(worker.preview_file({**args, "first": 1}), original)
            self.assertEqual(render.call_count, 2)
            worker.preview_file({**args, "page": 1, "detail": True})
            worker.preview_file({**args, "page": 1, "detail": True})
            self.assertEqual(render.call_count, 3)
            self.path.write_bytes(two_page_pdf() + b"\n")
            replacement = worker.preview_file({**args, "first": 1})
            self.assertNotEqual(replacement["revision"], original["revision"])
            self.assertEqual(render.call_count, 5)

    def test_poppler_limits_do_not_raise_stricter_host_limits(self):
        limits = worker.resource
        with patch.object(limits, "getrlimit", side_effect=[(limits.RLIM_INFINITY, limits.RLIM_INFINITY), (512, 512)]), \
                patch.object(limits, "setrlimit") as apply:
            worker.pdf_process_limits()
        apply.assert_called_once_with(limits.RLIMIT_AS, (768 * 1024**2, limits.RLIM_INFINITY))


@unittest.skipUnless(HAS_AIOHTTP, "requires server dependencies")
class PdfApiTests(unittest.IsolatedAsyncioTestCase):
    async def test_detail_query_and_asset(self):
        def request(**query):
            return SimpleNamespace(query={"path": "/example.pdf", **query})

        for invalid in ({"detail": "1"}, {"detail": "1", "first": "1"}, {"detail": "2", "page": "1"},
                        {"detail": "1", "page": "0"}, {"detail": "1", "page": "1", "first": "2"}):
            with self.assertRaises(web.HTTPBadRequest):
                await server.file_preview(request(**invalid))
        with patch.object(server, "work", return_value={"kind": "pdf", "image": "image"}) as work:
            result = await server.file_preview(request(page="2", detail="1"))
            self.assertEqual(json.loads(result.body), {"kind": "pdf", "image": "image"})
            self.assertTrue(work.await_args.args[2]["detail"])
            await server.file_preview(request(first="1"))
            self.assertFalse(work.await_args.args[2]["detail"])
        asset = await server.assets(SimpleNamespace(match_info={"name": "pdf-reader.js"}))
        self.assertIsInstance(asset, web.FileResponse)

    async def test_svg_is_served_inline_with_a_sandbox(self):
        @asynccontextmanager
        async def source(args):
            yield None, {"size": 40, "name": args["path"], "revision": "fixture"}

        with patch.object(server, "file_source", source):
            response = await server.file_image(make_mocked_request("HEAD", "/api/file-image?path=chart.svg"))
            self.assertEqual(response.content_type, "image/svg+xml")
            self.assertIn("sandbox", response.headers["Content-Security-Policy"])
            self.assertNotIn("Content-Disposition", response.headers)
            with self.assertRaises(web.HTTPUnsupportedMediaType):
                await server.file_image(make_mocked_request("HEAD", "/api/file-image?path=chart.html"))

            download = await server.file_download(make_mocked_request("HEAD", "/api/file-download?path=chart.svg"))
            self.assertIn("attachment", download.headers["Content-Disposition"])


if __name__ == "__main__":
    unittest.main()
