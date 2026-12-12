"""Verify a pushed user-site revision on Firebase Hosting. Uses synthetic guest input only."""
import argparse
import hashlib
import json
import os
import subprocess
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SITE = "https://factaiwrite.web.app"
STATIC = "web_starter/static/"


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision", default="HEAD", help="deployed Git commit")
    parser.add_argument("--browser", default=os.getenv("HWT_CHROMIUM"))
    args = parser.parse_args()
    rev = git("rev-parse", "--verify", args.revision + "^{commit}").decode().strip()
    paths = git("ls-tree", "-r", "--name-only", rev, "--", STATIC).decode().splitlines()
    assert paths
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=args.browser, headless=True)
        ctx = browser.new_context()
        ctx.set_default_timeout(40000)
        for path in paths:
            url = SITE + "/" + path[len(STATIC):]
            response = ctx.request.get(url)
            assert response.ok, (url, response.status)
            assert hashlib.sha256(response.body()).digest() == hashlib.sha256(git("show", rev + ":" + path)).digest(), path
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(SITE, wait_until="domcontentloaded")
        expect(page.locator("#fact-home h1")).to_be_visible()
        assert page.title().endswith("FactAI")
        expect(page.locator("#account-link")).to_be_hidden()
        expect(page.locator("#workspace-nav")).to_be_hidden()
        assert page.locator('#workspace-nav a[href="#admin"]').count() == 0
        page.get_by_role("button", name="네이버 블로그", exact=True).click()
        expect(page.locator(".fa-result p")).to_have_text("입장권은 미리 구매했어요.")
        page.locator(".fa-copy .fa-go").click()
        expect(page.locator("#editor-view")).to_be_visible()
        page.wait_for_function("HWTAuth.ready")
        assert page.evaluate("HWTAuth.available && !HWTAuth.localDemo && !HWTAuth.user")
        # Guest entry points must not read a file or submit a document.
        forbidden = []
        def block_document(route):
            forbidden.append(route.request.url)
            route.abort()
        for endpoint in ('ai-review','review','accept','documents','documents/**'):
            page.route('**/api/'+endpoint,block_document)
        expect(page.locator("#source")).not_to_be_editable()
        expect(page.locator("#upload")).to_be_disabled()
        for control in ("#source", "#pick", "#review"):
            page.locator(control).click()
            expect(page.locator("#login-dialog")).to_be_visible()
            expect(page.locator("#auth-id")).to_be_visible(timeout=40000)
            page.locator("#login-close").click()
            expect(page.locator("#login-dialog")).to_be_hidden()
            expect(page.locator("#source")).to_have_value("")
        assert not forbidden, forbidden
        page.evaluate("location.hash='models'")
        expect(page.locator("#portal-view")).to_contain_text("신경망 실행 정보")
        page.locator('.member-editor').click()
        expect(page.locator("#source")).to_have_value("")
        expect(page.get_by_role("button", name="초기화", exact=True)).to_be_disabled()
        expect(page.locator(".result-panel")).to_be_hidden()
        expect(page.locator("#copy")).to_be_disabled()
        page.evaluate("location.hash='admin'")
        expect(page.locator("#editor-view")).to_be_visible()
        expect(page).to_have_url(SITE + "/pages/editor/#editor")
        assert not errors, errors
        health = ctx.request.get(SITE + "/api/health").json()
        assert health["status"] == "ok" and health["accounts"] == "firebase"
        # Fault injection only inside a second browser tab. No service setting changes.
        recovery = ctx.new_page()
        recovery.route("**/api/health", lambda route: route.fulfill(status=503, json={"detail": "test"}))
        recovery.goto(SITE + "/#editor", wait_until="domcontentloaded")
        recovery.locator("#source").click()
        expect(recovery.get_by_role("button", name="연결 다시 확인")).to_be_visible()
        assert not recovery.locator("#start-demo").count() and not recovery.locator("#demo-password").count()
        recovery.unroute("**/api/health")
        recovery.get_by_role("button", name="연결 다시 확인").click()
        expect(recovery.locator("#auth-id")).to_be_visible(timeout=40000)
        recovery.locator('#login-close').click()
        expect(recovery.locator('#login-dialog')).to_be_hidden()
        expect(recovery.locator("#source")).not_to_be_editable()
        print(json.dumps({"site": SITE, "commit": rev, "matched_assets": len(paths),
                          "firebase_auth_form": True, "guest_review": "login_required",
                          "guest_draft_preserved": True, "admin_ui": False, "auth_fault_recovery": True,
                          "engine": health["engine_version"], "service": health["service_version"]}))
        ctx.close()
        browser.close()


if __name__ == "__main__":
    main()
