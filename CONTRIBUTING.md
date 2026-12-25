# Contributing

[Home](README.en.md) · [Architecture](docs/en/architecture.md) · [Build and test](docs/en/build.md) · [Security](SECURITY.md)

We welcome issues and pull requests in English or Chinese. Start with a documentation fix, a terminal replay test, or an offline [Windows](windows/README.en.md) prototype. Report authorization issues or credential exposure privately.

## Pull requests

1. Search Issues first. Share reproduction steps or claim a task. Discuss major interface changes first. Fork and work on a branch.
2. For submission or reconnect changes, cover consecutive identical inputs, delayed acknowledgments, profile switches, and disconnects. For Goal, cover long text, existing terminal input, and interruption.
3. When adding web assets, check both the [packaging list](scripts/assemble-remote.py) and [server asset list](web/server.py). Update locks, hashes, and [third-party notices](THIRD-PARTY-NOTICES.md) when changing dependencies.
4. Update READMEs and technical or user guides in both languages. Use English for project policies, templates, and the changelog. List platforms, CLI versions, test commands, and pending device checks in your PR. Use fictional projects in screenshots and remove real hostnames, device IDs, and messages.

Run `python3.12 scripts/check-docs.py` for documentation changes. See [Build and test](docs/en/build.md) for platform tests and beta packaging.

## Releases

Update [the changelog](CHANGELOG.md). For a joint macOS and Android release, keep `packaging/package*.json`, `mac/Info.plist`, and the Android manifest in sync. Increment both client build numbers.

For [iPhone and iPad](docs/en/build.md#ipa), use a separate `ios-v` prerelease. Keep personal team IDs, provisioning profiles, certificates, user schemes and build products out of commits. Verify the original unsigned IPA on both device families before publishing.
