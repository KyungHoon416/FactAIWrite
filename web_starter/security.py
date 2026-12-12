"""Bounded local ASGI ingress. No request bodies, addresses, or IDs are logged."""
import asyncio
from collections import deque
from dataclasses import dataclass
import ipaddress
import json
import time
from urllib.parse import urlsplit

from starlette.responses import JSONResponse

from web_starter.config import Deployment


@dataclass(frozen=True)
class Limits:
    max_body_bytes: int = 256 * 1024
    body_timeout_seconds: float = 10.0
    requests_per_window: int = 60
    window_seconds: float = 60.0
    engine_workers: int = 2
    engine_timeout_seconds: float = 30.0


SECURITY_HEADERS = {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
    "content-security-policy": (
        "default-src 'self'; script-src 'self'; style-src 'self'; "
        "connect-src 'self'; img-src 'self' data:; object-src 'none'; "
        "frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    ),
}


# Every state-changing method gets the same origin, type, size and rate checks.
MUTATING_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})

# The payment gateway posts the authentication result from its own site as an
# HTML form. Only this exact path may skip the same-origin check and send
# form-urlencoded data; it still gets the host, size, time and rate limits, and
# the handler trusts nothing in it without calling the PG approval API.
PG_CALLBACK_PATHS = frozenset({"/api/payments/welcome/return", "/api/payments/welcome/mobile-return"})
# Server-to-server JSON calls without a browser Origin (Cloud Scheduler). The
# handler authenticates them with a Google OIDC token.
SERVER_CALL_PATHS = frozenset({"/api/payments/jobs/renew"})

# Document intake is retired: the editor corrects text in the browser only.
# These requests are refused from method and path alone, before receive() is
# called, so no body (original text, file name, title, correction) is read,
# parsed, authenticated, metered, sent to the engine or stored. There is no
# setting that reopens them.
RETIRED_DETAIL = "이 기능은 종료되었습니다. 문서는 브라우저에서만 처리되며 서버로 받지 않습니다."
_RETIRED_BODY = json.dumps({"detail": RETIRED_DETAIL}, ensure_ascii=False).encode()
_BODY_METHODS = frozenset({"POST", "PUT", "PATCH"})


def _normal_path(path: str) -> str:
    """Lower-case, ';' parameters dropped, duplicate and trailing slashes collapsed."""
    path = path.split(";", 1)[0].lower()
    return "/" + "/".join(part for part in path.split("/") if part)


def retired_intake(method: str, path: str) -> bool:
    p = _normal_path(path)
    if p.startswith(("/api/review", "/api/accept")):  # every method, alias and sub-path
        return True
    # Creating or renaming a stored document; reading and deleting stay available.
    return method.upper() in _BODY_METHODS and (p == "/api/documents" or p.startswith("/api/documents/"))


async def send_retired(send):
    await send({"type": "http.response.start", "status": 410, "headers": [
        (b"content-type", b"application/json; charset=utf-8"),
        (b"content-length", str(len(_RETIRED_BODY)).encode()),
        # The unread body must not be parsed as a following request.
        (b"connection", b"close"),
        *((k.encode(), v.encode()) for k, v in SECURITY_HEADERS.items())]})
    await send({"type": "http.response.body", "body": _RETIRED_BODY})


