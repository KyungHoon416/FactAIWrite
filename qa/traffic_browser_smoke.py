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
                    user:null,profile:null,onChange(){}};""")
            if path == '/api/traffic/events':
                assert 'referer' not in req.request.headers
                events.append((req.request.post_data_json,req.request.headers.get('authorization')))
                return req.fulfill(status=204)
            if path.startswith('/api/'): return req.fulfill(status=404,json={})
            file = ROOT / (path.lstrip('/') or 'index.html')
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
        enabled = True
        page.goto(BASE+'/?utm_source=naver&private_query=never-store')
        check=page.locator('#traffic-consent input')
        expect(check).to_be_visible()
        assert not events
        expect(check).not_to_be_checked()
        with page.expect_request_finished(lambda r:r.url.endswith('/traffic/events') and r.post_data_json['kind']=='page_view'):
            check.check()
        with page.expect_request_finished(lambda r:r.url.endswith('/traffic/events') and r.post_data_json['kind']=='page_view'):
            page.locator('#workspace-nav a[href="#editor"]').click()
        page.evaluate("window.HWTAuth.user={getIdToken:async()=>'fixture'}")
        with page.expect_request_finished(lambda r:r.url.endswith('/traffic/events') and r.post_data_json.get('action')=='example'):
            page.locator('#example').click()
        with page.expect_request_finished(lambda r:r.url.endswith('/traffic/events') and r.post_data_json['kind']=='page_view'):
            page.reload()
        expect(check).to_be_checked()
        check.uncheck()
        page.locator('.about-header').click()
        expect(page).to_have_title('서비스 소개 · FactAIwrite')
        assert len(events)==6,events
        assert sum(d['kind']=='session_start' for d,_ in events)==1
        assert [d['page'] for d,_ in events if d['kind']=='page_view']==['home','editor','editor']
        assert [(d['action'],auth) for d,auth in events if d['kind']=='click']==[('open_editor',None),('example','Bearer fixture')]
        assert {d['source'] for d,_ in events}=={'naver'}
        assert len({d['session_id'] for d,_ in events})==1
        assert 'never-store' not in json.dumps(events)
        browser.close()
    print('PASS actual checkbox, SPA link, member click, refresh, attribution and withdrawal (fixture API)')


if __name__ == '__main__':
    main()
