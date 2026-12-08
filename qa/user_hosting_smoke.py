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
        expect(page.locator("#portal-view h1")).to_be_visible()
        assert page.title().endswith("FactAIwrite")
        assert page.locator('#workspace-nav a[href="#admin"]').count() == 0
        page.locator("#account-link").click()
        expect(page.locator("#auth-id")).to_be_visible(timeout=40000)
        assert page.evaluate("HWTAuth.available && !HWTAuth.localDemo && !HWTAuth.user")
        page.locator('#workspace-nav a[href="#editor"]').click()
        sample = "자료를 검토해서 전달했습니다."
        page.locator("#source").fill(sample)
        with page.expect_response(lambda r: r.url == SITE + "/api/review", timeout=50000) as pending:
            page.locator("#review").click()
        review = pending.value.json()
        assert review["generation_mode"] == "suggest" and review["edits"]
        expect(page.locator(".edit-location").first).to_be_visible()
        # Choose one real suggested edit and compare DOM with server-confirmed output.
        if page.locator("#none").is_enabled():
            page.locator("#none").click()
        page.locator("#list input[type=checkbox]").first.check()
        with page.expect_response(lambda r: r.url == SITE + "/api/accept", timeout=50000) as pending:
            page.locator("#accept").click()
        accepted = pending.value.json()
        assert accepted["status"] == "user_selected" and accepted["edits"] and accepted["output"] != sample
        expect(page.locator("#preview")).to_have_text(accepted["output"])
        expect(page.locator("#copy")).to_be_enabled()
        page.locator("#view-result").click()
        expect(page.locator("#preview")).to_be_focused()
        page.locator('#workspace-nav a[href="#models"]').click()
        expect(page.locator("#portal-view")).to_contain_text(review["generation"]["model_version"])
        page.locator('#workspace-nav a[href="#editor"]').click()
        page.locator("#restore-original").click()
        expect(page.locator("#preview")).to_have_text(sample)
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
        recovery.locator("#source").fill("연결 복구 예문")
        recovery.locator("#account-link").click()
        expect(recovery.get_by_role("button", name="연결 다시 확인")).to_be_visible()
        assert not recovery.locator("#start-demo").count() and not recovery.locator("#demo-password").count()
        recovery.unroute("**/api/health")
        recovery.get_by_role("button", name="연결 다시 확인").click()
        expect(recovery.locator("#auth-id")).to_be_visible(timeout=40000)
        recovery.locator('#workspace-nav a[href="#editor"]').click()
        expect(recovery.locator("#source")).to_have_value("연결 복구 예문")
        print(json.dumps({"site": SITE, "commit": rev, "matched_assets": len(paths),
                          "firebase_auth_form": True, "guest_review": review["status"],
                          "guest_accept": accepted["status"], "restored": True, "admin_ui": False, "auth_fault_recovery": True,
                          "engine": health["engine_version"], "service": health["service_version"]}))
        ctx.close()
        browser.close()


if __name__ == "__main__":
    main()
