import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import android_release


class AndroidReleaseTests(unittest.TestCase):
    def setUp(self):
        workspace = tempfile.TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.path = Path(workspace.name) / "android-updates"
        self.apk = b"synthetic Android archive bytes"
        self.release = {
            "packageName": "app.vibeanywhere.android", "versionCode": 1,
            "versionName": "0.1.0-beta.4", "size": len(self.apk),
            "sha256": hashlib.sha256(self.apk).hexdigest(),
        }

    def test_only_current_standalone_release_can_be_served(self):
        android_release.publish(self.path, self.release, io.BytesIO(self.apk))
        info, output = io.StringIO(), io.BytesIO()

        class Output:
            buffer = output

        with patch.object(sys, "stdout", info):
            android_release.serve("vibe-anywhere-update-info", self.path)
        self.assertEqual(json.loads(info.getvalue()), self.release)
        filename = android_release.filename(self.release)
        with patch.object(sys, "stdout", Output()):
            android_release.serve("vibe-anywhere-update-apk:" + filename, self.path)
        self.assertEqual(output.getvalue(), self.apk)
        for unsupported in (
            "agent-session-update-info", "agent-session-update-apk:" + filename,
            "vibe-anywhere-update-apk:../latest.json", "vibe-anywhere-update-apk:unpublished.apk",
        ):
            with self.subTest(command=unsupported):
                with self.assertRaises(ValueError):
                    android_release.serve(unsupported, self.path)

    def test_reject_wrong_package_or_bad_digest(self):
        with self.assertRaises(ValueError):
            android_release.publish(self.path, {**self.release, "packageName": "app.vibeanywhere.beta"},
                                    io.BytesIO(self.apk))
        with self.assertRaisesRegex(ValueError, "校验"):
            android_release.publish(self.path, {**self.release, "sha256": "0" * 64}, io.BytesIO(self.apk))
        self.assertFalse((self.path / "latest.json").exists())


if __name__ == "__main__":
    unittest.main()
