# Windows client

[简体中文](README.md) · [Home](../README.en.md) · [Contributing](../CONTRIBUTING.md) · [Architecture](../docs/en/architecture.md)

**Seeking contributors. No Windows build yet.** The first milestone is to open the shared workspace on a provisioned Linux test account and reattach to a terminal after a connection drop.

## Starter tasks

| Task | Starting point | Acceptance check |
| --- | --- | --- |
| WIN-01 · Window and profile switching | Build a minimal window with the [two-host fixture](../docs/examples/workspaces.json). No SSH needed | After switching to B, a late response from A leaves B's title intact. Closing the window leaves no child process |
| WIN-02 · Single-host connection | [SSH.swift](../mac/SSH.swift) and the [tunnel test](../mac/tests/TunnelSmoke.swift) | Verify the host and service before loading the page. Surface key changes, port conflicts, and cancellation |
| WIN-03 · Terminal recovery | [Recovery.swift](../mac/Recovery.swift) and [reconnection tests](../web/tests/terminal-reconnect.test.cjs) | Run `pwd`, interrupt the connection, and recover the same terminal without replaying unconfirmed input |

System OpenSSH and WebView2 are a suggested starting point. The stack is open for discussion. Compare deployment dependencies, login isolation, and setup before committing to it. Use the [manual Linux install](../docs/en/quickstart.md#manual) for the first prototype.

Search Issues for the task ID and comment to claim it. If there is no thread, choose **Client development** and use a title such as `[Windows] WIN-01 Two-host window prototype`. Put platform code in `windows/` and describe any shared protocol changes separately.
