# Architecture for client developers

[Home](../../README.en.md) · [简体中文](../zh-CN/architecture.md) · [Windows](../../windows/README.en.md) · [Build and test](build.md)

Native clients verify hosts, manage connections, isolate login state, and display a web view. The Linux service supplies the workspace, session APIs, and file APIs. New clients can load the existing UI.

```text
macOS / Windows / Android / iOS / iPadOS
     │  WebView → local loopback endpoint
     │  SSH forwarding or device relay
     ▼
Linux account · 127.0.0.1
     web/server.py ── HTTP ── assets, history, files
          │        └─ WebSocket ── PTY ↔ tmux ↔ CLI / shell
          └── web/worker.py ── web/conversation.py ── CLI history
```

## Connection sequence

1. Identify each connection by profile, host, account, and port. Verify host keys. Stop on an unexpected key change.
2. **Desktop reference.** [mac/SSH.swift](../../mac/SSH.swift) gets session details from [bootstrap.py](../../remote/bootstrap.py) over OpenSSH, forwards a local port, checks the challenge response from `/api/status`, and installs the login cookie for that workspace.
3. **Mobile reference.** [WorkspaceConnection.java](../../android/app/src/main/java/app/vibeanywhere/android/WorkspaceConnection.java) uses an enrolled device key. [device.py](../../remote/device.py) issues device sessions via `vibe-anywhere-open` and relays traffic via `vibe-anywhere-http`. Cover enrollment, expiry, and revocation.
4. After login, check `authenticated`, `service`, and `protocol` in `GET /api/status`. Load `/` from the same local endpoint. [app.js](../../web/static/app.js) requests `/api/catalog?host=local` and `/api/history`, and streams the terminal via `/api/pty/{token}`. Here `local` means the account on the far end of this tunnel.
5. On interruption, check the existing connection before rebuilding it. Discard stale responses after expiry, cancellation, or a switch. Keep unconfirmed drafts without automatically resending inputs.

## What to reuse

- [conversation.js](../../web/static/conversation.js) reconciles live replies with history. [worker.py](../../web/worker.py) and [conversation.py](../../web/conversation.py) adapt CLI behavior. Keep terminal parsing in these shared components.
- Display settings and pinned tabs use separate platform IDs. Windows uses its own ID in the [client](../../web/static/app.js) and [server](../../web/server.py). The Windows client keeps local pins when using the upstream beta.24 service.
- [iPhone and iPad](../../ios/README.en.md) share the `ios` platform ID. [WorkspaceTunnel](../../ios/Sources/AnywhereCore/WorkspaceTunnel.swift) handles device sessions over SSH. The [workspace bridge](../../ios/App/WorkspaceBridge.js) takes recovery snapshots. The client shares tab summaries across connected hosts in the same window. Each host stores its own pinned tabs.
- Isolate cookies, caches, tabs, and callbacks by connection. Port numbers alone do not isolate cookies. Restrict native bridges to the trusted workspace origin. Keep file previews and external links outside that trust boundary.

## Offline exercise

[workspaces.json](../examples/workspaces.json) contains two fictional profiles. Each has `status` and `catalog` response bodies, plus a test-only `profile` label. Both hosts deliberately share a session ID and path but have different titles.

Inject the data in a test. Switch from `demo-a` to `demo-b`, then deliver A's delayed catalog. The title should stay **Release checklist**. Simulate a 401 on B. Only B should request a new login. Keep fixtures in tests and perform full verification on live connections.
