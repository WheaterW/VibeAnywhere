"""Install a local bundle offline with this interpreter, then check its loopback service."""

import importlib.util
from pathlib import Path
import sys
import tempfile


def test_bundle(folder):
    spec = importlib.util.spec_from_file_location("bootstrap", folder / "bootstrap.py")
    bootstrap = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bootstrap)
    if bootstrap.suitable_python() != sys.executable:
        raise RuntimeError(f"Bootstrap did not select {sys.executable}")
    with tempfile.TemporaryDirectory() as temp:
        directory = Path(temp)
        release = directory / "release"
        release.mkdir()
        bootstrap.extract(folder / "server.tar.gz", release)
        entry = bootstrap.package_manifest(release)
        bootstrap.install_dependencies(release)
        bootstrap.smoke_test(entry, release, directory)
        print(f"CPython {sys.version.split()[0]} passed offline installation, /api/status and /")


if __name__ == "__main__":
    test_bundle(Path(sys.argv[1] if len(sys.argv) > 1 else "dist/remote").resolve())
