"""Synthetic file-import regression; no editing/member POST requests are allowed.

Run against the accounts=off local server:
  .venv/bin/python qa/file_import_smoke.py --url http://127.0.0.1:8765

TXT and minimal DOCX fixtures are generated in memory. Chromium prints a small
synthetic Korean page to PDF in memory; the app's own PDF.js reads that PDF.
No source files, real documents, accounts, remote data, or deployment are changed.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import time
from urllib.parse import urlsplit
import zipfile

try:
    from playwright.sync_api import expect, sync_playwright
except ImportError as error:
    raise SystemExit("Install Playwright in the QA environment before running this script.") from error

ROOT = Path(__file__).resolve().parents[1]
ORIGINAL = "기존 원문을 유지합니다. 😀\n저장하지 않은 합성 문장입니다."
DOCX_TEXT = "첫 번째 문장입니다. 😀\n두 번째\t문장입니다.\n줄바꿈을 유지합니다."
DOCX_XML = '''<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body><w:p><w:r><w:t>첫 번째 문장입니다. 😀</w:t></w:r></w:p>
<w:p><w:r><w:t>두 번째</w:t><w:tab/><w:t>문장입니다.</w:t><w:br/>
<w:t>줄바꿈을 유지합니다.</w:t></w:r></w:p></w:body></w:document>'''


def docx_bytes(compression: int) -> bytes:
    memory = io.BytesIO()
    with zipfile.ZipFile(memory, "w", compression=compression) as archive:
        archive.writestr("word/document.xml", DOCX_XML.encode("utf-8"))
    return memory.getvalue()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://127.0.0.1:8765")
    parser.add_argument("--chromium", default=os.environ.get("HWT_CHROMIUM"))
    parser.add_argument("--pdf-font", choices=("Arial", "Apple SD Gothic Neo"), default="Arial",
                        help="Arial prints normal whitespace mappings; Apple SD Gothic Neo can reproduce a Chromium control-character mapping failure.")
    args = parser.parse_args()
    origin = urlsplit(args.url.rstrip("/"))
    if origin.scheme != "http" or origin.hostname not in ("127.0.0.1", "localhost", "::1"):
        raise SystemExit("Only a local HTTP server is allowed.")
    base = f"{origin.scheme}://{origin.netloc}"
    script_hash = hashlib.sha256((ROOT / "web_starter/static/import.js").read_bytes()).hexdigest()
    records = {"posts": [], "external": [], "page_errors": [], "dialogs": []}
    results = []
    started = time.monotonic()
    with sync_playwright() as playwright:
        executable = args.chromium
        chrome = Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
        if executable is None and chrome.is_file():
            executable = str(chrome)
        browser = playwright.chromium.launch(headless=True, executable_path=executable)
        context = browser.new_context(viewport={"width": 1280, "height": 950}, reduced_motion="reduce")
        context.set_default_timeout(15000)
        health = context.request.get(base + "/api/health")
        assert health.ok and health.json().get("accounts") == "off", "Use the accounts=off local server."

        def guard(route):
            request = route.request
            parsed = urlsplit(request.url)
            if request.method not in ("GET", "HEAD"):
                records["posts"].append({"method": request.method, "path": parsed.path})
                return route.abort("blockedbyclient")
            if parsed.scheme in ("http", "https") and (parsed.scheme, parsed.netloc) != (origin.scheme, origin.netloc):
                records["external"].append(request.url)
                return route.abort("blockedbyclient")
            route.continue_()

        context.route("**/*", guard)
        page = context.new_page()
        page.on("pageerror", lambda error: records["page_errors"].append(str(error)))
        decision = {"accept": True}

        def dialog_handler(dialog):
            records["dialogs"].append({"type": dialog.type, "accepted": decision["accept"]})
            dialog.accept() if decision["accept"] else dialog.dismiss()

        page.on("dialog", dialog_handler)
        page.goto(base + "/#editor", wait_until="networkidle")
        expect(page.locator("#source")).to_be_visible()
        expect(page.locator("#upload")).to_be_disabled()
        page.locator("#pick").click()
        page.locator("#start-demo").click()
        expect(page.locator("#source")).to_be_editable()
        expect(page.locator("#upload")).to_be_enabled()

        def upload(name, content, mime="application/octet-stream"):
            page.locator("#upload").set_input_files({"name": name, "mimeType": mime, "buffer": content})
            page.wait_for_function("""() => !document.getElementById('pick').disabled &&
                document.getElementById('file-note').textContent !== '파일을 읽는 중입니다…'""")
            return page.locator("#file-note").inner_text()

        def run(name, check):
            before = time.monotonic()
            try:
                detail = check()
                results.append({"name": name, "status": "passed", "seconds": round(time.monotonic()-before, 3), **(detail or {})})
                print("PASS " + name, flush=True)
            except Exception as error:
                results.append({"name": name, "status": "failed", "error": str(error)})
                print("FAIL " + name + ": " + str(error), flush=True)

        def valid(name, content, expected, mime="application/octet-stream"):
            page.locator("#source").fill("")
            note = upload(name, content, mime)
            expect(page.locator("#source")).to_have_value(expected)
            assert "불러옴" in note, note
            expect(page.locator("#source")).to_be_focused()
            expect(page.locator("#copy")).to_be_disabled()
            expect(page.locator("#accept")).to_be_disabled()
            return {"note": note, "characters": len(expected)}

        txt = "첫 문장입니다. 😀\r\n두 번째 줄입니다."
        normalized = txt.replace("\r\n", "\n")
        run("korean_utf8_bom_emoji_newline", lambda: valid("문서.txt", txt.encode("utf-8-sig"), normalized, "text/plain"))
        run("korean_utf16_bom_emoji", lambda: valid("utf16.txt", txt.encode("utf-16"), normalized, "text/plain"))
        run("minimal_deflated_docx", lambda: valid("합성.docx", docx_bytes(zipfile.ZIP_DEFLATED), DOCX_TEXT))
        run("minimal_stored_docx", lambda: valid("stored.docx", docx_bytes(zipfile.ZIP_STORED), DOCX_TEXT))

        def pdf_check(korean=True):
            lines = ["한글 PDF 확인 문장입니다.", "두 번째 합성 문장을 읽습니다."] if korean else ["Synthetic PDF document.", "A second paragraph for import."]
            print_page = context.new_page()
            print_page.set_content('''<!doctype html><html lang="ko"><meta charset="utf-8">
                <style>body{font-family:"''' + args.pdf_font + '''",sans-serif;font-size:18px;line-height:1.6}</style>'''
                + "".join("<p>" + line + "</p>" for line in lines) + "</html>")
            print_page.evaluate("document.fonts.ready")
            pdf = print_page.pdf(format="A4")
            print_page.close()
            page.locator("#source").fill(ORIGINAL)
            note = upload("synthetic.pdf", pdf, "application/pdf")
            actual = page.locator("#source").input_value()
            if not all(line in actual for line in lines):
                extracted = page.evaluate("""async bytes => {
                    const pdf = await import('/pdf/pdf.min.mjs');
                    pdf.GlobalWorkerOptions.workerSrc = '/pdf/pdf.worker.min.mjs';
                    const task = pdf.getDocument({data:new Uint8Array(bytes),isEvalSupported:false,useWasm:false,disableFontFace:true});
                    try {
                      const doc = await task.promise, values=[];
                      for(let n=1;n<=doc.numPages;n++) {
                        const page=await doc.getPage(n), content=await page.getTextContent();
                        values.push(content.items.filter(item=>typeof item.str==='string').map(item=>({text:item.str,font:item.fontName})));
                      }
                      return values;
                    } finally { await task.destroy(); }
                }""", list(pdf))
                raise AssertionError({"note": note, "original_preserved": actual == ORIGINAL,
                                      "pdfjs_direct_text_items": extracted})
            assert "PDF" in note and "불러옴" in note, note
            expect(page.locator("#copy")).to_be_disabled()
            expect(page.locator("#accept")).to_be_disabled()
            return {"note": note, "pdf_bytes": len(pdf), "extracted_text": actual}

        run("browser_generated_korean_text_pdf", pdf_check)
        run("browser_generated_latin_text_pdf", lambda: pdf_check(False))

        def invalid(name, content, expected_note):
            page.locator("#source").fill(ORIGINAL)
            note = upload(name, content)
            expect(page.locator("#source")).to_have_value(ORIGINAL)
            assert expected_note in note, note
            expect(page.locator("#pick")).to_be_enabled()
            return {"note": note, "original_preserved": True}

        run("damaged_docx_preserves_original", lambda: invalid("broken.docx", b"PK\x03\x04broken", "DOCX 형식"))
        run("damaged_pdf_preserves_original", lambda: invalid("broken.pdf", b"%PDF-1.7\nbroken", "파일을 열 수 없습니다"))
        run("empty_txt_preserves_original", lambda: invalid("empty.txt", b"", "빈 파일"))
        run("unsupported_extension_preserves_original", lambda: invalid("sample.csv", b"a,b", "TXT, DOCX, PDF"))
        run("oversized_text_preserves_original", lambda: invalid("long.txt", ("가" * 20001).encode(), "20,000자"))
        run("binary_text_preserves_original", lambda: invalid("binary.txt", b"hello\x00world", "읽을 수 있는 본문"))

        def overwrite(accepted):
            page.locator("#source").fill(ORIGINAL)
            decision["accept"] = accepted
            count = len(records["dialogs"])
            note = upload("replacement.txt", "새 합성 원문입니다. 😀".encode("utf-8"), "text/plain")
            expect(page.locator("#source")).to_have_value("새 합성 원문입니다. 😀" if accepted else ORIGINAL)
            assert len(records["dialogs"]) == count + 1
            assert records["dialogs"][-1] == {"type": "confirm", "accepted": accepted}
            assert ("불러옴" if accepted else "기존 원문을 유지") in note
            decision["accept"] = True
            return {"note": note, "confirmation_honored": True}

        run("cancel_replacement_preserves_original", lambda: overwrite(False))
        run("confirm_replacement_loads_text", lambda: overwrite(True))
        page.wait_for_timeout(250)

        def no_submission():
            assert not records["posts"], records["posts"]
            assert not records["external"], records["external"]
            assert not records["page_errors"], records["page_errors"]
            assert hashlib.sha256((ROOT / "web_starter/static/import.js").read_bytes()).hexdigest() == script_hash
            return {"remote_requests": 0, "non_get_requests": 0, "page_errors": 0, "import_source_unchanged": True}

        run("no_analysis_or_remote_submission", no_submission)
        report = {"base_url": base, "browser": browser.version, "pdf_print_font": args.pdf_font, "import_sha256": script_hash,
                  "passed": sum(item["status"] == "passed" for item in results), "total": len(results),
                  "seconds": round(time.monotonic()-started, 3), "tests": results,
                  "limitations": ["Chromium only; synthetic text fixtures, not scanned/password-protected or complex layout documents.",
                                  "No analysis was requested; non-GET and external network requests were monitored and blocked."]}
        browser.close()
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["passed"] == report["total"] else 1


if __name__ == "__main__":
    sys.exit(main())