class LocalGateway:
    def __init__(self, app, limits: Limits, deployment: Deployment = Deployment()):
        self.app = app
        self.limits = limits
        self.deployment = deployment
        self.requests = deque()
        # Includes incomplete POST bodies; never allow an unbounded upload queue.
        self.reading = 0

    @staticmethod
    def local_peer(scope):
        peer = scope.get("client")
        if not peer:
            return False
        if peer[0] == "testclient":  # Starlette's in-process TestClient only.
            return True
        try:
            return ipaddress.ip_address(peer[0]).is_loopback
        except ValueError:
            return False

    def valid_host(self, host, scope):
        if not host or any(c in host for c in " /\\@?#\r\n\t"):
            return False
        try:
            parsed = urlsplit("http://" + host)
            port = parsed.port
            if self.deployment.hosted:
                return parsed.hostname in self.deployment.allowed_hosts and (port is None or port == 443)
            allowed = {"127.0.0.1", "localhost", "::1"}
            if scope.get("client", (None,))[0] == "testclient":
                allowed.add("testserver")
            return parsed.hostname in allowed and (port is None or 1 <= port <= 65535)
        except ValueError:
            return False

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        # First, before host/origin checks: nothing about the request is read or echoed.
        if retired_intake(scope.get("method", ""), scope.get("path", "")):
            return await send_retired(send)

        if _normal_path(scope.get("path", "")) == "/api/ai-review":
            consent = [v for k, v in scope.get("headers", []) if k.lower() == b"x-ai-consent"]
            if (scope.get("method") != "POST" or scope.get("path") != "/api/ai-review"
                    or consent != [b"review-once-v1"]):
                return await JSONResponse({"detail": "이번 AI 교정에 대한 동의가 필요합니다."},
                                          status_code=403, headers={"Cache-Control": "no-store"})(scope, receive, send)

        started = False

        async def secure_send(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                headers = [(k, v) for k, v in message.get("headers", [])
                           if k.decode("latin1").lower() not in SECURITY_HEADERS]
                headers.extend((k.encode(), v.encode()) for k, v in SECURITY_HEADERS.items())
                message = {**message, "headers": headers}
            await send(message)

        async def error(status, detail, retry=False):
            headers = {"Retry-After": "60"} if retry else None
            await JSONResponse({"detail": detail}, status_code=status, headers=headers)(scope, receive, secure_send)

        raw_headers = scope.get("headers", [])
        headers = {k.decode("latin1").lower(): v.decode("latin1") for k, v in raw_headers}
        hosts = [v for k, v in raw_headers if k.lower() == b"host"]
        if self.deployment.hosted:
            if len(hosts) != 1 or not self.valid_host(headers.get("host", ""), scope):
                return await error(403, "허용되지 않은 요청입니다.")
        elif not self.local_peer(scope) or len(hosts) != 1 or not self.valid_host(headers.get("host", ""), scope):
            return await error(403, "로컬 환경에서만 사용할 수 있습니다.")

        method = scope["method"]
        if method in MUTATING_METHODS:
            pg_callback = method == "POST" and scope.get("path", "") in PG_CALLBACK_PATHS
            server_call = method == "POST" and scope.get("path", "") in SERVER_CALL_PATHS
            origin = headers.get("origin")
            origins = [v for k, v in raw_headers if k.lower() == b"origin"]
            if self.deployment.hosted:
                # Behind Firebase Hosting the Host is the Cloud Run address, so the
                # browser Origin is required and must match the allowlist exactly.
                origin_ok = origin is not None and origin.lower() in self.deployment.allowed_origins
            else:
                expected_origin = scope.get("scheme", "http") + "://" + headers["host"]
                origin_ok = origin is None or origin == expected_origin
            if server_call and not origins:
                origin_ok = True
            if not pg_callback and (len(origins) > 1 or not origin_ok or headers.get("sec-fetch-site") == "cross-site"):
                return await error(403, "허용되지 않은 요청입니다.")
            lengths = [v for k, v in raw_headers if k.lower() == b"content-length"]
            # DELETE may carry no body; any body that is sent must be JSON.
            bodyless_delete = (method == "DELETE" and "transfer-encoding" not in headers
                               and (not lengths or headers.get("content-length") == "0"))
            content_type = headers.get("content-type", "").split(";", 1)[0].strip().lower()
            expected_type = "application/x-www-form-urlencoded" if pg_callback else "application/json"
            if not bodyless_delete and content_type != expected_type:
                return await error(415, "JSON 요청만 허용합니다.")
            if len(lengths) > 1 or (lengths and "transfer-encoding" in headers):
                return await error(400, "요청 형식을 확인해 주세요.")
            if lengths:
                value = headers["content-length"]
                if not value.isascii() or not value.isdigit():
                    return await error(400, "요청 형식을 확인해 주세요.")
                if len(value) > 10 or int(value) > self.limits.max_body_bytes:
                    return await error(413, "요청 크기가 허용 한도를 초과했습니다.")
            now = time.monotonic()
            while self.requests and self.requests[0] <= now - self.limits.window_seconds:
                self.requests.popleft()
            if len(self.requests) >= self.limits.requests_per_window:
                return await error(429, "요청이 많습니다. 잠시 후 다시 시도해 주세요.", retry=True)
            self.requests.append(now)
            if self.reading >= self.limits.engine_workers * 2:
                return await error(503, "처리 중인 요청이 많습니다. 잠시 후 다시 시도해 주세요.")
            self.reading += 1
            body = bytearray()
            deadline = now + self.limits.body_timeout_seconds
            try:
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise asyncio.TimeoutError
                    part = await asyncio.wait_for(receive(), timeout=remaining)
                    if part["type"] == "http.disconnect":
                        return
                    if part["type"] != "http.request":
                        continue
                    chunk = part.get("body", b"")
                    if len(body) + len(chunk) > self.limits.max_body_bytes:
                        return await error(413, "요청 크기가 허용 한도를 초과했습니다.")
                    body.extend(chunk)
                    if not part.get("more_body", False):
                        break
            except asyncio.TimeoutError:
                return await error(408, "요청 수신 시간이 초과되었습니다. 다시 시도해 주세요.")
            finally:
                self.reading -= 1
            if lengths and int(headers["content-length"]) != len(body):
                return await error(400, "요청 형식을 확인해 주세요.")
            payload = bytes(body)
            del body
            consumed = False

            async def bounded_receive():
                nonlocal consumed
                if not consumed:
                    consumed = True
                    return {"type": "http.request", "body": payload, "more_body": False}
                return await receive()

            request_receive = bounded_receive
        else:
            request_receive = receive
        try:
            await self.app(scope, request_receive, secure_send)
        except Exception:
            # Never send exception values/tracebacks (which can contain document text).
            if not started:
                await error(500, "요청을 처리하지 못했습니다. 다시 시도해 주세요.")
