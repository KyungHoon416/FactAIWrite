"""Local public UI E2E; synthetic documents only, no account/payment writes.

Run after starting a local server:
  .venv/bin/python qa/user_frontend_smoke.py --url http://127.0.0.1:8765
Fault cases use captured real API responses; they are not engine quality tests.
"""
from __future__ import annotations
import argparse
from copy import deepcopy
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
NEURAL = "자료를 검토해서 전달했습니다."
STATIC = ("index.html", "style.css", "portal.css", "app.js", "editor-api.js", "portal.js", "auth.js", "import.js")


def source_hashes():
    return {name: hashlib.sha256((ROOT / "web_starter/static" / name).read_bytes()).hexdigest() for name in STATIC}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://127.0.0.1:8765")
    parser.add_argument("--output", type=Path, default=ROOT / "qa/20261207-user-frontend")
    args = parser.parse_args()
    args.url = args.url.rstrip("/")
    origin = urlsplit(args.url)
    if origin.scheme != "http" or origin.hostname not in ("127.0.0.1", "localhost"):
        raise SystemExit("Only a local HTTP server is authorized for this suite.")
    args.output.mkdir(parents=True, exist_ok=True)
    artifacts = args.output / "artifacts"
    artifacts.mkdir(exist_ok=True)
    result = {"at": datetime.now(ZoneInfo("Asia/Seoul")).isoformat(), "base_url": args.url,
              "platform": platform.platform(), "source_sha256_start": source_hashes(), "tests": [],
              "limitations": ["Chromium desktop automation and emulated 320/390px viewports; no physical mobile, Safari, Firefox or screen reader test.",
                              "No production deployment, real member signup/login, billing, PG or operational data was changed.",
                              "Fault responses verify frontend safety; they do not measure engine language quality or outage resilience.",
                              "Keyboard, labels and computed contrast samples are partial accessibility checks, not WCAG certification."]}
    records = {"requests": [], "blocked": []}
    started = time.perf_counter()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless=True)
        context = browser.new_context(viewport={"width": 1440, "height": 1050}, reduced_motion="reduce",
                                      permissions=["clipboard-read", "clipboard-write"])
        context.set_default_timeout(12000)
        result["browser"] = browser.version
        health = context.request.get(args.url + "/api/health")
        assert health.status == 200
        result["health"] = health.json()
        assert result["health"]["accounts"] == "off", "Use accounts=off local mode only."

        def guard(route):
            request = route.request
            parsed = urlsplit(request.url)
            external = parsed.scheme in ("http", "https") and (parsed.scheme, parsed.netloc) != (origin.scheme, origin.netloc)
            mutation = request.method not in ("GET", "HEAD") and parsed.path not in ("/api/review", "/api/accept")
            unknown = parsed.path.startswith("/api/") and parsed.path not in ("/api/health", "/api/review", "/api/accept")
            if external or mutation or unknown:
                records["blocked"].append({"method": request.method, "path": parsed.path, "host": parsed.netloc})
                route.abort("blockedbyclient")
            else:
                route.continue_()

        context.route("**/*", guard)
        context.on("request", lambda request: records["requests"].append({"method": request.method, "path": urlsplit(request.url).path}))

        def fresh(route="editor", generation=False):
            page = context.new_page()
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.goto(args.url + ("/#" + route if route else "/"), wait_until="networkidle")
            if route == "editor" and not generation:
                page.locator("#generator").uncheck()
            return page, errors

        def navigate(page, route):
            page.evaluate("route => { location.hash = route; }", route)
            expect(page).to_have_url(re.compile("#" + re.escape(route) + "$"))
            expect(page.locator("#editor-view" if route in ("editor", "analysis", "result") else "#portal-view")).to_be_visible()

        def review(page, text=EXAMPLE):
            page.locator("#source").fill(text)
            with page.expect_response(lambda response: response.url.endswith("/api/review")) as pending:
                page.locator("#review").click()
            response = pending.value
            assert response.status == 200, response.status
            data = response.json()
            expect(page.locator("#accept")).to_be_enabled()
            return data

        def fixture(text=EXAMPLE, mode="off"):
            response = context.request.post(args.url + "/api/review", data={"text": text, "genre": "general", "allow_structure": False,
                                           "required": [], "generation_mode": mode}, headers={"Origin": args.url})
            assert response.status == 200, response.status
            return response.json()

        def shot(page, name):
            page.screenshot(path=str(artifacts / name), full_page=True)
            return "artifacts/" + name

        def run(name, kind, fn):
            before = time.perf_counter()
            try:
                detail = fn() or {}
                result["tests"].append({"name": name, "kind": kind, "status": "passed", "seconds": round(time.perf_counter()-before, 3), **detail})
                print("PASS " + name, flush=True)
            except Exception as error:
                result["tests"].append({"name": name, "kind": kind, "status": "failed", "seconds": round(time.perf_counter()-before, 3),
                                        "error": str(error), "trace": traceback.format_exc()})
                print("FAIL " + name + ": " + str(error), flush=True)
                if context.pages:
                    shot(context.pages[-1], "failure-" + name + ".png")
            finally:
                for page in list(context.pages):
                    page.close()

        def public_routes():
            page, errors = fresh("")
            expect(page.locator(".home-hero")).to_be_visible()
            expect(page.locator("#editor-view")).not_to_be_visible()
            expect(page.locator(".home-sample-note")).to_contain_text("고정 예시")
            home = shot(page, "home-desktop.png")
            page.get_by_role("link", name="문서 편집 시작 →", exact=True).click()
            expect(page.locator("#editor-view")).to_be_visible()
            page.locator("#source").fill("화면 이동 중에도 유지하는 합성 문장입니다.")
            for route in ("about", "help", "models", "error", "unknown-qa-route"):
                navigate(page, route)
                expect(page.locator("#portal-view h1")).to_be_visible()
                if route in ("error", "unknown-qa-route"):
                    expect(page.locator("#portal-view")).to_contain_text("페이지를 찾을 수 없어요")
                navigate(page, "editor")
                expect(page.locator("#source")).to_have_value("화면 이동 중에도 유지하는 합성 문장입니다.")
            navigate(page, "analysis"); expect(page.locator("#source")).to_be_focused()
            navigate(page, "result"); expect(page.locator("#preview")).to_be_focused()
            page.go_back(); expect(page.locator("#source")).to_be_focused()
            page.go_forward(); expect(page.locator("#preview")).to_be_focused()
            page.evaluate("location.hash='admin'")
            expect(page).to_have_url(re.compile(r"#editor$"))
            expect(page.locator('a[href="#admin"]')).to_have_count(0)
            for alias, target in (("analysis", "source"), ("result", "preview")):
                direct, direct_errors = fresh(alias)
                expect(direct.locator("#" + target)).to_be_focused()
                assert not direct_errors, direct_errors
                direct.close()
            assert not errors, errors
            return {"routes": ["home", "editor", "about", "help", "models", "error", "unknown", "analysis", "result"], "input_preserved": True, "admin_redirect": True, "screenshot": home}

        def location_restore():
            page, errors = fresh()
            source = "😀\n" + EXAMPLE
            data = review(page, source)
            assert len(data["edits"]) == 2
            selected = page.locator("#list input:checked").count()
            offsets = []
            for edit in data["edits"]:
                page.locator('.edit-location[data-edit-id="' + edit["id"] + '"]').click()
                expect(page.locator('#list .item[data-edit-id="' + edit["id"] + '"]')).to_have_class(re.compile(r"\bfocused\b"))
                expect(page.locator('#preview [data-edit-id="' + edit["id"] + '"]')).to_have_class(re.compile(r"\bfocused-edit\b"))
                actual = page.locator("#source").evaluate("e=>({text:e.value.slice(e.selectionStart,e.selectionEnd),start:e.selectionStart,end:e.selectionEnd})")
                assert actual["text"] == edit["original"], actual
                assert actual["start"] == len(source[:edit["start"]].encode("utf-16-le")) // 2
                assert actual["end"] == len(source[:edit["end"]].encode("utf-16-le")) // 2
                assert page.locator("#list input:checked").count() == selected
                offsets.append({"codepoint_start": edit["start"], "utf16_start": actual["start"], "selected_text_matches": True})
            with page.expect_response(lambda response: response.url.endswith("/api/accept")) as pending:
                page.locator("#accept").click()
            accepted = pending.value.json()
            expect(page.locator("#copy")).to_be_enabled()
            page.locator("#copy").click()
            assert page.evaluate("navigator.clipboard.readText()") == accepted["output"]
            expect(page.locator("#source")).to_have_value(source)
            desktop = shot(page, "editor-desktop.png")
            page.locator("#restore-original").click()
            expect(page.locator("#preview")).to_have_text(source)
            expect(page.locator("#source")).to_have_value(source)
            expect(page.locator("#list input:checked")).to_have_count(0)
            expect(page.locator("#copy")).to_be_disabled()
            assert not page.evaluate("HWTInsights.read().result.confirmed")
            page.locator("#accept").click()
            expect(page.locator("#badge")).to_have_text("원문 유지 확인")
            page.locator("#copy").click()
            assert page.evaluate("navigator.clipboard.readText()") == source
            assert not errors, errors
            return {"offsets": offsets, "restore_clears_confirmation_and_selection": True, "original_copy_after_revalidation": True, "screenshot": desktop}

        def model_truth():
            page, errors = fresh("models")
            expect(page.locator("#models-status")).to_have_text("분석 전")
            expect(page.locator("#models-edit-count")).to_have_text("분석 전")
            expect(page.locator("#models-attempted")).to_have_text("미확인")
            expect(page.locator("#models-generated-applied")).to_have_text("확정 전")
            expect(page.locator("#portal-view")).to_contain_text("모델별 실제 추론 호출 수")
            assert page.locator(".model-disclosures strong").all_text_contents() == ["이 API에서 미제공"] * 5
            navigate(page, "editor")
            data = review(page, NEURAL)
            insights = page.evaluate("HWTInsights.read()")
            assert insights["engineVersion"] == data["version"]
            assert insights["serviceVersion"] == data["service_version"]
            assert insights["review"]["editCount"] == len(data["edits"])
            assert insights["review"]["roundTripMs"] >= 0
            assert insights["generation"]["attempted"] == data["generation"]["attempted"]
            assert insights["generation"]["suggested"] == data["generation"]["suggested"]
            assert not any(key in json.dumps(insights) for key in ("source_sha256", "original", "replacement"))
            navigate(page, "models")
            expect(page.locator("#models-edit-count")).to_have_text(str(len(data["edits"])) + "개")
            expect(page.locator("#models-attempted")).to_have_text(str(data["generation"]["attempted"]) + "개")
            expect(page.locator("#models-suggested")).to_have_text(str(data["generation"]["suggested"]) + "개")
            expect(page.locator("#models-generated-applied")).to_have_text("확정 전")
            assert NEURAL not in page.locator("#portal-view").inner_text()
            screenshot = shot(page, "models-desktop.png")
            navigate(page, "editor")
            neural = page.locator('.generated-item input')
            if neural.count(): neural.first.check()
            page.locator("#accept").click()
            expect(page.locator("#copy")).to_be_enabled()
            committed = page.evaluate("HWTInsights.read()")
            assert committed["result"]["generatedApplied"] == min(1, neural.count())
            navigate(page, "models")
            expect(page.locator("#models-generated-applied")).to_have_text(str(committed["result"]["generatedApplied"]) + "개")
            navigate(page, "editor")
            page.locator("#source").fill("수정된 합성 문장입니다.")
            navigate(page, "models")
            expect(page.locator("#models-edit-count")).to_have_text("분석 전")
            assert not errors, errors
            return {"response_generation": data["generation"], "insights": insights, "unprovided_fields_explicit": True, "screenshot": screenshot}

        def malformed_review():
            valid = fixture()
            outcomes = []
            for kind in ("offset", "version", "premature_commit"):
                page, errors = fresh()
                broken = deepcopy(valid)
                if kind == "offset": broken["edits"][0]["start"] += 1
                if kind == "version": broken["service_version"] = "999.0.0"
                if kind == "premature_commit": broken.update(output="원문과 다른 잘못된 결과", applied=True)
                page.route("**/api/review", lambda route: route.fulfill(json=broken))
                page.locator("#source").fill(EXAMPLE); page.locator("#review").click()
                expect(page.locator("#badge")).to_have_text("분석 실패")
                expect(page.locator("#source")).to_have_value(EXAMPLE)
                expect(page.locator("#copy")).to_be_disabled(); expect(page.locator("#accept")).to_be_disabled()
                expect(page.locator("#total")).to_have_text("0")
                assert page.evaluate("HWTInsights.read().state") == "error"
                assert not errors, errors
                outcomes.append(kind); page.close()
            return {"rejected_variants": outcomes, "injection": "mutated copies of one real review response"}

        def malformed_accept():
            page, errors = fresh()
            review(page)
            page.route("**/api/accept", lambda route: route.fulfill(json={"status": "user_selected", "output": "바뀐 주체와 수치 999", "edits": [],
                          "checks": {"numbers": True}, "applied": True, "generation_mode": "off", "semantic_equivalence_verified": False}))
            page.locator("#accept").click()
            expect(page.locator("#badge")).to_have_text("미확정 · 재시도 가능")
            expect(page.locator("#copy")).to_be_disabled()
            expect(page.locator("#source")).to_have_value(EXAMPLE)
            assert "999" not in page.locator("#preview").inner_text()
            assert not page.evaluate("HWTInsights.read().result.confirmed")
            assert not errors, errors
            return {"injection": "unrelated output and missing selected edits rejected"}

        def failure_retry():
            page, errors = fresh()
            page.locator("#source").fill(EXAMPLE)
            for kind in ("unavailable", "invalid_json", "network"):
                def inject(route):
                    if kind == "network": route.abort("connectionfailed")
                    elif kind == "invalid_json": route.fulfill(content_type="application/json", body="{broken")
                    else: route.fulfill(status=503, json={"detail": "synthetic unavailable"})
                page.route("**/api/review", inject)
                page.locator("#review").click()
                expect(page.locator("#badge")).to_have_text("분석 실패")
                expect(page.locator("#source")).to_have_value(EXAMPLE)
                expect(page.locator("#copy")).to_be_disabled()
                expect(page.locator("#review")).to_be_enabled()
                page.unroute("**/api/review", inject)
            data = review(page)
            assert len(data["edits"]) == 2
            assert not errors, errors
            return {"faults": ["503", "invalid_json", "network_abort"], "retry": "real API succeeded"}

        def long_document():
            page, errors = fresh()
            source = "😀 첫 문장입니다.\n" + "\n".join(["실무 경험을 축적했습니다."] * 80)
            data = review(page, source)
            assert len(data["edits"]) == 80
            expect(page.locator("#count")).to_have_text(f"{len(source):,} / 20,000자")
            last = data["edits"][-1]
            page.locator('.edit-location[data-edit-id="' + last["id"] + '"]').click()
            location = page.locator("#source").evaluate("e=>({text:e.value.slice(e.selectionStart,e.selectionEnd),scroll:e.scrollTop})")
            assert location["text"] == last["original"] and location["scroll"] > 0, location
            expect(page.locator("#source")).to_have_value(source)
            page.locator("#none").click(); page.locator("#accept").click()
            expect(page.locator("#copy")).to_be_enabled()
            page.locator("#copy").click()
            assert page.evaluate("navigator.clipboard.readText()") == source
            assert not errors, errors
            return {"characters": len(source), "suggestions": len(data["edits"]), "last_location_scroll_top": location["scroll"], "original_preserved": True}

        def keyboard():
            page, errors = fresh("")
            page.evaluate("document.body.tabIndex=-1;document.body.focus();document.body.removeAttribute('tabindex')")
            page.keyboard.press("Tab"); expect(page.locator(".skip-link")).to_be_focused()
            page.keyboard.press("Enter"); expect(page.locator("#source")).to_be_focused()
            page.locator("#generator").uncheck()
            review(page)
            locate = page.locator(".edit-location").first
            locate.focus(); page.keyboard.press("Enter")
            expect(page.locator("#source")).to_be_focused()
            page.set_viewport_size({"width": 390, "height": 844})
            page.locator("#source").evaluate("element=>element.blur()")
            expect(page.locator("#jump-suggestions")).to_be_visible()
            page.locator("#jump-suggestions").focus(); page.keyboard.press("Enter")
            expect(page.locator("#suggestions-heading")).to_be_focused()
            checkbox = page.locator("#list input").first
            checkbox.focus(); page.keyboard.press("Space"); expect(checkbox).not_to_be_checked()
            page.locator("#restore-original").focus(); page.keyboard.press("Enter")
            expect(page.locator("#list input:checked")).to_have_count(0)
            navigate(page, "help")
            faq = page.locator(".public-faq summary").first
            faq.focus(); page.keyboard.press("Enter")
            assert faq.evaluate("e=>e.parentElement.open")
            assert not errors, errors
            return {"controls": ["skip link", "location jump", "suggestions jump", "checkbox", "restore", "FAQ"]}

        def mobile():
            page, errors = fresh("")
            checks = []
            for width in (320, 390):
                page.set_viewport_size({"width": width, "height": 844})
                for route in ("home", "editor", "about", "help", "models", "error"):
                    navigate(page, route)
                    metric = page.evaluate("({width:innerWidth,scroll:document.documentElement.scrollWidth})")
                    assert metric["scroll"] <= width, {"route": route, **metric}
                    checks.append({"width": width, "route": route, "scroll_width": metric["scroll"]})
            navigate(page, "editor"); page.locator("#generator").uncheck()
            data = review(page)
            page.locator(".edit-location").last.click()
            page.locator("#accept").click(); expect(page.locator("#copy")).to_be_enabled()
            editor = shot(page, "editor-mobile.png")
            navigate(page, "home"); home = shot(page, "home-mobile.png")
            navigate(page, "models"); model = shot(page, "models-mobile.png")
            assert page.locator("#models-edit-count").inner_text() == str(len(data["edits"])) + "개"
            assert not errors, errors
            return {"viewports": checks, "screenshots": [editor, home, model]}

        def no_persistence():
            page, errors = fresh()
            page.locator("#source").fill("새로고침 뒤 남기지 않는 합성 문장입니다.")
            assert page.evaluate("Object.keys(localStorage).length") == 0
            assert page.evaluate("Object.keys(sessionStorage).length") == 0
            page.reload(wait_until="networkidle")
            expect(page.locator("#source")).to_have_value("")
            expect(page.locator("#total")).to_have_text("0")
            assert page.evaluate("HWTInsights.read().review") is None
            assert not records["blocked"], records["blocked"]
            assert not errors, errors
            return {"local_storage_keys": 0, "session_storage_keys": 0, "source_empty_after_reload": True, "unexpected_requests": 0}

        def unavailable_accounts():
            variants = []
            for kind in ("health_unavailable", "hosted_accounts_off"):
                page = context.new_page(); errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                def health_response(route):
                    if kind == "health_unavailable": route.fulfill(status=503, json={"detail": "QA health failure"})
                    else: route.fulfill(json={**result["health"], "mode": "hosted_demo"})
                page.route("**/api/health", health_response)
                page.goto(args.url + "/#login", wait_until="networkidle")
                for route in ("login", "signup", "pricing", "billing"):
                    navigate(page, route)
                    expect(page.locator("#portal-view")).to_contain_text("연결을 확인하지 못했어요")
                    expect(page.locator("#demo-password")).to_have_count(0)
                    expect(page.locator("#start-demo")).to_have_count(0)
                    expect(page.locator("[data-plan]")).to_have_count(0)
                assert page.evaluate("HWTAuth.localDemo") is False
                page.unroute("**/api/health", health_response)
                page.get_by_role("button", name="연결 다시 확인", exact=True).click()
                expect(page.locator("#current-plan-name")).to_be_visible()
                assert page.evaluate("HWTAuth.localDemo") is True
                assert not errors, errors
                variants.append(kind); page.close()
            return {"faults": variants, "demo_credentials_or_plans_not_fabricated": True, "local_health_retry_recovers": True}

        run("public_routes_aliases_history_input_preservation", "real_browser", public_routes)
        run("unicode_location_accept_restore_revalidate_copy", "real_engine", location_restore)
        run("models_show_real_summary_and_unprovided_fields", "real_engine", model_truth)
        run("invalid_review_contracts_are_rejected", "fault_real_response_fixture", malformed_review)
        run("unrelated_accept_output_is_never_committed", "fault_after_real_review", malformed_accept)
        run("http_json_network_errors_preserve_input_and_retry", "fault_then_real_engine", failure_retry)
        run("long_document_last_location_and_original_copy", "real_engine", long_document)
        run("keyboard_skip_location_restore_and_faq", "real_engine_keyboard", keyboard)
        run("public_mobile_320_390_and_real_edit", "real_engine_emulated_viewports", mobile)
        run("no_persistent_document_or_external_member_payment_request", "storage_network_observation", no_persistence)
        run("account_unavailability_never_falls_back_to_fake_demo", "fault_health_then_real_retry", unavailable_accounts)
        context.close(); browser.close()
    result["network"] = records
    result["source_sha256_end"] = source_hashes()
    result["source_unchanged_during_run"] = result["source_sha256_start"] == result["source_sha256_end"]
    result["seconds"] = round(time.perf_counter()-started, 3)
    result["passed"] = sum(test["status"] == "passed" for test in result["tests"])
    result["failed"] = len(result["tests"]) - result["passed"]
    path = args.output / "USER_FRONTEND_RESULTS_20261207.json"
    path.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (args.output / "USER_FRONTEND_RESULTS_20261207.txt").write_text(
        "\n".join([f"Chromium {result['passed']}/{len(result['tests'])} passed", f"Date: {result['at']}",
                   *[f"{t['status'].upper()} [{t['kind']}] {t['name']}" + ("\n"+t['error'] if 'error' in t else '') for t in result['tests']],
                   "Limitations:", *result['limitations']]) + "\n", encoding="utf-8")
    print(f"{result['passed']}/{len(result['tests'])} passed; {path}", flush=True)
    return 1 if result["failed"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
