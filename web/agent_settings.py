"""Per-account command and proxy settings for newly started agent processes."""
import ipaddress
import json
import re
import shlex


FILENAME = "agent-settings.json"
KINDS = ("codex", "claude", "agy")


def validate(data):
    proxy = validate_proxy(data)
    commands = data.get("commands", {})
    if not isinstance(commands, dict) or any(kind not in KINDS for kind in commands):
        raise ValueError("启动命令配置无效")
    clean = {}
    for kind, name in commands.items():
        if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_.+-]{0,63}", name):
            raise ValueError(f"{kind} 只接受命令或 Bash 函数名，无需参数。留空可恢复默认。")
        clean[kind] = name
    return dict(proxy, commands=clean)


def validate_proxy(data):
    mode = data.get("mode") if isinstance(data, dict) else None
    if mode in ("inherit", "off"):
        return {"mode": mode}
    if mode != "http":
        raise ValueError("请选择网络代理模式")
    host, port = data.get("ip"), data.get("port")
    if not isinstance(host, str) or len(host) > 45 or "%" in host:
        raise ValueError("请输入代理 IP 地址")
    try:
        address = ipaddress.ip_address(host.strip())
    except ValueError:
        raise ValueError("请输入 IPv4 或 IPv6 地址，无需协议和端口") from None
    if address.is_unspecified or address.is_multicast:
        raise ValueError("请填写代理的连接地址，本机可用 127.0.0.1")
    if type(port) is not int or not 1 <= port <= 65535:
        raise ValueError("端口必须是 1 到 65535 的整数")
    return {"mode": mode, "ip": str(address), "port": port}


def read(state):
    # Launch and history workers can stay alive across many settings changes.
    try:
        raw = (state / FILENAME).read_text(encoding="utf-8")
    except FileNotFoundError:
        return {"mode": "inherit", "commands": {}, "revision": ""}
    try:
        data = json.loads(raw)
        settings = validate(data)
        revision = data.get("revision")
        if not isinstance(revision, str):
            raise ValueError
        return dict(settings, revision=revision)
    except ValueError as exc:
        raise ValueError("无法读取服务器上的 agent-settings.json，请检查文件格式") from exc


def shell_prefix(settings):
    """Run after interactive startup, even when tmux has an older environment."""
    config = validate_proxy(settings)
    if config["mode"] == "inherit":
        return ""
    clear = "unset http_proxy HTTP_PROXY https_proxy HTTPS_PROXY all_proxy ALL_PROXY"
    if config["mode"] == "off":
        return clear + " && "
    address = config["ip"]
    host = f"[{address}]" if ":" in address else address
    url = shlex.quote(f"http://{host}:{config['port']}")
    exports = " ".join(f"{key}={url}" for key in ("http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY"))
    # Retain account exclusions (e.g. private package mirrors) and local services.
    return (f"{clear} && export {exports} && "
            'export no_proxy="localhost,127.0.0.1,::1${no_proxy:+,$no_proxy}${NO_PROXY:+,$NO_PROXY}" && '
            'export NO_PROXY="$no_proxy" && ')
