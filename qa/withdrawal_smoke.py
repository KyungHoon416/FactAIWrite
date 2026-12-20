"""Exercise withdrawal UI against fake identities and intercepted requests only."""
import os
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1] / 'web_starter/static'
SDK = """(() => {
 const user={uid:'fixture',email:'fixture@example.test',getIdToken:async()=> 'fixture',
   async reauthenticateWithCredential(){window.verified=true},
   async reauthenticateWithPopup(){return {credential:{accessToken:'fake-access'},user:window.mismatch ? {uid:'wrong'} : user}}};
 const service={app:{options:{apiKey:'test'}},currentUser:user,onAuthStateChanged(fn){fn(user)},async signOut(){}};
 function auth(){return service}
 auth.EmailAuthProvider={credential(){return {}}};
 auth.GoogleAuthProvider=auth.OAuthProvider=class{setCustomParameters(){}};
 window.firebase={apps:[{}],initializeApp(){},auth};
})();"""

def main():
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ['HWT_CHROMIUM'])
        for provider in ('kakao','naver','google.com','apple.com','password'):
            context=browser.new_context(viewport={'width':390,'height':844})
            context.add_init_script(SDK)
            deleted=[]
            nonce='b'*32
            mismatch=True
            def route(r):
                u=urlsplit(r.request.url)
                assert u.hostname=='fixture.test'
                path=u.path
                if path=='/api/health': return r.fulfill(json={'status':'ok','accounts':'firebase','social_login':['kakao','naver']})
                if path=='/__/firebase/init.json': return r.fulfill(json={'apiKey':'test'})
                if path=='/api/session': return r.fulfill(json={'uid':'fixture','sign_in_provider':provider,'plan_code':'free','display_name':'테스트'})
                if path=='/api/account/withdrawal': return r.fulfill(json={'nonce':nonce,'provider':provider})
                if path==f'/api/auth/{provider}/start':
                    assert u.query=='withdraw='+nonce
                    result='mismatch' if mismatch else 'ok'
                    # Keep the popup entirely inside Playwright's intercepted origin.
                    return r.fulfill(content_type='text/html',body=(
                        f'<script>history.replaceState(null,"","/pages/login/#login?withdraw={nonce}&result={result}")</script>'
                        '<script defer src="/auth.js"></script>'))
                if path=='/api/account' and r.request.method=='DELETE':
                    deleted.append(r.request.post_data_json)
                    return r.fulfill(json={'deleted':True,'unlinked':provider!='apple.com'})
                if path.startswith('/api/'): return r.fulfill(json={})
                f=ROOT/(path.lstrip('/') or 'index.html')
                return r.fulfill(path=f) if f.is_file() else r.fulfill(status=404)
            context.route('**/*',route)
            p=context.new_page()
            p.set_default_timeout(5000)
            p.goto('https://fixture.test/#editor')
            p.locator('#account-link').click()
            p.locator('#account-tab-security').click()
            p.get_by_role('button',name='회원 탈퇴',exact=True).click()
            phrase=p.locator('#leave-confirm')
            if provider=='password':
                p.locator('#leave-password').fill('fixture')
            else:
                expect(p.locator('#leave-password')).to_have_count(0)
                expect(phrase).to_be_hidden()
                p.evaluate('window.mismatch=true')
                p.locator('#leave-verify').click()
                expect(p.locator('#portal-dialog [role=alert]')).to_contain_text('같은 계정')
                expect(phrase).to_be_hidden()
                assert not deleted
                mismatch=False
                p.evaluate('window.mismatch=false')
                p.locator('#leave-verify').click()
            expect(phrase).to_be_visible()
            assert not deleted
            phrase.fill('탈퇴')
            submit=p.get_by_role('button',name='영구 삭제 및 탈퇴')
            submit.click()
            assert not deleted
            phrase.fill('회원 탈퇴')
            with p.expect_request(lambda r:r.method=='DELETE'): submit.click()
            expect(p.locator('#portal-dialog')).to_have_count(0)
            expected={'confirm':'회원 탈퇴'}
            if provider in ('kakao','naver'): expected['withdrawal']=nonce
            if provider in ('google.com','apple.com'): expected['provider_token']='fake-access'
            if provider=='apple.com': expected['firebase_key']='test'
            assert deleted==[expected]
            if provider=='apple.com': expect(p.locator('#portal-live')).to_contain_text('연결 해제를 확인하지 못했습니다')
            print('PASS',provider)
            context.close()
        browser.close()

if __name__=='__main__': main()
