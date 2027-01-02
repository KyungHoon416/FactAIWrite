"""Exercise the signup screen and real auth bridge with synthetic Firebase and API responses."""
import os
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

STATIC = Path(__file__).resolve().parents[1] / 'web_starter/static'
SDK = """(() => {
  let observer;
  const service = {
    onAuthStateChanged(fn) {observer=fn; queueMicrotask(()=>sessionStorage.pending ? this.start('google') : fn(null));},
    async signOut() {delete sessionStorage.pending; this.currentUser=null; observer(null);},
    async createUserWithEmailAndPassword() {return this.start('password');},
    async signInWithPopup() {sessionStorage.pending='yes'; return this.start('google');},
    start(uid) {this.currentUser={uid,getIdToken:async()=>uid,updateProfile:async()=>{},reload:async()=>{}}; observer(this.currentUser); return {user:this.currentUser};}
  };
  function auth(){return service;}
  auth.GoogleAuthProvider=class {};
  window.firebase={initializeApp(){},apps:[{}],auth};
})();"""


def check_social_layout(page, login):
    group = page.locator('.social-login')
    buttons = group.locator('button')
    expect(buttons).to_have_count(4)
    if login:
        expect(group.locator('small')).to_have_count(0)
    expect(group.locator('button:disabled')).to_have_count(0 if login else 2)
    group.evaluate("el => Promise.all([...el.querySelectorAll('img')].map(img => img.decode()))")
    # Both tabs use the same animated dialog. Measure after the opening transform.
    expect(page.locator('#login-dialog')).to_be_visible()
    page.locator('#login-dialog').evaluate("el => Promise.all(el.getAnimations().map(a => a.finished))")
    assert len(set(buttons.evaluate_all("bs => bs.map(b => getComputedStyle(b).backgroundColor)"))) == 4
    for width in (320, 1280, 390):
        page.set_viewport_size({'width':width, 'height':844})
        submit = page.locator('#auth-submit').bounding_box()
        for button in buttons.all():
            box = button.bounding_box()
            art = button.locator('img').bounding_box()
            assert all(abs(box[k] - submit[k]) < 1 for k in ('x', 'width', 'height')), (box, submit)
            assert 0 <= box['x'] and box['x'] + box['width'] <= width
            for axis, size in (('x','width'), ('y','height')):
                assert art[size] <= box[size]
                assert abs(art[axis] - box[axis] - (box[size] - art[size]) / 2) < 1, (art, box)
        if folder := os.environ.get('HWT_QA_SCREENSHOTS'):
            name = 'login' if login else 'signup'
            group.screenshot(path=Path(folder)/f'sns-{name}-{width}.png')


