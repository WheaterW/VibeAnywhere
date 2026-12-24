import importlib.util
from contextlib import asynccontextmanager
import json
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


class ImageFilePreviewTests(unittest.TestCase):
    def test_common_image_extensions_return_image_metadata_without_text_decoding(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            for name in ("chart.png", "photo.JPG", "scan.jpeg", "anim.gif", "icon.ico",
                         "diagram.svg", "bitmap.bmp", "vector.webp", "wide.avif", "alias.jfif"):
                path = root / name
                path.write_bytes(b"\x89PNG\r\n\x1a\n\x00\x01binary-data")
                result = worker.preview_file({"path": str(path)})
                self.assertEqual(result["kind"], "image", name)
                self.assertEqual(result["path"], str(path.resolve()))
                self.assertEqual(result["size"], path.stat().st_size)
                self.assertEqual(len(result["revision"]), 64)


@unittest.skipUnless(HAS_AIOHTTP, "requires server dependencies")
class ImageApiTests(unittest.IsolatedAsyncioTestCase):
    async def test_common_images_are_served_inline_with_a_sandbox(self):
        @asynccontextmanager
        async def source(args):
            yield None, {"size": 40, "name": args["path"], "revision": "fixture"}

        expected = {
            "chart.png": "image/png", "photo.JPG": "image/jpeg", "scan.jpeg": "image/jpeg",
            "scan.jfif": "image/jpeg", "pixel.webp": "image/webp", "anim.gif": "image/gif",
            "bitmap.bmp": "image/bmp", "vector.svg": "image/svg+xml", "wide.avif": "image/avif",
        }
        with patch.object(server, "file_source", source):
            for path, content_type in expected.items():
                with self.subTest(path=path):
                    response = await server.file_image(make_mocked_request("HEAD", "/api/file-image?path=" + path))
                    self.assertEqual(response.content_type, content_type)
                    self.assertIn("sandbox", response.headers["Content-Security-Policy"])
                    self.assertNotIn("Content-Disposition", response.headers)
            with self.assertRaises(web.HTTPUnsupportedMediaType):
                await server.file_image(make_mocked_request("HEAD", "/api/file-image?path=archive.zip"))


if __name__ == "__main__":
    unittest.main()
