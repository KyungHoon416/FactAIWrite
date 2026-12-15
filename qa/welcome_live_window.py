"""PC one-time checkout smoke test. Live mode uses the deployed pricing page and live PG.

Run from the repository root with python -m qa.welcome_live_window.
The default is fully offline. --live-window requires the merchant ID in WELCOME_MID
and its signing key via a pipe on stdin. Never put the key in argv or screenshots.
No production account, order database, approval endpoint or card interaction.
"""
import argparse
import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from playwright.sync_api import sync_playwright

from web_starter import payments

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "web_starter/static"
SITE = "https://factai.co.kr"
PG = "https://stdpay.paywelcome.co.kr"
SDK = "/stdjs/INIStdPay.js"
CLOSE = "/stdjs/INIStdPay_close.js"
START = "/payMain/pay"
CARD = "/payMain/Card"
AMOUNT = 9900  # Synthetic one-month Plus order, never written to Firestore.


def make_order(mid, key):
    if not mid or not key or mid == payments.TEST_MID or key == payments.TEST_SIGN_KEY:
        raise ValueError("A separate live merchant and signing key are required.")
    config = payments.PaymentConfig.from_env({
        "HWT_PAYMENTS": "live", "HWT_PUBLIC_ORIGIN": SITE,
        "WELCOME_MID": mid, "WELCOME_SIGN_KEY": key,
    })
    app = FastAPI()
    ctx = SimpleNamespace(claims=lambda: {"uid": "fixture"},
                          backend=lambda: SimpleNamespace(_db=None, members=None))
    payments.add_routes(app, ctx, config)
    with patch.object(payments, "PaymentStore") as store, TestClient(app) as client:
        s = store.return_value
        s.plan.return_value = dict(active=True, name="Plus", prices={"monthly": AMOUNT},
                                   example=False, taxType="included")
        s.user.return_value = {"displayName": "FactAI"}
        s.subscription.return_value = None
        s.create_order.side_effect = lambda uid, token, oid, data: (oid, data, True)
        reply = client.post("/api/payments/orders", json={
            "plan_code": "plus", "mode": "one_time", "cycle": "monthly",
            "expected_amount": AMOUNT, "idempotency_key": uuid4().hex,
        })
        reply.raise_for_status()
        order = reply.json()
    pc = order["pg"]["pc"]
    if (order["pg"]["env"] != "live" or order["test"] or order["mode"] != "one_time"
            or pc["script_url"] != PG + SDK or pc["close_script_url"] != PG + CLOSE
            or pc["form"]["mid"] != mid or pc["form"]["gopaymethod"] != "Card"
            or pc["form"]["price"] != str(AMOUNT) or key in json.dumps(order)):
        raise ValueError("Invalid live checkout form.")
    return order


def security_headers(path):
    rules = json.loads((ROOT / "firebase.json").read_text())["hosting"]["headers"]
    return {h["key"]: h["value"] for r in rules if r["source"] in ("**", path)
            for h in r["headers"]}


