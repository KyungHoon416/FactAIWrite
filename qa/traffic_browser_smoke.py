"""Exercise real user DOM events with a local HTTP fixture. No production writes."""
import json
import os
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1] / 'web_starter/static'
BASE = 'https://factaiwrite.web.app'


def main():
    events = []
    enabled = False
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get('HWT_CHROMIUM') or None)
        page = browser.new_page()
        def route(req):
            path = urlsplit(req.request.url).path
            if path == '/api/health':
                return req.fulfill(json={'status':'ok','accounts':'firebase','mode':'hosted_demo',
                    'engine_version':'5.0','service_version':'0.3','traffic_collection':enabled,'traffic_version':1})
            if path == '/auth.js':
                return req.fulfill(content_type='application/javascript', body="""window.HWTAuth={ready:true,available:true,
                    user:null,profile:null,callbacks:[],onChange(fn){this.callbacks.push(fn)}};""")
            if path == '/api/traffic/events':
                assert 'referer' not in req.request.headers
                events.append((req.request.post_data_json,req.request.headers.get('authorization')))
                return req.fulfill(status=204)
            if path.startswith('/api/published-policies/'):
                return req.fulfill(json={'version':0,'changes':[]})
            if path=='/api/operator-info':
                return req.fulfill(json=dict(operator='HaeDab',department='HaeDab 정보보호팀',email='dbwjdals99@gmail.com'))
            if path.startswith('/api/'): return req.fulfill(status=404,json={})
            file = ROOT / (path.lstrip('/') or 'index.html')
            if req.request.is_navigation_request() and path.startswith('/pages/'):
                file=ROOT/'index.html'
            if file.is_dir(): file = file / 'index.html'
            if file.is_file(): return req.fulfill(path=file)
            return req.fulfill(status=404)
        page.route('**/*',route)
        page.goto(BASE+'/#privacy')
        notice=page.locator('#traffic-notice')
        expect(notice.get_by_role('heading',name='이용 통계 (선택)')).to_be_visible()
        for text in ('동의하거나 철회하는 방법','현재 탭','7일 후 만료','400일 후 만료','내 활동만 따로 지울 수 없습니다'):
            expect(notice).to_contain_text(text)
        expect(page.locator('#traffic-consent input')).to_be_hidden()
        assert not events
        article = page.locator('.embedded-policy')
        expect(article.locator('h2[id^="article-"]')).to_have_count(16)
        for value in ('HaeDab 정보보호팀','dbwjdals99@gmail.com','2026년 12월 19일'):
            expect(notice).to_contain_text(value)
        for label in ('회원 탈퇴','개인정보 삭제 요청','동의 철회'):
            expect(page.get_by_text(label, exact=True)).to_have_count(0)
        original = (ROOT / 'privacy-policy.html').read_text()
        assert article.evaluate("""(el, html) => {
            const main = new DOMParser().parseFromString(html,'text/html').querySelector('main.policy');
            main.querySelector('nav').remove();
            function structure(root) {
                const copy=root.cloneNode(true);
                copy.querySelectorAll('[data-operator]').forEach(n=>n.textContent='');
                copy.querySelectorAll('[data-when-operator]').forEach(n=>n.hidden=false);
                return [...copy.children].map(n=>n.outerHTML).join('');
            }
            return structure(main) === structure(el);
        }""", original)
        page.set_viewport_size({'width':320,'height':800})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert article.locator('.policy-table').evaluate_all("""items => items.length > 0 && items.every(n =>
            n.getBoundingClientRect().right <= innerWidth && getComputedStyle(n).overflowX === 'auto')""")
        captures = os.environ.get('HWT_QA_SCREENSHOTS')
        if captures:
            folder = Path(captures)
            folder.mkdir(parents=True, exist_ok=True)
            article.locator('h1').scroll_into_view_if_needed()
            page.screenshot(path=folder/'guest-privacy.png')
        page.set_viewport_size({'width':1280,'height':900})
        page.evaluate("""() => {
            const user = {uid:'fixture', username:'sample', display_name:'테스트 회원'};
            HWTAuth.user = HWTAuth.profile = user;
            HWTAuth.api = async path => {
                if (path !== '/api/account/consents') throw Error('Unexpected path');
                const granted = {granted:true,current_policy_version:'fixture'};
                return {consents:{document_storage:granted, feedback_stats:granted}};
            };
            HWTAuth.callbacks.forEach(fn=>fn());
            location.hash='account';
        }""")
        page.locator('#account-tab-privacy').click()
        expect(page.locator('#account-privacy a[href="/privacy-policy.html"]')).to_be_visible()
        page.locator('#account-tab-security').click()
        expect(page.get_by_role('button',name='회원 탈퇴')).to_be_visible()
        expect(page.get_by_role('button',name='계정 동의 및 탈퇴 관리')).to_have_count(0)
        expect(page.locator('#account-tab-support')).to_be_visible()
        if captures:
            page.screenshot(path=folder/'member-account.png',full_page=True)
        page.evaluate("location.hash='privacy'")
        expect(article.locator('#article-16')).to_be_visible()
        expect(page.locator('#consent-document_storage')).to_have_count(0)
        enabled = True
        page.goto(BASE+'/?utm_source=naver&private_query=never-store')
        check=page.locator('#traffic-consent input')
        expect(page.locator('footer #traffic-consent')).to_have_count(0)
        expect(check).to_be_hidden()
        page.locator('footer a[href="#privacy"]').click()
        expect(check).to_be_visible()
        assert not events
        expect(check).not_to_be_checked()
        with page.expect_request_finished(lambda r:r.url.endswith('/traffic/events') and r.post_data_json['kind']=='page_view'):
            check.check()
        with page.expect_request_finished(lambda r:r.url.endswith('/traffic/events') and r.post_data_json['kind']=='page_view'):
            page.evaluate("location.hash='home'")
        with page.expect_request_finished(lambda r:r.url.endswith('/traffic/events') and r.post_data_json['page']=='editor'):
            page.locator('.fa-copy .fa-go').click()
        page.evaluate("window.HWTAuth.user={getIdToken:async()=>'fixture'}")
        with page.expect_request_finished(lambda r:r.url.endswith('/traffic/events') and r.post_data_json.get('action')=='example'):
            page.locator('#example').click()
        with page.expect_request_finished(lambda r:r.url.endswith('/traffic/events') and r.post_data_json['kind']=='page_view'):
            page.reload()
        with page.expect_request_finished(lambda r:r.url.endswith('/traffic/events') and r.post_data_json['page']=='privacy'):
            page.evaluate("location.hash='privacy'")
        expect(check).to_be_checked()
        check.uncheck()
        page.locator('.site-header .brand').click()
        expect(page.locator('#fact-home')).to_be_visible()
        assert len(events)==8,events
        assert sum(d['kind']=='session_start' for d,_ in events)==1
        assert [d['page'] for d,_ in events if d['kind']=='page_view']==['privacy','home','editor','editor','privacy']
        assert [(d['action'],auth) for d,auth in events if d['kind']=='click']==[('open_editor',None),('example','Bearer fixture')]
        assert {d['source'] for d,_ in events}=={'naver'}
        assert len({d['session_id'] for d,_ in events})==1
        assert 'never-store' not in json.dumps(events)
        browser.close()
    print('PASS actual checkbox, SPA link, member click, refresh, attribution and withdrawal (fixture API)')


if __name__ == '__main__':
    main()
