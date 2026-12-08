"""Offline Chromium smoke with synthetic Firebase sessions and same-origin API fixtures."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
BASE = 'https://admin.test'
STATIC = ROOT / 'admin_starter/static'


def main():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get('HWT_CHROMIUM') or None)
        page = browser.new_page()
        def route(r):
            path = r.request.url.removeprefix(BASE)
            if path == '/__/firebase/init.json':
                return r.fulfill(json={'apiKey': 'mock'})
            if path.startswith('/__/firebase/'):
                return r.fulfill(content_type='text/javascript', body='')
            if path.startswith('/api/admin/'):
                assert r.request.headers.get('authorization') == 'Bearer fixture'
                if path.startswith('/api/admin/accounts'):
                    return r.fulfill(json={'accounts':[{'uid':'member','username':'fixture','status':'active'}]})
                if path.startswith('/api/admin/revenue') and 'days=30' in path:
                    return r.fulfill(json={'currency':'KRW','approved':4000,'refunded':1000,'net':3000})
                if path.startswith('/api/admin/traffic'):
                    return r.fulfill(json={'sessions':4,'guest_clicks':3,'member_clicks':2,'events':[{'action':'review','guest':3,'member':2}],'sources':[{'source':'direct','sessions':4}]})
                return r.fulfill(status=404,json={})
            if path in ('/','/style.css','/operations.js','/admin.js'):
                return r.fulfill(path=STATIC/(path[1:] or 'index.html'))
            return r.abort()
        page.route('**/*',route)
        page.add_init_script("""const auth={currentUser:null,setPersistence:async mode=>{if(mode!=='none')throw Error('persistent session')},onAuthStateChanged:f=>{window.changed=f;f(null)},signOut:async()=>{auth.currentUser=null;window.changed?.(null)}};
            window.login=role=>{auth.currentUser={uid:'test',email:'test@example.invalid',getIdTokenResult:async()=>({claims:{role}}),getIdToken:async()=>'fixture'};changed(auth.currentUser)};
            window.firebase={initializeApp(){},auth:Object.assign(()=>auth,{Auth:{Persistence:{NONE:'none'}}})}""")
        page.goto(BASE)
        expect(page.locator('#login-view')).to_be_visible()
        page.evaluate("login('member')");expect(page.locator('#operations')).to_be_hidden()
        page.evaluate("login('admin')");box=page.locator('#ops-content')
        expect(box).to_contain_text('조회된 회원')
        def tab(key): page.locator('[data-page="'+key+'"]').click()
        tab('accounts');expect(page.locator('#accounts-body')).to_contain_text('fixture')
        tab('settings');box.get_by_label('제목').fill('초안');box.get_by_label('내용').fill('문구')
        box.get_by_text('세션 초안 저장').click();box.locator('summary').click();box.get_by_text('수정',exact=True).click()
        box.get_by_label('제목').fill('수정안');box.get_by_text('세션 초안 저장').click()
        box.locator('summary').click();page.once('dialog',lambda d:d.accept());box.get_by_text('삭제',exact=True).click()
        expect(box).to_contain_text('등록된 문서가 없습니다')
        tab('traffic');expect(box).to_contain_text('direct · 4세션')
        tab('revenue');expect(box).to_contain_text('집계 API 연결 전');box.locator('select').select_option('30');expect(box).to_contain_text('3,000원')
        page.locator('#admin-logout').click();expect(page.locator('#operations')).to_be_hidden();expect(page.locator('#login-view')).to_be_visible()
        browser.close()
        print('PASS admin/guest gates, dashboard, members, policy draft CRUD, traffic, revenue, sign-out')


if __name__ == '__main__':
    main()
