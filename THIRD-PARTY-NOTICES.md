# Third-party notices

[Home](README.en.md)

This file is a summary of the direct third-party dependencies used by Vibe Anywhere and the
locations of their license texts. It does not replace the license texts themselves. Transitive
dependencies are covered by the generated notices in the distributed artifacts.

## JavaScript (bundled in the web UI / remote bundle)

| Package | Version | License |
| --- | --- | --- |
| `@xterm/xterm` | 5.5.0 | MIT |
| `@xterm/addon-fit` | 0.10.0 | MIT |
| `dompurify` | 3.5.0 | MPL-2.0 OR Apache-2.0 |
| `katex` | 0.19.1 | MIT |
| `marked` | 18.3.0 | MIT |
| `mermaid` | 12.4.1 | MIT |

The locked npm dependency tree includes additional transitive packages. The `scripts/assemble-remote.py`
build step copies each installed npm package's `package.json` license field and its license/notice
files into `server.tar.gz` under `third-party/npm/`. Notable transitive terms:

- `elkjs` 0.12.2: EPL-2.0 OR GPL-3.0-or-later — it is not relicensed as Apache-2.0.
- `khroma` 2.1.0: MIT (its package metadata uses a `license` file instead of a `license` field).
- `dompurify`: MPL-2.0 OR Apache-2.0.

## Python (remote service)

| Package | Version | License |
| --- | --- | --- |
| `aiohttp` | 3.14.5 | Apache-2.0 AND MIT |
| `aiohappyeyeballs` | 2.7.1 | PSF-2.0 |
| `aiosignal` | 1.4.0 | Apache-2.0 |
| `attrs` | 26.1.0 | MIT |
| `frozenlist` | 1.8.0 | Apache-2.0 |
| `idna` | 3.21 | BSD-3-Clause |
| `async-timeout` | 5.0.1 (Python 3.10) | Apache-2.0 |
| `pip` | 26.3.1 (offline installer) | MIT and vendored dependencies |
| `multidict` | 7.2.1 / 7.1.0 (Python 3.10) | Apache-2.0 |
| `propcache` | 0.5.4 | Apache-2.0 |
| `typing_extensions` | 4.16.0 | PSF-2.0 |
| `yarl` | 1.25.1 | Apache-2.0 |

License texts are included inside the wheels in `server.tar.gz`'s `wheelhouse/` (typically under
`*.dist-info/licenses/`). The `packaging/requirements*.lock` files and `packaging/installer.lock` pin versions and hashes.

## iOS and iPadOS

SwiftNIO and SwiftNIO SSH provide SSH and networking. The [Swift package lock](ios/Package.resolved)
lists the exact revisions of these libraries and their dependencies. The IPA build includes
each package's license and notices in `Payload/VibeAnywhere.app/Legal/`, alongside the project
license, notice and dependency versions.

## Android (bundled in the APK)

| Component | Version | License / notice |
| --- | --- | --- |
| JSch | 2.28.8 | BSD-style (see the JSch `META-INF/LICENSE.txt` copied into the APK) |
| Bouncy Castle | 1.87 | MIT (see `META-INF/LICENSE.md` copied into the APK) |
| ZXing Core | 3.5.3 | Apache-2.0 (see `android/licenses/LICENSE.zxing`) |

The APK includes these and their other bundled license assets under `assets/third-party/`.

## Windows desktop (x64)

| Component | Version | Files included in the Windows ZIP |
| --- | --- | --- |
| Microsoft.Web.WebView2 | 1.0.2903.40 | WebView2-LICENSE.txt and WebView2-NOTICE.txt |
| QRCoder | 1.6.0 | QRCoder-LICENSE.txt (MIT) |
| BouncyCastle.Cryptography | 2.5.1 | LICENSE.md (Bouncy Castle license) |

The Windows package includes the shared web assets and the upstream Linux server
archive. Their dependency notices are in `remote/server.tar.gz` as described above.
The WebView2 Runtime and Windows OpenSSH client are separate system prerequisites.

## Rebuilding the notices

The build scripts pull notices from the pinned dependency artifacts. When changing dependencies,
rebuild and inspect the generated `third-party/` and `assets/third-party/` directories before
publishing a binary release.
