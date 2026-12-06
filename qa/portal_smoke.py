"""Real Chromium portal checks. All account/payment actions are local demonstrations."""
from __future__ import annotations

import argparse
from datetime import datetime
import hashlib
import json
from pathlib import Path
import platform
import re
import time
import traceback
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
EXAMPLE = "실무 경험을 축적했습니다. 자료를 검토하여 전달했습니다."
EDITED = "실무 경험을 쌓았습니다. 자료를 검토해 전달했습니다."
PASSWORD = "QaOnly-2026-Local!"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://127.0.0.1:8000")
    parser.add_argument("--output", type=Path, default=ROOT / "qa")
    parser.add_argument("--functional-only", action="store_true", help="Run before CSS is finalized; omit viewport checks")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    artifacts = args.output / "artifacts"
    artifacts.mkdir(exist_ok=True)
    started = time.perf_counter()
    results = {"at": datetime.now(ZoneInfo("Asia/Seoul")).isoformat(), "base_url": args.url,
               "platform": platform.platform(), "tests": [], "limitations": [
                   "Account, signup, subscription, payment and admin interactions are local UI demonstrations.",
                   "Actual review/accept requests use the frozen engine; no real authentication or payment is performed.",
                   "Chromium desktop/mobile viewports only; no claim of full WCAG or real mobile-device compliance."]}
    records = {"requests": [], "external_attempts": [], "password_sent": False,
               "unknown_api_paths": []}
    origin = urlsplit(args.url)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless=True)
        results["browser"] = browser.version
        context = browser.new_context(viewport={"width": 1360, "height": 1050},
                                      permissions=["clipboard-read", "clipboard-write"],
                                      accept_downloads=True, reduced_motion="reduce")
        context.set_default_timeout(15000)

        def route_network(route):
            request = route.request
            parsed = urlsplit(request.url)
            if parsed.scheme in ("http", "https") and (parsed.scheme, parsed.netloc) != (origin.scheme, origin.netloc):
                records["external_attempts"].append(parsed.scheme + "://" + parsed.netloc + parsed.path)
                route.abort("blockedbyclient")
                return
            body = request.post_data or ""
            if PASSWORD in body:
                records["password_sent"] = True
            if parsed.path.startswith("/api/"):
                records["requests"].append({"method": request.method, "path": parsed.path})
                if parsed.path not in ("/api/health", "/api/review", "/api/accept"):
                    records["unknown_api_paths"].append(parsed.path)
            route.continue_()
        context.route("**/*", route_network)

        def fresh(route="editor", unabortable=False):
            page = context.new_page()
            if unabortable:
                page.add_init_script("AbortController.prototype.abort=function(){};")
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.goto(args.url + "/#" + route, wait_until="networkidle")
            return page, errors

        def navigate(page, route):
            page.evaluate("route => { window.HWTPortal.navigate(route); }", route)
            expect(page).to_have_url(re.compile(r"#" + re.escape(route) + r"$"))
            expect(page.locator("#editor-view" if route == "editor" else "#portal-view")).to_be_visible()
            # Routing focuses its heading in requestAnimationFrame. Wait for that
            # handoff before a keyboard test deliberately focuses another control.
            expect(page.get_by_role("heading", level=1)).to_be_focused()

        def storage_empty(page):
            storage = page.evaluate("() => ({local: Object.keys(localStorage), session: Object.keys(sessionStorage)})")
            assert storage == {"local": [], "session": []}, storage
            assert not context.cookies(), "unexpected persistent cookie"
            return storage

        def quick_demo(page):
            navigate(page, "login")
            page.locator("#start-demo").click()
            expect(page.locator("#account-link")).to_have_attribute("href", "#account")

        def analyze_apply(page):
            navigate(page, "editor")
            page.locator("#generator").uncheck()
            page.locator("#source").fill(EXAMPLE)
            page.locator("#review").click()
            expect(page.locator("#total")).to_have_text("2")
            page.locator("#accept").click()
            expect(page.locator("#badge")).to_have_text("선택 적용 완료")
            expect(page.locator("#preview")).to_have_text(EDITED)

        def save_history(page, title):
            navigate(page, "editor")
            page.locator("#save-history").click()
            expect(page.locator("#portal-dialog[open]")).to_be_visible()
            page.locator("#document-title-input").fill(title)
            page.locator("#confirm-save").click()
            expect(page.locator("#portal-dialog[open]")).not_to_be_visible()

        def run(name, kind, action):
            before = time.perf_counter()
            try:
                detail = action() or {}
                results["tests"].append({"name": name, "kind": kind, "status": "passed",
                                         "seconds": round(time.perf_counter() - before, 3), **detail})
                print("PASS " + name, flush=True)
            except Exception as error:
                results["tests"].append({"name": name, "kind": kind, "status": "failed",
                                         "seconds": round(time.perf_counter() - before, 3),
                                         "error": str(error), "trace": traceback.format_exc()})
                print("FAIL " + name + ": " + str(error), flush=True)
            finally:
                for page in list(context.pages):
                    page.close()

        def routes():
            page, errors = fresh()
            checked = []
            for route in ("login", "signup", "pricing", "billing", "usage", "history", "admin", "account", "editor"):
                navigate(page, route)
                expect(page.get_by_role("heading", level=1)).to_have_count(1)
                checked.append(route)
            navigate(page, "pricing"); navigate(page, "usage")
            page.go_back(); expect(page).to_have_url(re.compile(r"#pricing$"))
            page.go_forward(); expect(page).to_have_url(re.compile(r"#usage$"))
            assert not errors, errors
            return {"routes": checked, "history_back_forward": True, "storage": storage_empty(page)}

        def login():
            page, errors = fresh("login")
            expect(page.locator("#portal-view")).to_contain_text("체험")
            page.locator("#demo-password").fill(PASSWORD)
            page.reload(wait_until="networkidle")
            expect(page.locator("#demo-password")).to_have_value("")
            page.locator("#demo-email").fill("invalid-email")
            page.locator("#demo-password").fill("short")
            page.locator("#auth-submit").click()
            expect(page.locator("#auth-error")).not_to_have_text("")
            expect(page).to_have_url(re.compile(r"#login$"))
            page.locator("#demo-email").fill("portal-qa@example.invalid")
            page.locator("#demo-password").fill(PASSWORD)
            page.locator('[data-action="toggle-password"]').first.click()
            expect(page.locator("#demo-password")).to_have_attribute("type", "text")
            page.locator('[data-action="toggle-password"]').first.click()
            expect(page.locator("#demo-password")).to_have_attribute("type", "password")
            page.locator("#auth-submit").click()
            expect(page.locator("#account-link")).to_have_attribute("href", "#account")
            navigate(page, "account")
            expect(page.locator("#portal-view")).to_contain_text("체험")
            assert not errors, errors
            return {"storage": storage_empty(page), "real_authentication": False, "password_empty_after_reload": True}

        def signup():
            page, errors = fresh("signup")
            page.locator("#demo-name").fill("QA 체험 사용자")
            page.locator("#demo-email").fill("portal-qa@example.invalid")
            page.locator("#demo-password").fill(PASSWORD)
            page.locator("#demo-confirm-password").fill("Not-The-Same-Password")
            page.locator("#auth-submit").click()
            expect(page.locator("#auth-error")).not_to_have_text("")
            page.locator("#demo-confirm-password").fill(PASSWORD)
            page.locator("#auth-submit").click()
            expect(page.locator("#auth-error")).not_to_have_text("")
            page.locator("#demo-consent").check(); page.locator("#auth-submit").click()
            expect(page.locator("#signup-continue")).to_be_visible()
            expect(page.locator("#portal-view")).to_contain_text("체험")
            page.locator("#signup-continue").click()
            expect(page.locator("#account-link")).to_have_attribute("href", "#account")
            assert not errors, errors
            return {"password_match_and_consent_required": True, "storage": storage_empty(page), "real_account_created": False}

        def pricing():
            page, errors = fresh(); quick_demo(page); navigate(page, "pricing")
            expect(page.locator("#portal-view")).to_contain_text(re.compile("예시|체험"))
            page.locator('[data-cycle="monthly"]').click()
            expect(page.locator('[data-cycle="monthly"]')).to_have_attribute("aria-pressed", "true")
            page.locator('[data-cycle="yearly"]').click()
            expect(page.locator('[data-cycle="yearly"]')).to_have_attribute("aria-pressed", "true")
            page.screenshot(path=str(artifacts / "portal-pricing.png"), full_page=True)
            page.locator('[data-plan="plus"]').click()
            expect(page.locator("#portal-dialog[open]")).to_be_visible()
            expect(page.locator("#portal-dialog[open]")).to_contain_text("체험")
            page.locator("#confirm-plan").click(); navigate(page, "billing")
            expect(page.locator("#current-plan-name")).to_contain_text(re.compile("Plus", re.I))
            expect(page.locator("#billing-cycle")).to_contain_text("연")
            before = page.locator("#billing-status").inner_text()
            page.locator("#cancel-plan").click()
            page.locator("#confirm-cancel").click()
            after = page.locator("#billing-status").inner_text()
            assert before != after or "Free" in page.locator("#current-plan-name").inner_text(), (before, after)
            assert not errors, errors
            return {"cycle_selection": ["monthly", "yearly"], "cancel_status": after,
                    "real_payment": False, "screenshot": "artifacts/portal-pricing.png", "storage": storage_empty(page)}

        def usage_history():
            page, errors = fresh(); navigate(page, "usage")
            expect(page.locator("#usage-count")).to_have_text("0회")
            analyze_apply(page)
            expect(page.locator("#save-history")).to_be_enabled()
            navigate(page, "usage"); expect(page.locator("#usage-count")).to_have_text("1회")
            # Apply revalidation is not billed as a second review.
            expect(page.locator("#usage-characters")).to_contain_text(str(len(EXAMPLE)))
            navigate(page, "history"); expect(page.locator("[data-document-id]")).to_have_count(0)
            save_history(page, "QA 첫 번째 편집")
            save_history(page, "QA 두 번째 편집")
            navigate(page, "history")
            expect(page.locator("[data-document-id]")).to_have_count(2)
            page.locator("#history-search").fill("없는 제목")
            expect(page.locator("[data-document-id]")).to_have_count(0)
            page.locator("#history-search").fill("첫 번째")
            expect(page.locator("[data-document-id]")).to_have_count(1)
            page.locator('[data-action="open-document"]').first.click()
            expect(page.locator("#portal-dialog[open]")).to_contain_text(EDITED)
            with page.expect_download() as event:
                page.locator("#download-document").click()
            download = event.value
            content = Path(download.path()).read_text(encoding="utf-8-sig")
            assert EDITED in content
            page.locator("#rename-document").click()
            page.locator("#document-title-input").fill("QA 이름 변경")
            page.locator("#confirm-rename").click()
            page.locator("#portal-dialog[open]").get_by_role("button", name="대화상자 닫기").click()
            navigate(page, "history"); page.locator("#history-search").fill("이름 변경")
            expect(page.locator("[data-document-id]")).to_have_count(1)
            page.screenshot(path=str(artifacts / "portal-history.png"), full_page=True)
            navigate(page, "editor"); page.locator("#source").fill("교체 전 임시 입력입니다.")
            navigate(page, "history")
            page.locator('[data-action="open-document"]').first.click()
            page.locator("#reopen-document").click()
            page.locator("#confirm-reopen").click()
            expect(page).to_have_url(re.compile(r"#editor$"))
            expect(page.locator("#source")).to_have_value(EXAMPLE)
            expect(page.locator("#badge")).to_have_text("분석 전")
            expect(page.locator("#copy")).to_be_disabled()
            navigate(page, "history"); page.locator("#history-search").fill("이름 변경")
            page.locator('[data-action="open-document"]').first.click()
            page.locator("#delete-document").click(); page.locator("#confirm-delete").click()
            page.locator("#history-search").fill("")
            expect(page.locator("[data-document-id]")).to_have_count(1)
            assert not errors, errors
            storage_empty(page)
            page.reload(wait_until="networkidle")
            expect(page.locator("[data-document-id]")).to_have_count(0)
            navigate(page, "usage"); expect(page.locator("#usage-count")).to_have_text("0회")
            navigate(page, "editor"); expect(page.locator("#source")).to_have_value("")
            expect(page.locator("#save-history")).to_be_disabled()
            return {"review_usage_count": 1, "accept_added_usage": 0, "explicit_saved_documents": 2,
                    "download_verified": True, "reopen_requires_review": True, "refresh_clears_documents_and_usage": True,
                    "screenshot": "artifacts/portal-history.png"}

        def logout():
            page, errors = fresh(); quick_demo(page); analyze_apply(page)
            save_history(page, "QA 로그아웃 초기화")
            navigate(page, "account"); page.locator("#logout-session").click()
            page.locator("#confirm-logout").click()
            expect(page).to_have_url(re.compile(r"#editor$"))
            expect(page.locator("#source")).to_have_value("")
            expect(page.locator("#account-link")).to_have_attribute("href", "#login")
            navigate(page, "history"); expect(page.locator("[data-document-id]")).to_have_count(0)
            navigate(page, "usage"); expect(page.locator("#usage-count")).to_have_text("0회")
            assert not errors, errors
            return {"logout_resets_tab_session": True, "storage": storage_empty(page)}

        def account_switch():
            page, errors = fresh(); analyze_apply(page)
            save_history(page, "QA 계정 전환 문서")
            navigate(page, "pricing")
            page.locator('[data-plan="plus"]').click(); page.locator("#confirm-plan").click()
            quick_demo(page)
            navigate(page, "billing"); expect(page.locator("#current-plan-name")).to_have_text("Plus")
            navigate(page, "history"); expect(page.locator("[data-document-id]")).to_have_count(1)
            for approve in (False, True):
                navigate(page, "login")
                page.locator("#demo-email").fill("second-qa@example.invalid")
                page.locator("#demo-password").fill(PASSWORD)
                page.locator("#auth-submit").click()
                expect(page.locator("#confirm-account-switch")).to_be_visible()
                if approve:
                    page.locator("#confirm-account-switch").click()
                else:
                    page.locator("#portal-dialog[open]").get_by_role("button", name="취소", exact=True).click()
                    navigate(page, "history"); expect(page.locator("[data-document-id]")).to_have_count(1)
            navigate(page, "account"); expect(page.locator("#account-email")).to_have_text("second-qa@example.invalid")
            navigate(page, "history"); expect(page.locator("[data-document-id]")).to_have_count(0)
            navigate(page, "usage"); expect(page.locator("#usage-count")).to_have_text("0회")
            navigate(page, "billing"); expect(page.locator("#current-plan-name")).to_have_text("Free")
            navigate(page, "editor"); expect(page.locator("#source")).to_have_value("")
            assert not errors, errors
            return {"guest_to_first_demo_preserves_documents": True, "switch_requires_confirmation": True,
                    "cancel_keeps_previous_session": True, "approved_switch_clears_previous_documents_and_usage": True,
                    "storage": storage_empty(page)}

        def late_review_reset():
            response = context.request.post(args.url + "/api/review", data={"text": EXAMPLE, "genre": "general", "generation_mode": "off"})
            assert response.status == 200
            fixture = response.json()
            page, errors = fresh(unabortable=True); quick_demo(page)
            pending = []
            page.route("**/api/review", lambda route: pending.append(route))
            navigate(page, "editor"); page.locator("#generator").uncheck()
            page.locator("#source").fill(EXAMPLE); page.locator("#review").click()
            page.wait_for_timeout(50); assert len(pending) == 1
            navigate(page, "account"); page.locator("#logout-session").click()
            page.locator("#confirm-logout").click()
            expect(page.locator("#source")).to_have_value("")
            pending[0].fulfill(json=fixture); page.wait_for_timeout(75)
            expect(page.locator("#source")).to_have_value("")
            expect(page.locator("#total")).to_have_text("0")
            expect(page.locator("#copy")).to_be_disabled()
            navigate(page, "usage"); expect(page.locator("#usage-count")).to_have_text("0회")
            assert not errors, errors
            return {"injection": "real review response delivered after confirmed session reset; AbortController cancellation disabled",
                    "stale_review_did_not_restore_document_or_usage": True}

        def admin():
            page, errors = fresh("admin")
            expect(page.locator("#portal-view")).to_contain_text(re.compile("예시|샘플|미리보기"))
            original = page.locator("[data-member-id]").count()
            assert original >= 2
            page.locator("#admin-search").fill("not-a-demo-member")
            expect(page.locator("[data-member-id]")).to_have_count(0)
            page.locator("#admin-search").fill("")
            expect(page.locator("[data-member-id]")).to_have_count(original)
            options = page.locator("#admin-role option").evaluate_all("nodes=>nodes.map(node=>node.value)")
            if len(options) > 1:
                page.locator("#admin-role").select_option(options[1])
                assert 0 < page.locator("[data-member-id]").count() <= original
                page.locator("#admin-role").select_option(options[0])
            page.locator("#admin-status").select_option("paused")
            assert 0 < page.locator("[data-member-id]").count() < original
            page.locator("#admin-status").select_option("all")
            page.screenshot(path=str(artifacts / "portal-admin.png"), full_page=True)
            page.locator("[data-member-id]").first.get_by_role("button").first.click()
            status_options = page.locator("#member-status option").evaluate_all("nodes=>nodes.map(node=>node.value)")
            old_status = page.locator("#member-status").input_value()
            target = next(value for value in status_options if value != old_status)
            page.locator("#member-status").select_option(target)
            role_options = page.locator("#member-role option").evaluate_all("nodes=>nodes.map(node=>node.value)")
            old_role = page.locator("#member-role").input_value()
            new_role = next(value for value in role_options if value != old_role)
            page.locator("#member-role").select_option(new_role)
            page.locator("#save-member").click()
            expect(page.locator("#portal-dialog[open]")).to_contain_text(re.compile("예시|체험|미리보기"))
            page.locator("#confirm-member-change").click()
            page.locator("[data-member-id]").first.get_by_role("button").first.click()
            expect(page.locator("#member-status")).to_have_value(target)
            expect(page.locator("#member-role")).to_have_value(new_role)
            assert not errors, errors
            return {"sample_members": original, "sample_status_change": [old_status, target],
                    "sample_role_change": [old_role, new_role], "status_filter": "paused",
                    "real_admin_mutation": False, "screenshot": "artifacts/portal-admin.png", "storage": storage_empty(page)}

        def mobile():
            page, errors = fresh("login")
            for width in (390, 320):
                page.set_viewport_size({"width": width, "height": 844})
                for route in ("login", "signup", "pricing", "billing", "usage", "history", "admin", "account", "editor"):
                    navigate(page, route)
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (width, route)
            page.set_viewport_size({"width": 390, "height": 844}); navigate(page, "pricing")
            cycle = page.locator('[data-cycle="yearly"]')
            cycle.focus(); page.keyboard.press("Enter")
            expect(cycle).to_have_attribute("aria-pressed", "true")
            expect(cycle).to_be_focused()
            page.screenshot(path=str(artifacts / "portal-mobile.png"), full_page=True)
            unnamed = page.evaluate("() => [...document.querySelectorAll('button,input,select,textarea')].filter(e=>e.getClientRects().length).filter(e=>!e.getAttribute('aria-label')&&!(e.labels&&e.labels.length)&&!e.textContent.trim()).map(e=>e.id)")
            assert not unnamed, unnamed
            assert not errors, errors
            return {"widths": [390, 320], "routes_checked": 9, "keyboard_cycle_selection": True,
                    "unnamed_visible_controls": unnamed, "screenshot": "artifacts/portal-mobile.png"}

        run("all_portal_routes_visible_heading_back_forward", "local_ui", routes)
        run("login_validation_password_toggle_demo_only", "local_account_demo", login)
        run("signup_confirmation_consent_demo_only", "local_account_demo", signup)
        run("monthly_yearly_plan_confirmation_cancel", "local_payment_demo", pricing)
        run("real_review_usage_explicit_history_crud_download_refresh", "real_engine_and_memory_ui", usage_history)
        run("logout_clears_editor_history_usage", "local_session", logout)
        run("first_demo_preserves_guest_account_switch_requires_clear_confirmation", "local_session", account_switch)
        run("late_review_after_session_reset_keeps_empty_editor_and_usage", "fault_real_response_fixture", late_review_reset)
        run("admin_sample_filter_confirmed_status_change", "sample_admin_ui", admin)
        if not args.functional_only:
            run("mobile_routes_320_390_keyboard_labels", "viewport_and_keyboard", mobile)
        results["network"] = records
        results["network_invariants_passed"] = not any((records["external_attempts"], records["password_sent"], records["unknown_api_paths"]))
        context.close(); browser.close()
    results["seconds"] = round(time.perf_counter() - started, 3)
    results["passed"] = sum(test["status"] == "passed" for test in results["tests"])
    results["failed"] = len(results["tests"]) - results["passed"]
    results["functional_only"] = args.functional_only
    results["source_sha256"] = {str(path.relative_to(ROOT)): hashlib.sha256(path.read_bytes()).hexdigest() if path.exists() else None
                                for path in (ROOT / "web_starter/static/portal.js", ROOT / "web_starter/static/portal.css",
                                             ROOT / "web_starter/static/index.html", ROOT / "web_starter/static/app.js")}
    path = args.output / "FRONTEND_BROWSER_RESULTS_20261206.json"
    path.write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n")
    print(f"{results['passed']}/{len(results['tests'])} passed; network invariants {results['network_invariants_passed']}; {path}")
    return 0 if not results["failed"] and results["network_invariants_passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
