"""Exercise the signup screen and real auth bridge with synthetic Firebase and API responses."""
import os
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

STATIC = Path(__file__).resolve().parents[1] / 'web_starter/static'
SDK = """(() => {
  let observer;
  const service = {
    onAuthStateChanged(fn) {observer=fn; queueMicrotask(()=>fn(null));},
    async createUserWithEmailAndPassword() {return this.start('password');},
    async signInWithPopup() {return this.start('google');},
    start(uid) {this.currentUser={uid,getIdToken:async()=>uid,updateProfile:async()=>{}}; observer(this.currentUser); return {user:this.currentUser};}
  };
  function auth(){return service;}
  auth.GoogleAuthProvider=class {};
  window.firebase={initializeApp(){},apps:[{}],auth};
})();"""


def main():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get('HWT_CHROMIUM'))
        for social in (False, True):
            page = browser.new_page(viewport={'width':390,'height':844})
            writes = []
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.add_init_script(SDK)

            def route(r):
                path = urlsplit(r.request.url).path
                if path == '/api/health':
                    return r.fulfill(json={'status':'ok','accounts':'firebase'})
                if path == '/__/firebase/init.json':
                    return r.fulfill(json={'apiKey':'test'})
                if path == '/api/session':
                    data = r.request.post_data_json
                    if not writes and 'signup_acknowledgement' not in data:
                        return r.fulfill(status=428,json={'detail':'가입 안내 확인이 필요합니다.'})
                    if 'signup_acknowledgement' in data:
                        writes.append(data['signup_acknowledgement'])
                    return r.fulfill(json={'uid':'google' if social else 'password','display_name':'합성 회원','plan_code':'free'})
                if path == '/api/account/consents':
                    return r.fulfill(json={'consents':{key:{'granted':False} for key in ('document_storage','feedback_stats')}})
                f = STATIC/(path.lstrip('/') or 'index.html')
                return r.fulfill(path=f) if f.is_file() else r.fulfill(status=404)

            page.route('**/*', route)
            page.goto('https://signup.test/#'+('login' if social else 'signup'))
            if social:
                page.get_by_role('button',name='구글 로그인').click()
                submit=page.get_by_role('button',name='필수 안내 확인 후 계속')
            else:
                page.locator('#auth-name').fill('합성 회원')
                page.locator('#auth-id').fill('sampleuser')
                for field in ('#auth-password','#auth-confirm-password'):
                    page.locator(field).fill('synthetic-password')
                submit=page.locator('#auth-submit')
            group=page.locator('.signup-consents')
            checks=group.get_by_role('checkbox')
            expect(checks).to_have_count(5)
            for checkbox in checks.all():
                expect(checkbox).not_to_be_checked()
            submit.click()
            expect(page.get_by_text('필수 가입 안내를 확인해 주세요.', exact=True)).to_be_visible()
            assert not writes
            checks.nth(0).check()
            if social:
                checks.nth(1).check()
                checks.nth(2).check()
            submit.click()
            expect(page.locator('#login-dialog')).to_be_hidden()
            expect(page.locator('#source')).to_be_editable()
            expect(page.locator('#example')).to_be_hidden()
            expect(page.get_by_role('link', name='마이페이지', exact=True)).to_have_attribute('href', '#account')
            expect(page.locator('#logout-button')).to_be_hidden()
            page.locator('#desk-menu').click()
            expect(page.locator('#desk-nav #logout-button')).to_be_visible()
            assert urlsplit(page.url).fragment == 'editor'
            assert writes == [{'notice_read':True,'version':'1.0','choices':{
                'version':'1.0','marketing':social,'email':social,'sms':False,'kakao':False}}]
            assert not errors, errors
            print('PASS', 'SNS optional email' if social else 'password required only')
            page.close()
        browser.close()


if __name__ == '__main__':
    main()
