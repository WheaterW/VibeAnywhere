# 给客户端开发者的架构速览

[首页](../../README.md) · [English](../en/architecture.md) · [Windows](../../windows/README.md) · [构建与测试](build.md)

客户端负责确认主机身份、建立连接、隔离各账号的登录状态和承载页面。Linux 服务提供页面、会话和文件接口。新客户端可以直接加载这套工作台。

```text
macOS / Windows / Android / iOS / iPadOS
     │  本机 WebView → 仅回环可用的本地入口
     │  SSH 转发或设备中继
     ▼
Linux 账号 · 127.0.0.1
     web/server.py ── HTTP ── 工作台资源、历史、文件
          │        └─ WebSocket ── PTY ↔ tmux ↔ CLI / Shell
          └── web/worker.py ── web/conversation.py ── CLI 原生历史
```

## 连接顺序

1. 区分每条连接的身份。主机、账号、端口和配置应能明确定位一条连接。核验主机密钥，变更时暂停连接。
2. **桌面参考**　[mac/SSH.swift](../../mac/SSH.swift) 经 OpenSSH 获取 [bootstrap.py](../../remote/bootstrap.py) 的会话信息，建立本地转发，核验带挑战值的 `/api/status` 响应，再为对应页面配置登录 Cookie。
3. **移动参考**　[WorkspaceConnection.java](../../android/app/src/main/java/app/vibeanywhere/android/WorkspaceConnection.java) 使用已登记的设备密钥。[device.py](../../remote/device.py) 通过 `vibe-anywhere-open` 签发设备会话，通过 `vibe-anywhere-http` 中继流量。设备授权、过期和撤销都要覆盖。
4. 登录后用 `GET /api/status` 确认 `authenticated`、`service` 和 `protocol`。从同一个本机入口加载 `/`。[app.js](../../web/static/app.js) 请求 `/api/catalog?host=local`、`/api/history`，并通过 `/api/pty/{token}` 接收终端输出。`local` 指当前隧道另一端的账号。
5. 断线后先检查旧连接，再重建必要的部分。登录过期、用户取消或主机切换时，丢弃旧请求结果。保留待确认草稿，禁止自动补发输入。

## 可复用的边界

- [conversation.js](../../web/static/conversation.js) 处理实时回复与历史合并。[worker.py](../../web/worker.py) 和 [conversation.py](../../web/conversation.py) 负责 CLI 适配。平台代码无需再解析一遍终端。
- 显示设置与固定标签按平台区分。Windows 在 [前端](../../web/static/app.js) 和 [服务端](../../web/server.py) 使用独立的 windows 标识。官方 beta.24 服务不支持该标识时，客户端在本机保存固定标签。
- [iPhone 与 iPad](../../ios/README.md) 共用 `ios` 标识。[连接层](../../ios/Sources/AnywhereCore/WorkspaceTunnel.swift)负责 SSH 设备会话，[工作台桥接脚本](../../ios/App/WorkspaceBridge.js)保存恢复信息。客户端在同一窗口内同步已连接主机的标签摘要，各主机独立保存固定标签。
- 对每个主机隔离 Cookie、缓存、标签和回调。端口号不能单独隔离 Cookie。只允许工作台来源调用原生接口，文件预览和外部链接不能获得此权限。

## 离线测试

[workspaces.json](../examples/workspaces.json) 模拟两个连接。每条记录的 `status` 和 `catalog` 分别对应两个接口的响应，`profile` 仅是测试标签。两台主机故意使用相同的会话 ID 和路径，但标题不同。

在测试内注入数据，切换 `demo-a → demo-b` 后延迟返回 A 的列表，屏幕仍应显示 `Release checklist`。再模拟 B 返回 401，只有 B 应要求重新登录。样例仅用于测试，真实连接仍需完整校验。
