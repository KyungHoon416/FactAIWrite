"""Authenticated HTTP bridge to the private PHP application. No PG calls or database writes here."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

from fastapi import Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, RedirectResponse

from web_starter.config import request_site, site_origins
from web_starter.members import FREE_LIMITS

WORKER = Path(__file__).with_name("payment") / "worker.php"
_ENV = ("HWT_PAYMENTS", "WELCOME_MID", "WELCOME_SIGN_KEY", "WELCOME_BILLING_MID",
        "WELCOME_BILLING_SIGN_KEY", "BILLKEY_ENCRYPTION_KEY", "PAYMENT_NOTICE_VERSION",
        "PAYMENTS_SCHEDULER_SA", "PAYMENTS_JOB_AUDIENCE", "HWT_PUBLIC_ORIGIN", "HWT_SITE_ORIGINS")


def invoke(env, op, **envelope):
    """One private pipe per request. Never retry a child after a timeout or expose raw PHP errors."""
    try:
        result = subprocess.run(
            [os.environ.get("HWT_PHP_BIN", "php"), "-d", "display_errors=0", "-d", "log_errors=0", str(WORKER)],
            input=json.dumps(dict(env=env, op=op, **envelope), ensure_ascii=False).encode(),
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True, timeout=850 if op == "renew" else 85,
            env={"PATH": os.environ.get("PATH", os.defpath)},
        )
        for line in result.stderr.splitlines():
            if re.fullmatch(rb"payment_failed (stage|gateway)=[a-z_]{1,32}", line):
                print(line.decode("ascii"), file=sys.stderr, flush=True)
        return json.loads(result.stdout)
    except (OSError, ValueError, subprocess.SubprocessError):
        raise HTTPException(503, "결제 상태를 확인할 수 없습니다. 잠시 후 다시 확인해 주세요.") from None


def verify_oidc(token, audience):
    from google.auth.transport import requests as google_requests
    from google.oauth2 import id_token
    return id_token.verify_oauth2_token(token, google_requests.Request(), audience=audience)


def add_routes(router, ctx, config=None):
    source = os.environ if config is None else config
    env = {key: source[key] for key in _ENV if key in source}
    main, sites = site_origins(env)
    if env.get("HWT_PAYMENTS", "off").strip().lower() == "off":
        info = {"mode": "off", "recurring": False}
    else:
        info = invoke(env, "info")["body"]
        if not isinstance(info, dict) or "mode" not in info:
            raise ValueError("Invalid PHP payment configuration")
    router.hwt_payments = info["mode"]

    def call(op, **envelope):
        if router.hwt_payments == "off":
            raise HTTPException(404, "결제를 사용할 수 없습니다.")
        return invoke(env, op, project=ctx.backend()._db.project, emulator=os.getenv("FIRESTORE_EMULATOR_HOST", ""),
                      defaults=FREE_LIMITS, **envelope)

    def reply(op, **envelope):
        result = call(op, **envelope)
        if "redirect" in result:
            return RedirectResponse(result["redirect"], status_code=303)
        headers = {"X-Next-Cursor": result["cursor"]} if result.get("cursor") else {}
        return JSONResponse(result["body"], status_code=result.get("status", 200), headers=headers)

    async def raw(request):
        if request.method == "GET":
            return request.url.query
        return (await request.body()).decode("utf-8", "replace")

    @router.post("/api/payments/orders")
    async def create(request: Request, token=Depends(ctx.claims)):
        return await run_in_threadpool(reply, "create", uid=token["uid"], raw=await raw(request),
                                       origin=request_site(request.headers, main, sites))

    @router.get("/api/payments/orders/{oid}")
    def get(oid: str, token=Depends(ctx.claims)):
        return reply("get", uid=token["uid"], oid=oid)

    @router.get("/api/payments/history")
    def history(request: Request, token=Depends(ctx.claims)):
        return reply("history", uid=token["uid"], raw=request.url.query)

    @router.get("/api/payments/subscription")
    def subscription(token=Depends(ctx.claims)):
        return reply("subscription", uid=token["uid"])

    @router.post("/api/payments/subscription/cancel")
    async def cancel(request: Request, token=Depends(ctx.claims)):
        return await run_in_threadpool(reply, "cancel", uid=token["uid"], raw=await raw(request))

    @router.post("/api/payments/welcome/return", status_code=303)
    async def pc(request: Request):
        return await run_in_threadpool(reply, "pc", raw=await raw(request))

    @router.get("/api/payments/welcome/mobile-return", status_code=303)
    @router.post("/api/payments/welcome/mobile-return", status_code=303)
    async def mobile(request: Request):
        return await run_in_threadpool(reply, "mobile", raw=await raw(request))

    def scheduler(request: Request):
        audience = env.get("PAYMENTS_JOB_AUDIENCE")
        if not (info["recurring"] and audience and env.get("PAYMENTS_SCHEDULER_SA")):
            raise HTTPException(404, "갱신 작업을 사용할 수 없습니다.")
        scheme, _, token = request.headers.get("authorization", "").partition(" ")
        if scheme.lower() != "bearer" or not token:
            raise HTTPException(401, "인증이 필요합니다.")
        try:
            claims = verify_oidc(token, audience)
        except Exception:
            raise HTTPException(401, "인증이 필요합니다.") from None
        return {k: claims.get(k) for k in ("email", "email_verified")}

    @router.post("/api/payments/jobs/renew")
    async def renew(request: Request, identity=Depends(scheduler)):
        return await run_in_threadpool(reply, "renew", identity=identity, raw=await raw(request))

    def release(uid):
        result = call("release", uid=uid)
        if result.get("status", 200) != 200:
            raise HTTPException(503, "결제 상태를 확인할 수 없습니다.")

    if router.hwt_payments != "off":
        ctx.release_billing = release
