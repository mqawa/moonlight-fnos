#!/usr/bin/env python3
"""fnOS 统一网关适配层：Unix Socket <-> moonlight-web-stream + 收藏管理面板。"""

import asyncio
import json
import mimetypes
import os
import signal
import socket
import sys
import tempfile
import time
from urllib.parse import parse_qsl, unquote, urlsplit

PREFIX = os.environ.get("GATEWAY_PREFIX", "/app/moonlight").rstrip("/")
PANEL_DIR = os.environ.get("PANEL_DIR", "")
PANEL_DATA = os.environ.get("PANEL_DATA", "")
APP_ICON_FILE = os.environ.get("APP_ICON_FILE", "")
SOCKET_PATH = os.environ["SOCKET_PATH"]
BACKEND_HOST = os.environ.get("BACKEND_HOST", "127.0.0.1")
DEFAULT_BACKEND_PORT = int(os.environ.get("BACKEND_PORT", "8080"))
SERVICE_CONFIG = os.path.join(os.path.dirname(PANEL_DATA), "service.json")
GATEWAY_USER_HEADER = os.environ.get("GATEWAY_USER_HEADER", "X-Trim-Userid").lower()
FORWARDED_USER_HEADER = "X-Forwarded-User"

HOP_BY_HOP = {
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
    "te", "trailers", "transfer-encoding", "upgrade",
}

DEFAULT_STATE = {
    "settings": {
        "defaultOpenMode": "tab",
        "dataTransport": "websocket",
        "bitrate": 10000,
        "fps": 60,
        "videoSize": "1080p",
        "hdr": False,
    },
    "favorites": [],
}

# 内存中的活动串流会话：浏览器打开 stream.html 即登记（连接中），
# WebSocket 建立后转为串流中，WS 断开 / 页面卸载 / 强制断开时移除。
STREAMS = {}
STALE_CONNECTING_SECS = 600
STALE_STREAMING_SECS = 12 * 3600


def log(msg):
    sys.stderr.write("[moonlight-fnos] %s\n" % msg)
    sys.stderr.flush()


def load_state():
    try:
        with open(PANEL_DATA, "r", encoding="utf-8") as fp:
            data = json.load(fp)
        return {
            "settings": {**DEFAULT_STATE["settings"], **data.get("settings", {})},
            "favorites": data.get("favorites", []),
        }
    except (OSError, ValueError):
        return json.loads(json.dumps(DEFAULT_STATE))