def main():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get('HWT_CHROMIUM'))
        for social, opted_in in [(False, False), (False, True), (True, True)]:
            initial = {key:opted_in for key in ('email','sms','kakao','app_push')}
            case = 'social' if social else 'ads' if opted_in else 'none'
            page = browser.new_page(viewport={'width':390,'height':844})
            writes = []
            email_choices = []
            preferences = dict(version='1.0',email=False,sms=False,kakao=False,app_push=False)
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.add_init_script(SDK)

            def route(r):
                path = urlsplit(r.request.url).path
                if path == '/api/health':
                    return r.fulfill(json={'status':'ok','accounts':'firebase',
                                           'social_login':['kakao','naver'] if social else []})
                if path == '/__/firebase/init.json':
                    return r.fulfill(json={'apiKey':'test'})
                if path == '/api/session':
                    data = r.request.post_data_json
                    if not writes and 'signup_acknowledgement' not in data:
                        return r.fulfill(status=428,headers={'X-Social-Email':'google.com'} if social else {},json={'detail':'가입 안내 확인이 필요합니다.'})
                    if 'signup_acknowledgement' in data:
                        assert data.get('social_email_agreed') is (True if social else None)
                        writes.append(data['signup_acknowledgement'])
                        receipt = writes[-1]
                        preferences.update(marketing=receipt['marketing'],advertising=receipt['advertising'])
                        if receipt['advertising'] and receipt['marketing']:
                            preferences.update(initial)
                    if 'social_email_agreed' in data:
                        email_choices.append(data['social_email_agreed'])
                    extra = {'sign_in_provider':'google.com', 'social_email':{
                        'available':True,'ask':not email_choices,'agreed':bool(email_choices and email_choices[-1])}} if social else {}
                    return r.fulfill(json={**extra,'uid':'google' if social else 'password','display_name':'합성 회원',
                                           'plan_code':'free','marketing_choices':preferences})
                if path == '/api/account/marketing' and r.request.method == 'PUT':
                    preferences.clear()
                    preferences.update(r.request.post_data_json)
                    return r.fulfill(json=preferences)
                if path == '/api/account/consents':
                    return r.fulfill(json={'consents':{key:{'granted':False} for key in ('document_storage','feedback_stats')}})
                f = STATIC/(path.lstrip('/') or 'index.html')
                return r.fulfill(path=f) if f.is_file() else r.fulfill(status=404)

            page.context.route('**/*', route)
            page.goto('https://signup.test/#'+('login' if social else 'signup'))
            check_social_layout(page, social)
            if social:
                expect(page.locator('.signup-privacy-note')).to_have_count(0)
                expect(page.get_by_text('QR코드 로그인',exact=False)).to_have_count(0)
                for action in ('close','cancel','reload','back'):
                    page.get_by_role('button',name='구글 로그인').click()
                    cancel = page.get_by_role('button',name='로그인으로 돌아가기')
                    expect(cancel).to_be_visible()
                    if action == 'close':
                        page.locator('#login-close').click()
                    elif action == 'cancel':
                        cancel.click()
                    elif action == 'back':
                        page.evaluate("location.hash='editor'")
                    else:
                        page.reload()
                    expect(page.locator('#auth-submit')).to_be_visible()
                    assert not page.evaluate('!!window.HWTAuth.user')
                    assert not writes
                page.get_by_role('button',name='구글 로그인').click()
                submit=page.get_by_role('button',name='필수 안내 확인 후 계속')
            else:
                page.locator('#auth-name').fill('합성 회원')
                page.locator('#auth-id').fill('sampleuser')
                password = page.locator('#auth-password')
                confirm = page.locator('#auth-confirm-password')
                feedback = page.locator('.portal-field:has(#auth-confirm-password) .portal-form-error')
                password.fill('synthetic-password')
                expect(feedback).to_be_empty()
                confirm.fill('synthetic-password')
                submit = page.get_by_role('button',name='동의하고 가입하기')
                note = page.locator('.signup-privacy-note:has(+ #auth-submit)')
                expect(note).to_have_text('개인정보 수집 및 이용 안내를 확인해주세요.')
                if folder := os.environ.get('HWT_QA_SCREENSHOTS'):
                    group = page.locator('.signup-consents')
                    group.evaluate("el => el.scrollIntoView({behavior:'instant'})")
                    top = group.bounding_box()['y']
                    bottom = submit.bounding_box()
                    page.screenshot(path=Path(folder)/'signup-notice.png', clip={
                        'x':0, 'y':top-10, 'width':390, 'height':bottom['y']+bottom['height']-top+24})
                link = note.get_by_role('link',name='개인정보 수집 및 이용 안내',exact=True)
                expect(link).to_have_attribute('href','/notices/signup.html')
                with page.context.expect_page() as opened:
                    link.click()
                notice = opened.value
                expect(notice).to_have_url('https://signup.test/notices/signup.html')
                expect(notice.locator('h1')).to_have_text('FactAI 회원가입 개인정보 수집·이용 안내')
                notice.close()
                expect(page.locator('#auth-id')).to_have_value('sampleuser')
                assert not writes
                for label, field, other in [('비밀번호',password,confirm), ('비밀번호 확인',confirm,password)]:
                    expect(field).to_have_attribute('type','password')
                    page.get_by_role('button',name=label+' 표시',exact=True).click()
                    expect(field).to_have_attribute('type','text')
                    expect(other).to_have_attribute('type','password')
                    expect(field).to_have_value('synthetic-password')
                    page.get_by_role('button',name=label+' 숨기기',exact=True).press('Space')
                    expect(field).to_have_attribute('type','password')
                    expect(field).to_have_value('synthetic-password')
                expect(page.locator('#auth-error')).to_be_empty()
                confirm.fill('synthetic-mismatch')
                expect(feedback).to_be_visible()
                expect(feedback).to_have_text('입력한 두 비밀번호가 다릅니다.')
                expect(confirm).to_have_attribute('aria-invalid', 'true')
                expect(confirm).to_have_attribute('aria-describedby', 'auth-confirm-password-error')
                password.fill('synthetic-mismatch')
                expect(feedback).to_be_hidden()
                expect(confirm).not_to_have_attribute('aria-invalid', 'true')
                password.fill('synthetic-password')
                expect(feedback).to_be_visible()
                submit.click()
                expect(page.locator('#auth-error')).to_be_empty()
                expect(confirm).to_be_focused()
                assert not writes
                confirm.fill('')
                expect(feedback).to_be_hidden()
                submit.click()
                expect(feedback).to_have_text('비밀번호를 한 번 더 입력해 주세요.')
                expect(confirm).to_be_focused()
                confirm.fill('synthetic-password')
                expect(feedback).to_be_hidden()
                expect(confirm).not_to_have_attribute('aria-invalid', 'true')
            group=page.locator('.signup-consents')
            checks=group.get_by_role('checkbox')
            expect(checks).to_have_count(5)
            for checkbox in checks.all():
                expect(checkbox).not_to_be_checked()
            age = group.get_by_role('checkbox',name='[필수] 만 15세 이상입니다.')
            terms = group.get_by_role('checkbox',name='[필수] 서비스 이용약관 동의')
            privacy = group.get_by_role('checkbox',name='[선택] 개인정보 수집 및 이용 동의')
            marketing = group.get_by_role('checkbox',name='[선택] 마케팅 목적 개인정보 이용 동의')
            advertising = group.get_by_role('checkbox',name='[선택] 광고성 정보 수신 동의',exact=True)
            expect(group.locator('#signup-channels, #advertising-channels')).to_have_count(0)
            expect(advertising).to_be_enabled()
            assert group.locator('a').evaluate_all('(links) => links.map(a => a.pathname)') == [
                '/terms.html', '/notices/signup.html', '/notices/marketing.html', '/notices/advertising.html']
            checked = group.locator('input:checked')
            advertising.check()
            expect(checked).to_have_count(2)
            expect(marketing).to_be_checked()
            expect(checks).to_have_count(5)
            for other in (age, terms, privacy):
                expect(other).not_to_be_checked()
            advertising.uncheck()
            expect(checked).to_have_count(0)
            marketing.check()
            expect(advertising).not_to_be_checked()
            advertising.check()
            advertising.uncheck()
            expect(marketing).to_be_checked()
            advertising.check()
            marketing.uncheck()
            expect(checked).to_have_count(0)
            terms.check()
            submit.click()
            expect(page.get_by_text('만 15세 이상인지 확인해 주세요.', exact=True)).to_be_visible()
            expect(age).to_be_focused()
            assert not writes
            age.check()
            terms.uncheck()
            submit.click()
            expect(page.get_by_text('서비스 이용약관에 동의해 주세요.', exact=True)).to_be_visible()
            expect(terms).to_be_focused()
            assert not writes
            terms.check()
            if social:
                expect(group).not_to_contain_text('회원 식별과 고객 문의 처리를 위해')
                privacy.check()
            if opted_in:
                advertising.check()
            if folder := os.environ.get('HWT_QA_SCREENSHOTS'):
                group.screenshot(path=Path(folder)/f'signup-channels-{case}.png')
            submit.click()
            expect(page.locator('#login-dialog')).to_be_hidden()
            expect(page.locator('#source')).to_be_editable()
            expect(page.locator('#example')).to_be_hidden()
            expect(page.get_by_role('link', name='마이페이지', exact=True)).to_have_attribute('href', '#account')
            page.locator('#desk-menu').click()
            expect(page.locator('#desk-nav')).to_be_visible()
            expect(page.locator('#desk-nav > *')).to_have_text(['요금제', '문의'])
            assert urlsplit(page.url).fragment == 'editor'
            assert writes == [{'version':'2.2','age_15_or_older':True,'terms_agreed':True,
                               'privacy_agreed':social,'marketing':opted_in,'advertising':opted_in}]
            page.locator('#account-link').click()
            page.locator('#account-tab-marketing').click()
            settings = page.locator('#account-marketing')
            channels = settings.locator('#advertising-channels input')
            expect(channels).to_have_count(4)
            for channel in channels.all():
                expect(channel).to_be_checked(checked=initial[channel.get_attribute('name')])
                expect(channel).to_be_enabled()
            field = settings.locator('input[name=marketing]')
            expect(field).to_be_checked(checked=opted_in)
            if folder := os.environ.get('HWT_QA_SCREENSHOTS'):
                settings.screenshot(path=Path(folder)/f'initial-settings-{case}.png')
            if not opted_in:
                field.check()
            for key in ('sms','kakao','app_push'):
                settings.locator(f'[name={key}]').uncheck()
            settings.locator('[name=email]').check()
            with page.expect_response(lambda r: r.url.endswith('/api/account/marketing') and r.request.post_data_json.get('app_push')):
                settings.locator('[name=app_push]').check()
            expect(page.get_by_text('수신 설정을 저장했습니다.',exact=True)).to_be_visible()
            assert preferences == dict(version='1.0',marketing=True,advertising=True,
                                       email=True,sms=False,kakao=False,app_push=True)
            expect(settings.locator('#advertising-channels input:checked')).to_have_count(2)
            if social and (folder := os.environ.get('HWT_QA_SCREENSHOTS')):
                for width in (390, 1280):
                    page.set_viewport_size({'width':width,'height':844})
                    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
                    settings.screenshot(path=Path(folder)/f'channel-settings-{width}.png')
            if social:
                assert email_choices == [True]
                email_choices.clear()  # Returning user without an email decision.
                page.goto('https://signup.test/#editor')
                page.reload()
                modal = page.locator('#portal-dialog')
                expect(modal).to_contain_text('구글 이메일 수집·이용')
                modal.get_by_text('동의하고 저장').click()
                expect(modal).to_have_count(0)
                assert email_choices == [True]
                page.locator('#account-link').click()
                page.locator('#account-tab-marketing').click()
                for key in initial:
                    expect(settings.locator(f'[name={key}]')).to_be_checked(checked=key in ('email','app_push'))
                assert len(writes) == 1
                if not page.locator('#account-tab-privacy').is_visible():
                    page.get_by_role('button',name='이전 화면',exact=True).click()
                page.locator('#account-tab-privacy').click()
                page.get_by_text('구글 이메일',exact=True).click()
                modal.get_by_text('동의 철회',exact=True).click()
                expect(modal).to_have_count(0)
                assert email_choices == [True,False]
                page.reload()
                expect(page.locator('#account-dialog')).to_be_visible()
                expect(modal).to_have_count(0)
                print('PASS returning SNS email choice and withdrawal')
            assert not errors, errors
            print('PASS', 'SNS' if social else 'password', 'signup channels', case)
            page.close()
        browser.close()


if __name__ == '__main__':
    main()
