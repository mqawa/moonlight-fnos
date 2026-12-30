#!/usr/bin/env python3
"""fnOS 统一网关适配层：Unix Socket <-> moonlight-web-stream + 收藏管理面板。"""

import asyncio
import json
import mimetypes
import os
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
BACKEND_PORT = int(os.environ.get("BACKEND_PORT", "8080"))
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


def build_headers(header_lines, gateway_user, is_ws=False):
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
    out.append(("Host", "%s:%d" % (BACKEND_HOST, BACKEND_PORT)))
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
    out_headers = build_headers(header_lines, gateway_user, is_ws)
    cl = int(headers.get("content-length", "0") or "0")
    body = bytearray(initial_body)
    while len(body) < cl:
        chunk = await client_reader.read(min(65536, cl - len(body)))
        if not chunk:
            break
        body.extend(chunk)

    try:
        backend_reader, backend_writer = await asyncio.open_connection(BACKEND_HOST, BACKEND_PORT)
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
    log("listening on %s -> %s:%d" % (SOCKET_PATH, BACKEND_HOST, BACKEND_PORT))
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