def save_state(state):
    os.makedirs(os.path.dirname(PANEL_DATA), exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(PANEL_DATA), prefix=".panel-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fp:
            json.dump(state, fp, ensure_ascii=False, indent=2)
        os.replace(tmp, PANEL_DATA)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def backend_port():
    """每次代理连接都读取服务配置，使面板改端口后无需重启适配层即可生效。"""
    try:
        with open(SERVICE_CONFIG, "r", encoding="utf-8") as fp:
            port = int(json.load(fp).get("backendPort", DEFAULT_BACKEND_PORT))
        if 1 <= port <= 65535:
            return port
    except (OSError, ValueError, TypeError, AttributeError):
        pass
    return DEFAULT_BACKEND_PORT


SERVICE_RESERVED_PORTS = {22, 445, 2049, 5005, 5006, 5666, 5667, 8000}


def pkgvar_path(name):
    return os.path.join(os.path.dirname(PANEL_DATA), name)


def read_service_config():
    try:
        with open(SERVICE_CONFIG, "r", encoding="utf-8") as fp:
            data = json.load(fp)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def write_service_config(port):
    directory = os.path.dirname(SERVICE_CONFIG) or "."
    os.makedirs(directory, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=directory, prefix=".service-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fp:
            json.dump({"backendPort": port}, fp, ensure_ascii=False, indent=2)
        os.replace(tmp, SERVICE_CONFIG)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def read_service_pids():
    try:
        with open(pkgvar_path("app.pid"), "r", encoding="utf-8") as fp:
            lines = fp.read().split()
        return (int(lines[0]) if lines else None,
                int(lines[1]) if len(lines) > 1 else None)
    except (OSError, ValueError, IndexError):
        return None, None


def pid_alive(pid):
    # os.kill(pid, 0) 仅在 POSIX 上是安全的存活探测；Windows 上会真的终止进程
    if not pid or os.name != "posix":
        return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def port_reachable(port):
    try:
        with socket.create_connection((BACKEND_HOST, port), timeout=0.4):
            return True
    except OSError:
        return False


def tail_log(limit=20):
    try:
        with open(pkgvar_path("app.log"), "r", encoding="utf-8", errors="replace") as fp:
            return fp.read().splitlines()[-limit:]
    except OSError:
        return []


def service_snapshot():
    port = backend_port()
    backend_pid, adapter_pid = read_service_pids()
    try:
        started_at = int(os.path.getmtime(pkgvar_path("app.pid")))
    except OSError:
        started_at = 0
    return {
        "port": port,
        "backendPid": backend_pid,
        "adapterPid": adapter_pid,
        "running": pid_alive(backend_pid),
        "adapterAlive": pid_alive(adapter_pid),
        "reachable": port_reachable(port),
        "startedAt": started_at,
        "log": tail_log(),
    }


def append_log(msg):
    try:
        with open(pkgvar_path("app.log"), "a", encoding="utf-8") as fp:
            fp.write("%s - %s\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg))
    except OSError:
        pass


def sync_config_port(port):
    """把后端 config.json 的 bind_address 同步到指定端口，其余字段保留。"""
    path = pkgvar_path("server/config.json")
    try:
        with open(path, "r", encoding="utf-8") as fp:
            cfg = json.load(fp)
        if not isinstance(cfg, dict):
            cfg = {}
    except (OSError, ValueError):
        cfg = {}
    pkgvar = os.path.dirname(PANEL_DATA)
    cfg["data_storage"] = {
        "type": "json",
        "path": os.path.join(pkgvar, "server", "data.json"),
        "session_expiration_check_interval": {"secs": 300, "nanos": 0},
    }
    ws = cfg.setdefault("web_server", {})
    ws["bind_address"] = "%s:%d" % (BACKEND_HOST, port)
    ws.setdefault("url_path_prefix", PREFIX)
    ws.setdefault("first_login_create_admin", True)
    ws.setdefault("first_login_assign_global_hosts", True)
    fh = ws.setdefault("forwarded_header", {})
    fh.setdefault("username_header", FORWARDED_USER_HEADER)
    fh.setdefault("auto_create_missing_user", True)
    fh.setdefault("ignore_case", False)
    cfg.setdefault("moonlight", {"default_http_port": 47989, "pair_device_name": "moonlight-fnos"})
    cfg.setdefault("log", {"level_filter": "Info"})
    directory = os.path.dirname(path)
    os.makedirs(directory, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=directory, prefix=".config-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fp:
            json.dump(cfg, fp, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def write_service_pids(backend_pid, adapter_pid):
    lines = [str(backend_pid)] if backend_pid else []
    if adapter_pid:
        lines.append(str(adapter_pid))
    with open(pkgvar_path("app.pid"), "w", encoding="utf-8") as fp:
        fp.write("\n".join(lines) + ("\n" if lines else ""))


async def stop_pid(pid):
    if not pid_alive(pid):
        return
    try:
        os.kill(pid, signal.SIGTERM)
    except OSError:
        return
    for _ in range(20):
        if not pid_alive(pid):
            return
        await asyncio.sleep(0.5)
    try:
        os.kill(pid, signal.SIGKILL)
    except OSError:
        pass


async def start_backend_process(port):
    app_dest = os.path.dirname(SOCKET_PATH)
    backend_bin = os.path.join(app_dest, "runtime", "web-server")
    config_path = pkgvar_path("server/config.json")
    runtime_dir = os.path.join(app_dest, "runtime")
    if not os.path.isfile(backend_bin):
        raise OSError("后端二进制不存在: " + backend_bin)
    env = os.environ.copy()
    env["BIND_ADDRESS"] = "%s:%d" % (BACKEND_HOST, port)
    env["PATH_PREFIX"] = PREFIX
    env["FORWARDED_HEADER"] = FORWARDED_USER_HEADER
    env["PATH"] = "/var/apps/python312/target/bin:" + env.get("PATH", "")
    try:
        out = open(pkgvar_path("app.log"), "a", encoding="utf-8")
    except OSError:
        out = None
    try:
        proc = await asyncio.create_subprocess_exec(
            backend_bin, "--config-path", config_path,
            cwd=runtime_dir, env=env,
            stdout=out if out else asyncio.subprocess.DEVNULL,
            stderr=out if out else asyncio.subprocess.DEVNULL,
            stdin=asyncio.subprocess.DEVNULL,
            start_new_session=True)
    finally:
        if out:
            out.close()
    for _ in range(30):
        if not pid_alive(proc.pid):
            break
        if port_reachable(port):
            return proc.pid
        await asyncio.sleep(0.5)
    await stop_pid(proc.pid)
    return None


async def restart_backend_service(port=None):
    """只重启 web-server 后端，适配层保持存活（绝不调用 cmd/main stop_app）。

    不依赖 ${TRIM_APPDEST}/cmd/main（部分安装方式下生命周期脚本不在该路径），
    由适配层自行管理 PID 与 config.json；新端口失败时回退到原端口，
    且调用方只在成功后才写 service.json，避免"配置已切、后端没起"导致服务不可用。
    """
    old_port = backend_port()
    target = port if port is not None else old_port
    old_backend, adapter = read_service_pids()
    append_log("Restarting backend on port %d (old pid=%s)..." % (target, old_backend))
    sync_config_port(target)
    await stop_pid(old_backend)
    new_pid = await start_backend_process(target)
    if new_pid:
        write_service_pids(new_pid, adapter)
        append_log("Backend restarted (backend=%s adapter=%s port=%d)" % (new_pid, adapter, target))
        return
    sync_config_port(old_port)
    fallback_pid = await start_backend_process(old_port)
    write_service_pids(fallback_pid, adapter)
    append_log("Backend failed on port %d, rolled back to %d (pid=%s)" % (target, old_port, fallback_pid))
    if fallback_pid:
        raise OSError("后端在 %d 端口启动失败，已回退到 %d" % (target, old_port))
    raise OSError("后端重启失败，且原端口 %d 也无法启动" % old_port)


def session_owner(headers):
    return headers.get(GATEWAY_USER_HEADER) or headers.get("x-trim-username") or "fnos-user"


def query_params(target):
    return dict(parse_qsl(urlsplit(target).query, keep_blank_values=True))


def prune_streams():
    now = time.time()
    for sid, s in list(STREAMS.items()):
        limit = STALE_CONNECTING_SECS if s.get("state") == "connecting" else STALE_STREAMING_SECS
        if now - s.get("started", now) > limit:
            STREAMS.pop(sid, None)


def register_stream(sid, owner, params):
    if not sid:
        return None
    prune_streams()
    now = time.time()
    entry = STREAMS.get(sid)
    if entry:
        entry.update({
            "owner": owner,
            "title": params.get("title") or entry.get("title") or "",
            "hostId": params.get("hostId") or entry.get("hostId") or "",
            "appId": params.get("appId") or entry.get("appId") or "",
            "seen": now,
        })
        return entry
    entry = {
        "id": sid,
        "owner": owner,
        "title": params.get("title") or "",
        "hostId": params.get("hostId") or "",
        "appId": params.get("appId") or "",
        "state": "connecting",
        "started": now,
        "seen": now,
        "client_writer": None,
        "backend_writer": None,
    }
    STREAMS[sid] = entry
    return entry


def end_stream(sid):
    entry = STREAMS.pop(sid, None)
    if entry:
        for key in ("client_writer", "backend_writer"):
            writer = entry.get(key)
            if writer is not None:
                try:
                    writer.close()
                except OSError:
                    pass
    return entry is not None


def close_streams(owner, sid=None, all_owner=False):
    prune_streams()
    targets = []
    for key, entry in STREAMS.items():
        if owner and entry.get("owner") != owner:
            continue
        if all_owner or (sid is not None and key == sid):
            targets.append(key)
    for key in targets:
        end_stream(key)
    return targets


def stream_snapshot(owner):
    prune_streams()
    now = time.time()
    out = []
    for entry in STREAMS.values():
        if owner and entry.get("owner") != owner:
            continue
        out.append({
            "id": entry["id"],
            "title": entry.get("title") or "",
            "hostId": entry.get("hostId") or "",
            "appId": entry.get("appId") or "",
            "state": entry.get("state") or "connecting",
            "started": int(entry.get("started", now)),
            "seconds": max(0, int(now - entry.get("started", now))),
        })
    out.sort(key=lambda x: x["started"])
    return out


def parse_head(raw):
    """返回 (request_line, headers dict[lower->value], header_lines)。"""
    lines = raw.decode("iso-8859-1").split("\r\n")
    request_line = lines[0]
    headers = {}
    header_lines = []
    for line in lines[1:]:
        if not line:
            continue
        if ":" in line:
            k, v = line.split(":", 1)
            headers[k.strip().lower()] = v.strip()
            header_lines.append((k.strip(), v.strip()))
    return request_line, headers, header_lines


def build_headers(header_lines, gateway_user, is_ws=False, port=None):
    out = []
    for k, v in header_lines:
        kl = k.lower()
        if is_ws and kl in ("upgrade", "connection"):
            out.append((k, v))
            continue
        if kl in HOP_BY_HOP or kl == "content-length":
            continue
        if kl == FORWARDED_USER_HEADER.lower():
            continue
        if kl == "host":
            continue
        out.append((k, v))
    if gateway_user:
        out.append((FORWARDED_USER_HEADER, gateway_user))
    out.append(("Host", "%s:%d" % (BACKEND_HOST, port if port is not None else backend_port())))
    return out


def header_bytes(lines):
    return ("\r\n".join("%s: %s" % (k, v) for k, v in lines) + "\r\n\r\n").encode("iso-8859-1")


async def read_until_head(reader):
    buf = bytearray()
    while b"\r\n\r\n" not in buf:
        chunk = await reader.read(4096)
        if not chunk:
            break
        buf.extend(chunk)
        if len(buf) > 65536:
            raise ValueError("headers too large")
    head, _, rest = bytes(buf).partition(b"\r\n\r\n")
    return head, rest


async def relay(reader, writer):
    try:
        while True:
            data = await reader.read(65536)
            if not data:
                break
            writer.write(data)
            await writer.drain()
    except (ConnectionError, OSError, asyncio.CancelledError):
        pass
    finally:
        try:
            writer.close()
        except OSError:
            pass


async def serve_panel_api(method, path, body, writer, owner, target):
    if path == PREFIX + "/panel/api/streams":
        if method == "GET":
            payload = json.dumps({"streams": stream_snapshot(owner)}, ensure_ascii=False).encode("utf-8")
            status = b"200 OK"
        elif method == "POST":
            try:
                req = json.loads(body.decode("utf-8")) if body else {}
                if not isinstance(req, dict):
                    raise ValueError("invalid request")
                closed = close_streams(owner, sid=req.get("id"), all_owner=bool(req.get("all")))
                payload = json.dumps({"ok": True, "closed": closed}, ensure_ascii=False).encode("utf-8")
                status = b"200 OK"
            except (ValueError, OSError) as err:
                payload = json.dumps({"error": str(err)}).encode("utf-8")
                status = b"400 Bad Request"
        else:
            payload = b'{"error":"method not allowed"}'
            status = b"405 Method Not Allowed"
    elif path == PREFIX + "/panel/api/streams/register":
        params = query_params(target)
        register_stream(params.get("mlsid"), owner, params)
        payload = b'{"ok":true}'
        status = b"200 OK"
    elif path == PREFIX + "/panel/api/streams/bye":
        params = query_params(target)
        sid = params.get("mlsid")
        entry = STREAMS.get(sid)
        if entry and entry.get("state") == "connecting" and entry.get("owner") == owner:
            STREAMS.pop(sid, None)
        payload = b'{"ok":true}'
        status = b"200 OK"
    elif path == PREFIX + "/panel/api/service":
        if method == "GET":
            payload = json.dumps(service_snapshot(), ensure_ascii=False).encode("utf-8")
            status = b"200 OK"
        elif method == "POST":
            try:
                req = json.loads(body.decode("utf-8")) if body else {}
                if not isinstance(req, dict):
                    raise ValueError("invalid request")
                if req.get("action") == "restart":
                    await restart_backend_service()
                elif "port" in req:
                    port = int(req["port"])
                    if not (1 <= port <= 65535) or port in SERVICE_RESERVED_PORTS:
                        raise ValueError("端口不可用（1-65535，且不能是系统保留端口）")
                    # 先重启后端，成功后才切 service.json；失败时配置与后端都保持原端口
                    await restart_backend_service(port)
                    write_service_config(port)
                else:
                    raise ValueError("unknown action")
                payload = json.dumps({"ok": True, "port": backend_port()}, ensure_ascii=False).encode("utf-8")
                status = b"200 OK"
            except (ValueError, OSError, TypeError) as err:
                log("service api error: %s" % err)
                payload = json.dumps({"error": str(err)}, ensure_ascii=False).encode("utf-8")
                status = b"400 Bad Request"
        else:
            payload = b'{"error":"method not allowed"}'
            status = b"405 Method Not Allowed"
    elif path == PREFIX + "/panel/api/state":
        if method == "GET":
            payload = json.dumps(load_state(), ensure_ascii=False).encode("utf-8")
            status = b"200 OK"
        elif method == "PUT":
            try:
                state = json.loads(body.decode("utf-8"))
                if not isinstance(state, dict):
                    raise ValueError("invalid state")
                save_state({
                    "settings": {**DEFAULT_STATE["settings"], **state.get("settings", {})},
                    "favorites": state.get("favorites", []),
                })
                payload = b'{"ok":true}'
                status = b"200 OK"
            except (ValueError, OSError) as err:
                log("state save error: %s" % err)
                payload = json.dumps({"error": str(err)}).encode("utf-8")
                status = b"400 Bad Request"
        else:
            payload = b'{"error":"method not allowed"}'
            status = b"405 Method Not Allowed"
    else:
        payload = b'{"error":"not found"}'
        status = b"404 Not Found"

    resp = (
        b"HTTP/1.1 " + status + b"\r\n"
        b"Content-Type: application/json; charset=utf-8\r\n"
        b"Content-Length: " + str(len(payload)).encode() + b"\r\n"
        b"Cache-Control: no-store\r\n"
        b"Connection: close\r\n\r\n" + payload
    )
    writer.write(resp)
    await writer.drain()
    writer.close()


async def serve_panel_file(path, writer):
    rel = path[len(PREFIX + "/panel"):].lstrip("/")
    if not rel:
        rel = "index.html"
    rel = unquote(rel)
    full = os.path.normpath(os.path.join(PANEL_DIR, rel))
    if not full.startswith(os.path.normpath(PANEL_DIR) + os.sep) and full != os.path.normpath(os.path.join(PANEL_DIR, "index.html")):
        writer.write(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        await writer.drain()
        writer.close()
        return
    try:
        with open(full, "rb") as fp:
            payload = fp.read()
    except OSError:
        writer.write(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        await writer.drain()
        writer.close()
        return
    ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
    if ctype.startswith("text/") or ctype == "application/javascript":
        ctype += "; charset=utf-8"
    resp = (
        b"HTTP/1.1 200 OK\r\n"
        b"Content-Type: " + ctype.encode() + b"\r\n"
        b"Content-Length: " + str(len(payload)).encode() + b"\r\n"
        b"Cache-Control: no-store\r\n"
        b"Connection: close\r\n\r\n" + payload
    )
    writer.write(resp)
    await writer.drain()
    writer.close()


async def serve_app_icon(writer):
    """直接复用飞牛桌面入口图标文件，避免额外维护一份 favicon。"""
    try:
        with open(APP_ICON_FILE, "rb") as fp:
            payload = fp.read()
    except (OSError, ValueError):
        writer.write(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        await writer.drain()
        writer.close()
        return
    resp = (
        b"HTTP/1.1 200 OK\r\n"
        b"Content-Type: image/png\r\n"
        b"Content-Length: " + str(len(payload)).encode() + b"\r\n"
        b"Cache-Control: no-store\r\n"
        b"Connection: close\r\n\r\n" + payload
    )
    writer.write(resp)
    await writer.drain()
    writer.close()


async def proxy_request(request_line, header_lines, headers, initial_body, client_reader, client_writer):
    gateway_user = session_owner(headers)
    is_ws = headers.get("upgrade", "").lower() == "websocket" and "upgrade" in headers.get("connection", "").lower()
    target = request_line.split(" ")[1] if len(request_line.split(" ")) > 1 else ""
    ws_sid = query_params(target).get("mlsid") if is_ws else None
    session = STREAMS.get(ws_sid) if ws_sid else None
    if session and session.get("owner") == gateway_user:
        session["state"] = "streaming"
        session["seen"] = time.time()
        session["client_writer"] = client_writer
    port = backend_port()
    out_headers = build_headers(header_lines, gateway_user, is_ws, port)
    cl = int(headers.get("content-length", "0") or "0")
    body = bytearray(initial_body)
    while len(body) < cl:
        chunk = await client_reader.read(min(65536, cl - len(body)))
        if not chunk:
            break
        body.extend(chunk)

    try:
        backend_reader, backend_writer = await asyncio.open_connection(BACKEND_HOST, port)
    except OSError as err:
        log("backend connect failed: %s" % err)
        return None

    raw = request_line.encode("iso-8859-1") + b"\r\n"
    if cl:
        raw += b"Content-Length: " + str(cl).encode() + b"\r\n"
    raw += header_bytes(out_headers)
    backend_writer.write(raw + bytes(body))
    await backend_writer.drain()

    if is_ws:
        if session and session.get("owner") == gateway_user:
            session["backend_writer"] = backend_writer
        tasks = [
            asyncio.create_task(relay(client_reader, backend_writer)),
            asyncio.create_task(relay(backend_reader, client_writer)),
        ]
        done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
        if ws_sid and STREAMS.get(ws_sid) is session:
            STREAMS.pop(ws_sid, None)
        return "websocket"

    # 读取后端响应头（含 chunked 流式 NDJSON）
    resp_head, resp_rest = await read_until_head(backend_reader)
    lines = resp_head.decode("iso-8859-1").split("\r\n")
    resp_lines = [lines[0], "Connection: close"]
    for line in lines[1:]:
        if ":" in line:
            k = line.split(":", 1)[0].strip().lower()
            # 字节级代理不解码 chunked，须保留 Transfer-Encoding 供浏览器流式解析 NDJSON
            if k == "transfer-encoding" or (k not in HOP_BY_HOP and k != "connection"):
                resp_lines.append(line)
    client_header = ("\r\n".join(resp_lines) + "\r\n\r\n").encode("iso-8859-1")
    return client_header, resp_rest, backend_reader, backend_writer


async def handle_client(client_reader, client_writer):
    try:
        head, rest = await read_until_head(client_reader)
        if not head:
            client_writer.close()
            return
        request_line, headers, header_lines = parse_head(head)
        parts = request_line.split(" ")
        if len(parts) < 2:
            client_writer.close()
            return
        method, target = parts[0].upper(), parts[1]
        path = urlsplit(target).path
        owner = session_owner(headers)
        body = b""

        if path == PREFIX + "/stream.html" and method == "GET":
            params = query_params(target)
            register_stream(params.get("mlsid"), owner, params)

        if path == PREFIX + "/panel/api/state" or path.startswith(PREFIX + "/panel/api/"):
            cl = int(headers.get("content-length", "0") or "0")
            body = bytearray(rest)
            while len(body) < cl:
                chunk = await client_reader.read(min(65536, cl - len(body)))
                if not chunk:
                    break
                body.extend(chunk)
            await serve_panel_api(method, path, bytes(body), client_writer, owner, target)
            return

        if path == PREFIX + "/icon.png":
            await serve_app_icon(client_writer)
            return

        if path == PREFIX + "/panel" or path.startswith(PREFIX + "/panel/"):
            await serve_panel_file(path, client_writer)
            return

        result = await proxy_request(request_line, header_lines, headers, rest, client_reader, client_writer)
        if result == "websocket":
            client_writer.close()
            return
        if result is None:
            msg = b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            client_writer.write(msg)
            await client_writer.drain()
            client_writer.close()
            return

        client_header, resp_rest, backend_reader, backend_writer = result
        client_writer.write(client_header + resp_rest)
        await client_writer.drain()
        await relay(backend_reader, client_writer)
        backend_writer.close()
    except (ConnectionError, OSError, ValueError, asyncio.CancelledError) as err:
        if str(err):
            log("client error: %s" % err)
    finally:
        try:
            client_writer.close()
        except OSError:
            pass


async def main():
    if os.path.exists(SOCKET_PATH):
        os.unlink(SOCKET_PATH)
    server = await asyncio.start_unix_server(handle_client, path=SOCKET_PATH)
    os.chmod(SOCKET_PATH, 0o666)
    log("listening on %s -> %s:%d" % (SOCKET_PATH, BACKEND_HOST, backend_port()))
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
