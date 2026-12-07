"""Optional Chromium E2E. Start localhost first; HWT_CHROMIUM selects Chrome."""
from __future__ import annotations
import argparse, hashlib, json, os, platform, time, traceback
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright, expect
ROOT=Path(__file__).resolve().parents[1]
EXAMPLE="실무 경험을 축적했습니다. 자료를 검토하여 전달했습니다."
PARTIAL="실무 경험을 쌓았습니다. 자료를 검토하여 전달했습니다."
UNCHANGED="자료는 그대로 유지합니다."
def source_hashes():
    return {name:hashlib.sha256((ROOT/'web_starter/static'/name).read_bytes()).hexdigest()
      for name in ('index.html','style.css','portal.css','app.js','editor-api.js','portal.js','auth.js','import.js')}

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url",default=os.getenv("HWT_BASE_URL","http://127.0.0.1:8000"))
    parser.add_argument("--browser",default=os.getenv("HWT_CHROMIUM"))
    parser.add_argument("--output",type=Path,default=ROOT/"qa")
    parser.add_argument("--generation",action="store_true",help="Include generation UI cases and write separate results/artifacts")
    args=parser.parse_args(); args.output.mkdir(parents=True,exist_ok=True)
    artifacts=args.output/"artifacts"; artifacts.mkdir(exist_ok=True)
    results={"at":datetime.now(ZoneInfo("Asia/Seoul")).isoformat(),"base_url":args.url,
      "platform":platform.platform(),"source_sha256_start":source_hashes(),"tests":[],"limitations":[
      "Chromium desktop automation only; Safari, iOS/Android and real screen readers not tested.",
      "Labels, landmarks, keyboard, widths and sampled contrast do not constitute WCAG conformance.",
      "Fault-injected failure, rollback and stale responses do not measure engine quality or production availability."]}
    started=time.perf_counter()
    with sync_playwright() as p:
        executable=args.browser
        chrome=Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
        if not executable and chrome.exists(): executable=str(chrome)
        browser=p.chromium.launch(executable_path=executable,headless=True)
        results["browser"]=browser.version
        context=browser.new_context(viewport={"width":1360,"height":1050},
          permissions=["clipboard-read","clipboard-write"],reduced_motion="reduce")
        context.set_default_timeout(20000)
        def fresh(unabortable=False,generation=False):
            page=context.new_page()
            if unabortable: page.add_init_script("AbortController.prototype.abort=function(){};")
            errors=[]; page.on("pageerror",lambda error:errors.append(str(error)))
            # The public landing page now owns the bare URL; editor regressions
            # deliberately exercise the editor route rather than a landing CTA.
            page.goto(args.url.rstrip('/')+'/#editor',wait_until="networkidle")
            if not generation and page.locator("#generator").count():
                page.locator("#generator").uncheck()
                # Restore document focus so the first keyboard Tab remains the skip link.
                page.evaluate("document.body.tabIndex=-1; document.body.focus(); document.body.removeAttribute('tabindex');")
            return page,errors
        def analyze(page,text=EXAMPLE):
            page.locator("#source").fill(text); page.locator("#review").click()
            expect(page.locator(".workspace")).to_have_attribute("aria-busy","false")
            expect(page.locator("#accept")).to_be_enabled()
        def report(text,generation_mode="off"):
            r=context.request.post(args.url+"/api/review",data={"text":text,"genre":"general","generation_mode":generation_mode},headers={"origin":args.url.rstrip("/")})
            assert r.status==200,r.status
            return r.json()
        def run(name,kind,action):
            before=time.perf_counter()
            try:
                detail=action() or {}
                results["tests"].append({"name":name,"kind":kind,"status":"passed",
                  "seconds":round(time.perf_counter()-before,3),**detail})
                print("PASS "+name,flush=True)
            except Exception as error:
                results["tests"].append({"name":name,"kind":kind,"status":"failed",
                  "seconds":round(time.perf_counter()-before,3),"error":str(error),"trace":traceback.format_exc()})
                print("FAIL "+name+": "+str(error),flush=True)
            finally:
                for page in list(context.pages): page.close()

        def desktop():
            page,errors=fresh()
            page.locator("#example").click(); page.locator("#review").click()
            expect(page.locator("#total")).to_have_text("2")
            expect(page.locator("#source")).to_have_value(EXAMPLE)
            expect(page.locator("#preview u")).to_have_count(2)
            expect(page.locator("#copy")).to_be_disabled()
            page.locator("#list input").nth(1).uncheck()
            expect(page.locator("#preview u")).to_have_count(1)
            expect(page.locator("#preview")).to_have_text(PARTIAL)
            expect(page.locator("#list .excluded")).to_have_count(1)
            page.locator("#accept").click()
            expect(page.locator("#badge")).to_have_text("선택 적용 완료")
            expect(page.locator("#source")).to_have_value(EXAMPLE)
            expect(page.locator("#preview")).to_have_text(PARTIAL)
            page.locator("#copy").click()
            expect(page.locator("#status")).to_have_text("확정된 결과를 복사했습니다.")
            assert page.evaluate("navigator.clipboard.readText()")==PARTIAL
            shot="generation-baseline-desktop.png" if args.generation else "desktop.png"
            page.screenshot(path=str(artifacts/shot),full_page=True)
            assert not errors,errors
            return {"suggestions":2,"accepted":1,"clipboard":"read matched accepted output","screenshot":"artifacts/"+shot}
        def no_edits():
            page,errors=fresh(); analyze(page,UNCHANGED)
            expect(page.locator("#total")).to_have_text("0")
            expect(page.locator("#copy")).to_be_disabled()
            page.locator("#accept").click()
            expect(page.locator("#badge")).to_have_text("원문 유지 확인")
            page.locator("#copy").click()
            assert page.evaluate("navigator.clipboard.readText()")==UNCHANGED
            analyze(page); page.locator("#none").click()
            expect(page.locator("#preview")).to_have_text(EXAMPLE)
            expect(page.locator("#preview u")).to_have_count(0)
            page.locator("#all").click(); expect(page.locator("#preview u")).to_have_count(2)
            page.locator("#none").click(); page.locator("#accept").click()
            expect(page.locator("#badge")).to_have_text("원문 유지 확인")
            page.locator("#copy").click()
            assert page.evaluate("navigator.clipboard.readText()")==EXAMPLE
            assert not errors,errors
        def validation():
            page,errors=fresh(); expect(page.locator("#review")).to_be_disabled()
            page.locator("#source").fill(" "*5); expect(page.locator("#review")).to_be_disabled()
            page.locator("#source").fill("가"*20001); expect(page.locator("#review")).to_be_disabled()
            expect(page.locator("#source")).to_have_attribute("aria-invalid","true")
            expect(page.locator("#count")).to_have_text("20,001 / 20,000자")
            page.locator("#source").fill(EXAMPLE); page.locator(".protection summary").click()
            page.locator("#required").fill("원문에 없는 보호 표현")
            expect(page.locator("#review")).to_be_disabled()
            page.locator("#required").fill("실무 경험을 축적했습니다"); page.locator("#review").click()
            expect(page.locator("#total")).to_have_text("1")
            expect(page.locator("#preview")).to_contain_text("실무 경험을 축적했습니다")
            page.locator("#accept").click(); expect(page.locator("#badge")).to_have_text("선택 적용 완료")
            expect(page.locator("#preview")).to_have_text("실무 경험을 축적했습니다. 자료를 검토해 전달했습니다.")
            assert not errors,errors
        def unicode():
            page,errors=fresh()
            text='😀\n실무 경험을 축적했습니다.\n자료를 검토하여 전달했습니다.\n<img src=x onerror="window.__xss=1">'
            analyze(page,text); expect(page.locator("#total")).to_have_text("2")
            expected='😀\n실무 경험을 쌓았습니다.\n자료를 검토해 전달했습니다.\n<img src=x onerror="window.__xss=1">'
            assert page.locator("#preview").text_content()==expected
            assert page.locator("#preview img").count()==0
            assert page.evaluate("window.__xss===undefined")
            page.locator("#accept").click(); expect(page.locator("#badge")).to_have_text("선택 적용 완료")
            assert page.locator("#preview").text_content()==expected
            page.locator("#copy").click()
            assert page.evaluate("navigator.clipboard.readText()")==expected
            assert not errors,errors
        def invalidation():
            page,errors=fresh()
            for setting in ("source","genre","structure","required"):
                page.locator("#example").click(); page.locator("#review").click()
                expect(page.locator("#total")).to_have_text("2")
                if setting=="source": page.locator("#source").fill(UNCHANGED)
                elif setting=="genre": page.locator("#genre").select_option("business")
                elif setting=="structure": page.locator("#structure").check()
                else:
                    if not page.locator(".protection").evaluate("el=>el.open"): page.locator(".protection summary").click()
                    page.locator("#required").fill("자료")
                expect(page.locator("#total")).to_have_text("0")
                expect(page.locator("#copy")).to_be_disabled(); expect(page.locator("#accept")).to_be_disabled()
                expect(page.locator("#badge")).to_have_text("분석 전")
            page.locator("#clear").click(); expect(page.locator("#source")).to_have_value("")
            expect(page.locator("#required")).to_have_value(""); expect(page.locator("#source")).to_be_focused()
            assert not errors,errors
        def structure_policy():
            page,errors=fresh(); analyze(page,"자료에 대한 검토를 진행했습니다.")
            expect(page.locator("#total")).to_have_text("0")
            page.locator("#structure").check(); page.locator("#review").click()
            expect(page.locator("#total")).to_have_text("1")
            expect(page.locator("#list .item-category")).to_contain_text("문장 구조")
            page.locator("#accept").click(); expect(page.locator("#badge")).to_have_text("선택 적용 완료")
            expect(page.locator("#preview")).to_have_text("자료를 검토했습니다.")
            assert not errors,errors
        def network():
            page,errors=fresh()
            page.route("**/api/review",lambda route:route.abort("connectionfailed"))
            page.locator("#example").click(); page.locator("#review").click()
            expect(page.locator("#badge")).to_have_text("분석 실패")
            expect(page.locator("#source")).to_have_value(EXAMPLE)
            expect(page.locator("#copy")).to_be_disabled(); expect(page.locator("#review")).to_be_enabled()
            page.unroute("**/api/review"); page.locator("#review").click()
            expect(page.locator("#total")).to_have_text("2"); assert not errors,errors
        def stale_review():
            old,new=report(EXAMPLE),report(UNCHANGED)
            page,errors=fresh(True); pending=[]
            page.route("**/api/review",lambda route:pending.append(route))
            page.locator("#example").click(); page.locator("#review").click(); page.wait_for_timeout(50)
            assert len(pending)==1
            page.locator("#source").fill(UNCHANGED); page.locator("#review").click(); page.wait_for_timeout(50)
            assert len(pending)==2
            pending[0].fulfill(json=old); page.wait_for_timeout(75)
            expect(page.locator("#badge")).to_have_text("분석 중")
            expect(page.locator(".workspace")).to_have_attribute("aria-busy","true")
            expect(page.locator("#review")).to_be_disabled(); expect(page.locator("#total")).to_have_text("0")
            pending[1].fulfill(json=new); expect(page.locator("#badge")).to_have_text("변경 없음")
            expect(page.locator("#preview")).to_have_text(UNCHANGED); assert not errors,errors
            return {"injection":"abort disabled; older review arrives during newer review"}
        def stale_accept():
            old,new=report(EXAMPLE),report(UNCHANGED)
            r=context.request.post(args.url+"/api/accept",data={"text":EXAMPLE,"genre":"general",
              "source_sha256":old["source_sha256"],"selected_ids":[old["edits"][0]["id"]],"generation_mode":"off"},headers={"origin":args.url.rstrip("/")})
            assert r.status==200
            accepted=r.json(); page,errors=fresh(True); analyze(page)
            page.locator("#list input").nth(1).uncheck(); accepts=[]; reviews=[]
            page.route("**/api/accept",lambda route:accepts.append(route))
            page.route("**/api/review",lambda route:reviews.append(route))
            page.locator("#accept").click(); page.wait_for_timeout(50); assert len(accepts)==1
            page.locator("#source").fill(UNCHANGED); page.locator("#review").click(); page.wait_for_timeout(50)
            assert len(reviews)==1
            accepts[0].fulfill(json=accepted); page.wait_for_timeout(75)
            expect(page.locator(".workspace")).to_have_attribute("aria-busy","true")
            expect(page.locator("#badge")).to_have_text("분석 중"); expect(page.locator("#copy")).to_be_disabled()
            reviews[0].fulfill(json=new); expect(page.locator("#preview")).to_have_text(UNCHANGED)
            expect(page.locator("#copy")).to_be_disabled(); assert not errors,errors
            return {"injection":"old accept arrives during new review; current busy state retained"}
        def rollback():
            page,errors=fresh(); analyze(page)
            page.route("**/api/accept",lambda route:route.fulfill(json={"status":"rolled_back",
              "applied":False,"output":EXAMPLE,"edits":[],"checks":{"numbers":False},
              "generation_mode":"off","semantic_equivalence_verified":False}))
            page.locator("#accept").click(); expect(page.locator("#badge")).to_have_text("원문 유지")
            expect(page.locator("#source")).to_have_value(EXAMPLE)
            expect(page.locator("#preview")).to_have_text(EXAMPLE)
            expect(page.locator("#copy")).to_be_disabled(); expect(page.locator("#accept")).to_be_disabled()
            expect(page.locator("#review")).to_be_enabled(); assert not errors,errors
        def clipboard_denied():
            page,errors=fresh(); analyze(page); page.locator("#accept").click()
            expect(page.locator("#copy")).to_be_enabled(); expected=page.locator("#preview").text_content()
            page.evaluate("() => { navigator.clipboard.writeText=async()=>{throw new DOMException('denied','NotAllowedError')}; }")
            page.locator("#copy").click(); expect(page.locator("#status")).to_contain_text("직접 복사")
            expect(page.locator("#preview")).to_be_focused()
            assert page.evaluate("window.getSelection().toString()")==expected
            assert not errors,errors
        def mobile():
            page,errors=fresh(); page.set_viewport_size({"width":390,"height":844})
            page.keyboard.press("Tab"); expect(page.locator(".skip-link")).to_be_focused()
            page.keyboard.press("Enter"); expect(page.locator("#source")).to_be_focused()
            page.locator("#source").fill(EXAMPLE); page.keyboard.press("Tab")
            expect(page.locator("#clear")).to_be_focused(); page.keyboard.press("Tab")
            expect(page.locator("#review")).to_be_focused(); page.keyboard.press("Enter")
            expect(page.locator("#total")).to_have_text("2")
            check=page.locator("#list input").nth(1); check.focus(); page.keyboard.press("Space")
            expect(check).not_to_be_checked(); page.locator("#accept").focus(); page.keyboard.press("Enter")
            expect(page.locator("#badge")).to_have_text("선택 적용 완료")
            page.locator("#copy").focus(); page.keyboard.press("Enter")
            assert page.evaluate("navigator.clipboard.readText()")==PARTIAL
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
            shot="generation-baseline-mobile.png" if args.generation else "mobile.png"
            page.screenshot(path=str(artifacts/shot),full_page=True)
            for width in (390,320):
                page.set_viewport_size({"width":width,"height":844})
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth"),width
            assert not errors,errors
            return {"widths":[390,320],"screenshot":"artifacts/"+shot,
              "keyboard":"skip/input/analyze/checkbox/apply/copy verified"}
        def accessibility():
            page,errors=fresh()
            checks=page.evaluate(r"""() => {
              const visible=e=>e.getClientRects().length>0;
              const unnamed=[...document.querySelectorAll('input,textarea,select,button')].filter(visible).filter(e=>!e.getAttribute('aria-label')&&!(e.labels&&e.labels.length)&&!e.textContent.trim()).map(e=>e.id);
              const lum=c=>c.slice(0,3).map(n=>{n/=255;return n<=.04045?n/12.92:((n+.055)/1.055)**2.4}).reduce((v,n,i)=>v+n*[.2126,.7152,.0722][i],0);
              const parse=s=>(s.match(/[\d.]+/g)||[]).map(Number);
              const samples=['.intro-copy','#count','.preview.empty','.preview.empty small','.empty-list','.guide p','#status'];
              const contrasts=samples.map(selector=>{
                const el=document.querySelector(selector),s=getComputedStyle(el);let node=el,bg;
                while(node){const c=parse(getComputedStyle(node).backgroundColor);if(c.length===3||c[3]===1){bg=c;break;}node=node.parentElement;}
                bg=bg||[255,255,255];const a=lum(parse(s.color)),b=lum(bg);
                return {selector,foreground:s.color,background:bg.slice(0,3),ratio:+((Math.max(a,b)+.05)/(Math.min(a,b)+.05)).toFixed(2),gradient_approximation:selector.includes('preview')};
              });
              const ph=parse(getComputedStyle(document.querySelector('#source'),'::placeholder').color);
              contrasts.push({selector:'#source::placeholder',ratio:+(1.05/(lum(ph)+.05)).toFixed(2)});
              return {language:document.documentElement.lang,main:document.querySelectorAll('main').length,h1:document.querySelectorAll('h1').length,live_region:document.querySelector('#status').getAttribute('aria-live'),unnamed_controls:unnamed,contrasts};
            }""")
            assert checks["language"]=="ko" and checks["main"]==1 and checks["h1"]==1
            assert checks["live_region"]=="polite" and not checks["unnamed_controls"]
            assert all(c["ratio"]>=4.5 for c in checks["contrasts"]),json.dumps(checks,ensure_ascii=False)
            assert not errors,errors
            return checks

        generated_source="자료를 검토해서 전달했습니다."
        generated_output="자료를 검토해 전달했습니다."
        def generation_real():
            page,errors=fresh(generation=True)
            expect(page.locator("#generator")).to_be_checked()
            expect(page.locator("#all")).to_have_text("규칙만 선택")
            page.locator("#generation-example").click()
            expect(page.locator("#source")).to_have_value(generated_source)
            expect(page.locator("#total")).to_have_text("0")
            with page.expect_response(lambda response:response.url.endswith("/api/review")) as event:
                page.locator("#review").click()
            response=event.value; assert response.status==200
            data=response.json(); neural=[edit for edit in data["edits"] if edit.get("source")=="generator"]
            assert len(neural)==1 and neural[0]["replacement"]==generated_output,data
            assert neural[0].get("default_selected") is False
            expect(page.locator(".generated-item input")).not_to_be_checked()
            expect(page.locator("#preview")).to_have_text(generated_source)
            expect(page.locator("#copy")).to_be_disabled()
            expect(page.locator("#generation-status")).to_contain_text("신경망 문장 제안 1개")
            page.locator(".generated-item input").check()
            expect(page.locator("#preview")).to_have_text(generated_output)
            with page.expect_response(lambda response:response.url.endswith("/api/accept")) as accepted_event:
                page.locator("#accept").click()
            accepted=accepted_event.value; assert accepted.status==200
            assert accepted.json()["output"]==generated_output
            expect(page.locator("#badge")).to_have_text("선택 적용 완료")
            expect(page.locator("#source")).to_have_value(generated_source)
            page.locator("#copy").click(); assert page.evaluate("navigator.clipboard.readText()")==generated_output
            page.screenshot(path=str(artifacts/"generation-desktop.png"),full_page=True)
            page.locator("#generator").uncheck()
            expect(page.locator("#copy")).to_be_disabled(); expect(page.locator("#total")).to_have_text("0")
            assert not errors,errors
            return {"actual_generator_output":generated_output,"default_selected":False,
              "clipboard":"matched real accept output","screenshot":"artifacts/generation-desktop.png"}
        def generation_overlap():
            # Test the UI's collision policy using one real neural edit plus an
            # explicitly synthetic alternative rule; never treat it as engine quality.
            data=report(generated_source,"suggest")
            neural=next(edit for edit in data["edits"] if edit.get("source")=="generator")
            rule={**neural,"id":"0"*24,"source":"rule","rule":"ui_collision_fixture",
                  "start":4,"end":8,"original":"검토해서","replacement":"검토하여",
                  "preview_start":4,"preview_end":8,
                  "default_selected":True,"reason":"UI overlap test fixture"}
            data["edits"]=[rule,neural]
            data["preview"]=generated_source[:4]+"검토하여"+generated_source[8:]
            page,errors=fresh(generation=True)
            page.route("**/api/review",lambda route:route.fulfill(json=data))
            analyze(page,generated_source)
            rule_check=page.locator('#list input[data-edit-id="'+rule["id"]+'"]')
            neural_check=page.locator(".generated-item input")
            expect(rule_check).to_be_checked(); expect(neural_check).not_to_be_checked()
            neural_check.check(); expect(rule_check).not_to_be_checked()
            expect(page.locator("#list input:checked")).to_have_count(1)
            expect(page.locator("#preview")).to_have_text(generated_output)
            expect(page.locator("#status")).to_contain_text("같은 구간")
            rule_check.check(); expect(neural_check).not_to_be_checked()
            neural_check.check(); page.locator("#all").click()
            expect(rule_check).to_be_checked(); expect(neural_check).not_to_be_checked()
            assert not errors,errors
            return {"injection":"real generated response + synthetic same-span rule; no accept performed"}
        def generation_stale():
            old=report(generated_source,"suggest"); current=report(generated_source,"off")
            page,errors=fresh(True,generation=True); pending=[]
            page.route("**/api/review",lambda route:pending.append(route))
            page.locator("#source").fill(generated_source); page.locator("#review").click()
            page.wait_for_timeout(50); assert len(pending)==1
            assert pending[0].request.post_data_json["generation_mode"]=="suggest"
            page.locator("#generator").uncheck()
            expect(page.locator("#badge")).to_have_text("분석 전")
            page.locator("#review").click(); page.wait_for_timeout(50); assert len(pending)==2
            assert pending[1].request.post_data_json["generation_mode"]=="off"
            pending[0].fulfill(json=old); page.wait_for_timeout(75)
            expect(page.locator("#total")).to_have_text("0")
            expect(page.locator("#badge")).to_have_text("분석 중")
            expect(page.locator(".workspace")).to_have_attribute("aria-busy","true")
            pending[1].fulfill(json=current)
            expect(page.locator("#total")).to_have_text("0")
            expect(page.locator("#preview")).to_have_text(generated_source)
            expect(page.locator("#generation-status")).to_have_text("")
            assert not errors,errors
            return {"injection":"real on/off response fixtures, aborted request deliberately allowed to finish"}
        def generation_unavailable():
            data=report(EXAMPLE,"off")
            data["generation_mode"]="suggest"
            data["generation"]={**data["generation"],"mode":"suggest","status":"unavailable","failure":"model_unavailable"}
            page,errors=fresh(generation=True)
            page.route("**/api/review",lambda route:route.fulfill(json=data))
            analyze(page)
            expect(page.locator("#total")).to_have_text("2")
            expect(page.locator("#generation-status")).to_contain_text("생성 모델")
            expect(page.locator("#generation-status")).to_contain_text("사용할 수 없어 기본 편집 제안만")
            expect(page.locator("#generation-status")).to_have_class("generation-status error")
            expect(page.locator("#source")).to_have_value(EXAMPLE)
            expect(page.locator("#copy")).to_be_disabled(); assert not errors,errors
            return {"injection":"model-unavailable metadata on real rule response; physical model files untouched"}
        def generation_mobile():
            page,errors=fresh(generation=True); page.set_viewport_size({"width":390,"height":844})
            analyze(page,generated_source)
            check=page.locator(".generated-item input")
            expect(check).not_to_be_checked(); check.focus(); page.keyboard.press("Space")
            expect(check).to_be_checked(); expect(check).to_be_focused()
            page.locator("#accept").focus(); page.keyboard.press("Enter")
            expect(page.locator("#badge")).to_have_text("선택 적용 완료")
            page.locator("#copy").focus(); page.keyboard.press("Enter")
            assert page.evaluate("navigator.clipboard.readText()")==generated_output
            page.screenshot(path=str(artifacts/"generation-mobile.png"),full_page=True)
            for width in (390,320):
                page.set_viewport_size({"width":width,"height":844})
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth"),width
            assert not errors,errors
            return {"widths":[390,320],"screenshot":"artifacts/generation-mobile.png",
              "keyboard":"real neural checkbox/apply/copy verified"}
        def generation_mixed():
            source=generated_source+" "+EXAMPLE
            expected=generated_output+" 실무 경험을 쌓았습니다. 자료를 검토해 전달했습니다."
            page,errors=fresh(generation=True); analyze(page,source)
            expect(page.locator("#total")).to_have_text("3")
            expect(page.locator("#list input:checked")).to_have_count(2)
            neural=page.locator(".generated-item input")
            expect(neural).not_to_be_checked(); neural.check()
            expect(page.locator("#list input:checked")).to_have_count(3)
            page.locator("#all").click()
            expect(neural).not_to_be_checked()
            expect(page.locator("#list input:checked")).to_have_count(2)
            neural.check(); page.locator("#accept").click()
            expect(page.locator("#badge")).to_have_text("선택 적용 완료")
            expect(page.locator("#source")).to_have_value(source)
            expect(page.locator("#preview")).to_have_text(expected)
            page.locator("#copy").click()
            assert page.evaluate("navigator.clipboard.readText()")==expected
            assert not errors,errors
            return {"real_rule_edits":2,"real_generator_edits":1,"accepted":3,"output":expected}

        run("desktop_real_review_partial_accept_clipboard","real_engine",desktop)
        run("no_suggestion_deselect_original_copy","real_engine",no_edits)
        run("empty_overlength_required_protection","real_engine",validation)
        run("emoji_newlines_literal_xss_offsets","real_engine",unicode)
        run("source_options_invalidate_selection","real_engine",invalidation)
        run("structure_off_then_explicit_on","real_engine",structure_policy)
        run("network_failure_and_real_retry","fault_then_real_engine",network)
        run("stale_review_preserves_new_busy_state","fault_real_response_fixtures",stale_review)
        run("stale_accept_does_not_commit","fault_real_response_fixtures",stale_accept)
        run("rollback_original_and_copy_disabled","fault_injection",rollback)
        run("clipboard_denied_selects_result","fault_after_real_accept",clipboard_denied)
        run("mobile_390_320_keyboard_clipboard","real_engine",mobile)
        run("labels_landmarks_live_region_sampled_contrast","computed_styles",accessibility)
        if args.generation:
            run("generator_default_on_real_candidate_select_accept_copy","real_generator",generation_real)
            run("generator_rule_overlap_exclusive_and_rules_only_select_all","fault_real_generation_response_fixture",generation_overlap)
            run("generation_mode_change_ignores_stale_response","fault_real_response_fixtures",generation_stale)
            run("missing_generator_message_keeps_rule_suggestions","fault_real_rule_response_fixture",generation_unavailable)
            run("generation_mobile_keyboard_390_320_copy","real_generator",generation_mobile)
            run("mixed_real_rules_and_generator_select_accept_copy","real_generator_and_rules",generation_mixed)
        context.close(); browser.close()
    results["seconds"]=round(time.perf_counter()-started,3)
    results["source_sha256_end"]=source_hashes()
    results["source_unchanged_during_run"]=results["source_sha256_start"]==results["source_sha256_end"]
    results["passed"]=sum(t["status"]=="passed" for t in results["tests"])
    results["failed"]=len(results["tests"])-results["passed"]
    run_date=results["at"][:10].replace("-", "")
    prefix=("GENERATION_BROWSER_RESULTS_" if args.generation else "BROWSER_RESULTS_")+run_date
    dest=args.output/(prefix+".json")
    dest.write_text(json.dumps(results,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    lines=[f"Chromium: {results['passed']}/{len(results['tests'])} passed",
      f"Date: {results['at']}",f"Browser: {results['browser']}",f"Seconds: {results['seconds']}"]
    for test in results["tests"]:
        lines.append(f"{test['status'].upper()} [{test['kind']}] {test['name']} ({test['seconds']}s)")
        if "error" in test: lines.append(test["error"])
    lines.extend(["Limitations:",*results["limitations"]])
    (args.output/(prefix+".txt")).write_text("\n".join(lines)+"\n",encoding="utf-8")
    print(f"{results['passed']}/{len(results['tests'])} passed; {dest}")
    return 1 if results["failed"] else 0
if __name__=="__main__": raise SystemExit(main())