def exercise(order, live, screenshot):
    requests, responses, blocked, issues = [], [], [], []
    pricing = SITE + "/pages/pricing/"
    checkout = "/payments/checkout.html"
    callbacks = []
    callback = "/api/payments/welcome/return"

    def route(r):
        req = r.request
        u = urlsplit(req.url)
        path = u.path
        if not live and req.url == SITE + callback and req.method == "POST":
            assert req.frame == page.main_frame
            assert parse_qs(req.post_data)["orderNumber"] == [order["order_id"]]
            callbacks.append(path)
            return r.fulfill(content_type="text/html; charset=utf-8", body="<p>mock PG return received</p>")
        if u.scheme == "https" and u.netloc == "factai.co.kr" and req.method == "GET":
            if live:
                # Use the real deployed page, styles, JS and public GET endpoints.
                # Do not modify health, pricing, the session or the storefront.
                return r.continue_()
            if path == "/pages/pricing/":
                return r.fulfill(content_type="text/html; charset=utf-8", headers=security_headers(path),
                    body='<script src="/welcome-payment.js"></script><h1>요금제 안내</h1>')
            if path in {"/welcome-payment.js", checkout, "/payments/checkout.js",
                        "/payments/gateway.js", "/payments/overlay.css", "/home/check.webp",
                        "/favicon.svg", "/home/FactType.woff2"}:
                return r.fulfill(path=STATIC / path[1:], headers=security_headers(path))
        if u.scheme == "https" and u.netloc == "stdpay.paywelcome.co.kr":
            # V003 on /payMain/pay if the PG cannot identify the merchant origin.
            # Neither the checkout path nor the order fragment belongs in Referer.
            if path == START or (not live and path == SDK):
                if req.all_headers().get("referer") != SITE + "/":
                    issues.append("missing or excessive PG referrer")
                    return r.abort()
            if not live and path == SDK and req.method == "GET":
                return r.fulfill(content_type="application/javascript", body="""
                    window.INIStdPay={pay:id=>{
                      const form = document.getElementById(id);
                      if (!form || window !== top) throw Error('nested SDK');
                      const modal = document.createElement('div');
                      modal.id='inicisModalDiv';
                      modal.style.cssText='position:fixed;inset:0';
                      const frame = document.createElement('iframe');
                      frame.name='mock-pg';
                      modal.append(frame);
                      document.body.append(modal);
                      form.target=frame.name;
                      form.action='https://stdpay.paywelcome.co.kr/payMain/pay';
                      form.submit();
                    }};""")
            if not live and path == START and req.method == "POST":
                fields = parse_qs(req.post_data)
                assert fields["returnUrl"] == [SITE + callback]
                assert fields["oid"] == [order["order_id"]]
                return r.fulfill(content_type="text/html; charset=utf-8", body=f"""
                    <form target="_top" method="POST" action="{SITE}{callback}">
                      <input type="hidden" name="orderNumber" value="{order['order_id']}">
                    </form>
                    <button onclick="window.open('/fixture/wallet','_blank')">카카오페이</button>
                    <script>function cardKakaopayNext() {{document.forms[0].submit()}}</script>""")
            if not live and path == "/fixture/wallet" and req.method == "GET":
                # Model a wallet returning to the PG frame via the top merchant window.
                return r.fulfill(content_type="text/html; charset=utf-8", body="""
                    <button onclick="opener.top.frames[0].cardKakaopayNext();window.close()">인증 완료</button>""")
            asset = req.method == "GET" and (
                req.resource_type in {"script", "stylesheet", "image", "font"}
                or path.startswith("/js/")
            )
            window_view = (req.method == "POST" and path not in requests and
                           (path == START or (path == CARD and START in requests)))
            if live and (asset or window_view):
                requests.append(path)
                return r.continue_()
        blocked.append((req.method, u.hostname))
        return r.abort()

    def console(message):
        if "Content Security Policy" in message.text or "Content-Security-Policy" in message.text:
            issues.append("CSP")

    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("HWT_CHROMIUM") or None)
        try:
            context = browser.new_context(viewport={"width": 1440, "height": 960},
                                          service_workers="block", locale="ko-KR")
            context.route("**/*", route)
            page = context.new_page()
            page.set_default_timeout(15000)
            page.on("console", console)
            page.on("pageerror", lambda err: issues.append("JS " + err.name))
            page.on("dialog", lambda d: (issues.append("dialog"), d.dismiss()))
            page.on("response", lambda r: responses.append((urlsplit(r.url).path, r.status))
                    if r.url.startswith(PG + "/") else None)
            assert page.goto(pricing).status == 200
            if live:
                page.get_by_role("heading", name="Plus", exact=True).wait_for()
                page.wait_for_load_state("networkidle")
                print("Deployed pricing loaded, disabled sales buttons:",
                      page.get_by_role("button", name="결제 준비 중").count())
                # Component test only. This order is signed locally; there is no
                # purchase button override and no production order API write.
                page.evaluate("""async order => {
                    const {openCardWindow} = await import('/payments/gateway.js');
                    openCardWindow(order, () => {});
                }""", order)
            else:
                assert page.evaluate("""async order => {
                    for (const [mode, env, test] of [
                        ['test','test',false], ['test','live',false],
                        ['live','test',false], ['live','live',true]
                    ]) {
                        window.HWTAuth = {paymentMode: mode};
                        try {
                            await window.launchPayment({...order, test, pg:{...order.pg,env}}, () => {});
                            return false;
                        } catch (_) {}
                    }
                    return sessionStorage.length === 0;
                }""", order)
                page.evaluate("""order => {
                    window.HWTAuth = {paymentMode:'live'};
                    return window.launchPayment(order, () => {});
                }""", order)
            page.wait_for_url(SITE + checkout + "#order=*")
            page.locator("#welcome-pay-form").wait_for(state="attached")
            assert page.evaluate("top === window")
            assert not page.evaluate("Object.keys(sessionStorage).some(k=>k.startsWith('welcome-order:'))")
            if live:
                # The SDK builds its own frame tree. Inspect the rendered PG frame
                # by origin and visible controls, independently of the SDK's wrapper IDs.
                card = None
                for _ in range(100):
                    page.wait_for_timeout(150)
                    if issues or any(method == "POST" for method, _ in blocked):
                        break
                    if (CARD, 200) not in responses:
                        continue
                    for child in page.frames[1:]:
                        if not child.url.startswith(PG + "/"):
                            continue
                        if child.locator('input[type="checkbox"]:visible').count() < 3:
                            continue
                        if child.frame_element().is_visible():
                            card = child
                            break
                    if card:
                        break
                assert card, ("PG card selector unavailable", issues, blocked[:5])
                card.evaluate("""async () => {
                    await document.fonts.ready;
                    await new Promise(requestAnimationFrame);
                }""")
                print("PG responses", [(u,s) for u,s in responses if u in (SDK, START, CARD)])
                assert all((u, 200) in responses for u in (SDK, START, CARD))
                assert not [d for d in blocked if d[0] == "POST"]
                assert card.parent_frame == page.main_frame
                assert not issues, issues
                if screenshot:
                    page.screenshot(path=screenshot)
                # Close only the synthetic UI. Do not select a wallet or submit a payment.
                page.evaluate("window.INIStdPay.viewOff()")
                page.get_by_role("link", name="결제 상태 확인").wait_for()
                assert not page.evaluate("sessionStorage.getItem('welcome-close-env')")
            else:
                card = page.frame_locator("#inicisModalDiv iframe")
                with context.expect_page(timeout=7500) as wallet:
                    card.get_by_role("button", name="카카오페이").press("Enter")
                wallet.value.get_by_role("button", name="인증 완료").click()
                page.wait_for_url(SITE + callback)
                assert callbacks == [callback]
                assert not requests and not blocked, blocked
                assert not page.evaluate("sessionStorage.getItem('welcome-close-env')")
            assert not issues, issues
            print("PASS", "deployed + live PG window" if live else "offline wallet popup to merchant POST",
                  "single PG frame, CSP and cleanup")
        finally:
            browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live-window", action="store_true")
    parser.add_argument("--screenshot", type=Path)
    args = parser.parse_args()
    if args.live_window:
        if sys.stdin.isatty() or not os.getenv("WELCOME_MID"):
            parser.error("Set WELCOME_MID and pipe the signing key to stdin.")
        order = make_order(os.environ["WELCOME_MID"].strip(), sys.stdin.read().strip())
    else:
        order = make_order("qaoffline1", uuid4().hex)
    exercise(order, args.live_window, args.screenshot)
