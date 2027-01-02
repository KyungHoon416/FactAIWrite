"""Verify the local viewer or --hosting build with isolated auth/API fixtures."""
from pathlib import Path
from datetime import datetime,timezone
import os,json,sys
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect

root=Path(__file__).resolve().parents[1]/"admin_starter"
production='--hosting' in sys.argv or not (root/'live/index.html').is_file()
base="https://factaiwrite-admin.web.app" if production else "http://127.0.0.1:8010"
public="https://factaiwrite.web.app"
csp=next(x['value'] for x in json.loads((root.parent/'firebase.admin.json').read_text())['hosting']['headers'][0]['headers'] if x['key']=='Content-Security-Policy')
stamp=datetime.now(timezone.utc).isoformat()
auth="""
const testAuth={setPersistence:async()=>{}, signOut:async()=>{}, currentUser:{
 getIdToken:async()=>'fixture', getIdTokenResult:async()=>({claims:{role:'admin'}})
},signInWithEmailAndPassword:async()=>({user:testAuth.currentUser})};
window.firebase={initializeApp(){},auth:Object.assign(()=>testAuth,{Auth:{Persistence:{NONE:'none'}}})};
"""

posts=[]
pub={'version':2,'changes':[]}
privacy_pub={'version':0,'changes':[]}

if production:
    from unittest.mock import patch
    sys.path.insert(0, str(root.parent))
    from qa.test_admin_plans import catalogue_client
    plan_client, plan_docs, _ = catalogue_client()

def route(r):
    path=urlsplit(r.request.url).path
    if production and r.request.url.startswith(public+'/'):
        if path=='/api/published-policies/privacy-policy':return r.fulfill(json=privacy_pub)
        if path=='/api/operator-info':return r.fulfill(json={'operator':'테스트','email':'test@example.test','department':'사업팀'})
        assert 'authorization' not in r.request.headers
        return r.fulfill(path=root.parent/'web_starter/static'/(path[1:] or 'index.html'),headers={'Access-Control-Allow-Origin':base})
    assert r.request.url.startswith(base+'/')
    if path=='/api/published-policies/privacy-policy':return r.fulfill(json=privacy_pub)
    if path.startswith('/api/published-policies/') and not path.endswith('/terms'):
        return r.fulfill(json={'version':0,'changes':[]})
    if path.startswith('/public/') and path.endswith('.html'):
        return r.fulfill(path=root.parent/'web_starter/static'/path[8:])
    if path=='/api/published-policies/terms':
        return r.fulfill(json=pub)
    if path=='/public/terms.html':
        return r.fulfill(path=root.parent/'web_starter/static/terms.html')
    if path.startswith('/api/admin/policies') or path.startswith('/api/admin/published-policies/'):
        assert r.request.headers.get('authorization')=='Bearer fixture'
        if r.request.method=='GET':
            return r.fulfill(json={'policies':posts})
        assert r.request.headers['x-factai-content']=='editor-v1'
        data=r.request.post_data_json
        if path=='/api/admin/published-policies/privacy-policy':
            assert data['version']==privacy_pub['version'] and len(data['changes'])==1
            assert data['changes'][0]['source']=='privacy.kisa.or.kr'
            privacy_pub.update(version=privacy_pub['version']+1,changes=data['changes'])
            return r.fulfill(json=privacy_pub)
        if path=='/api/admin/published-policies/terms':
            assert data['version']==pub['version'] and len(data['changes'])==1 and data['changes'][0]['index']==0
            pub.update(version=pub['version']+1,changes=data['changes'])
            return r.fulfill(json=pub)
        assert (path,r.request.method) in [('/api/admin/policies','POST'),('/api/admin/policies/abc','PUT')]
        posts[:]=[dict(**data,id='abc',version=len(posts)+1,updated_at=stamp)]
        return r.fulfill(json=posts[0],status=200 if r.request.method=='PUT' else 201)
    if production and path.startswith(('/api/admin/plans','/api/admin/faqs')):
        assert r.request.headers.get('authorization')=='Bearer fixture'
        with patch('google.cloud.firestore.transactional', lambda f:f):
            result=plan_client.request(r.request.method,path,headers={'Authorization':'Bearer admin'},
                                       json=r.request.post_data_json if r.request.method!='GET' else None)
        return r.fulfill(json=result.json(),status=result.status_code)
    assert r.request.method=='GET'
    if production and path=='/':return r.fulfill(path=root/'static/index.html',headers={'Content-Security-Policy':csp})
    if path=='/':return r.fulfill(path=root/'live/index.html')
    if path.endswith('init.json'):return r.fulfill(json={'projectId':'factaiwrite'})
    if path.startswith('/__/'):return r.fulfill(body=auth if 'auth-compat' in path else '',content_type='text/javascript')
    if path=='/api/plans':return r.fulfill(json={'plans':[dict(name='Plus',code='plus',prices={'monthly':9900})]})
    if path=='/public/':return r.fulfill(body='<section id="fa-faq"><details><summary>FAQ</summary><p>ok</p></details></section>')
    if path.startswith('/api/admin/'):
        assert r.request.headers.get('authorization')=='Bearer fixture'
        if path.endswith('/accounts'):
            return r.fulfill(json={'accounts':[dict(uid='member1',status='active',username='author1',
                created_at=stamp,display_name='샘플 <b>1</b>',total_review_count=5,
                payment_status='paid',plan_code='plus',member_profile={'registered_email':'a@example.test'})]})
        if path.endswith('/tickets'):
            return r.fulfill(json={'tickets':[dict(subject='질문',created_at=stamp,status='open',message='응답')]})
        if path.endswith('/payments'):
            return r.fulfill(json={'payments':[dict(amount=9900,paid_at=stamp,name='Plus',status='paid')]})
    if path.endswith(('.js','.css')):
        if production:return r.fulfill(path=root/'static'/path[1:])
        return r.fulfill(path=root/('live' if path in ('/live.js','/content.js') else 'demo')/path[1:])
    r.abort()

with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ.get('HWT_CHROMIUM') or None)
    page=browser.new_page(viewport={'width':1440,'height':900})
    errors=[]
    page.on('pageerror',lambda error:errors.append(str(error)))
    page.on('console',lambda m: errors.append(m.text) if m.type=='error' else None)
    page.set_default_timeout(4000)
    page.route('**/*',route)
    page.goto(base)
    page.locator('#login-id').fill('test')
    page.locator('#login-password').fill('fixture')
    page.locator('#enter').click()
    expect(page.locator('.kpi b').first).to_have_text('1')
    expect(page.locator('.kpi b').nth(1)).to_have_text('5')
    expect(page.locator('.cvPlot circle')).to_have_count(7)
    expect(page.locator('#head')).to_contain_text('운영 환경')
    expect(page.locator('tbody')).to_contain_text('샘플 <b>1</b>')
    page.locator('tbody tr').first.click()
    expect(page.locator('dialog')).to_contain_text('a@example.test')
    page.keyboard.press('Escape')
    for name in page.locator('#side nav button').all_text_contents():
        page.get_by_role('button',name=name,exact=True).first.click()
        expect(page.locator('h1')).to_have_text(name)
        if name=='결제 관리':expect(page.locator('tbody')).to_contain_text('9,900원')
        if name=='고객센터':expect(page.locator('tbody')).to_contain_text('질문')
    if production:
        page.get_by_role('button',name='요금제 설정',exact=True).click()
        cards=page.locator('.plan-catalogue article')
        plus=cards.filter(has_text='Plus')
        preview=page.locator('.plan-preview')
        form=page.locator('dialog form')
        expect(cards).to_have_count(4)
        plus.get_by_text('수정',exact=True).click()
        expect(form.locator('[name=monthly]')).to_have_value('9900')
        form.locator('[name=monthly]').fill('12500')
        form.locator('[name=monthlyReviews]').fill('480')
        form.locator('[name=monthlyChars]').fill('1')
        form.get_by_text('저장',exact=True).click()
        expect(form.locator('[role=alert]')).to_contain_text('월 글자 수')
        form.locator('[name=monthlyChars]').fill('1500000')
        form.get_by_text('저장',exact=True).click()
        form.get_by_text('다시 수정',exact=True).click()
        expect(form.locator('[name=monthly]')).to_have_value('12500')
        form.get_by_text('저장',exact=True).click()
        form.get_by_text('저장 확정',exact=True).click()
        expect(plus).to_contain_text('12,500원')
        expect(preview).to_contain_text('480회')
        for action in ('비공개 전환','게시하기'):
            plus.get_by_text(action,exact=True).click()
            form.get_by_text(action,exact=True).click()
            if action=='비공개 전환':
                expect(preview).not_to_contain_text('Plus')
            else:
                expect(preview).to_contain_text('Plus')
        page.set_viewport_size({'width':390,'height':820})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        cards.filter(has_text='20회 횟수권').get_by_text('수정',exact=True).click()
        expect(form.locator('[name=once]')).to_have_value('5000')
        expect(form.locator('[name=monthly]')).to_have_count(0)
        assert form.evaluate('el=>el.scrollWidth<=el.clientWidth')
        form.get_by_text('취소',exact=True).click()
        page.set_viewport_size({'width':1440,'height':900})
        page.get_by_text('+ 요금제 등록',exact=True).click()
        form.locator('[name=name]').fill('샘플 요금제')
        form.get_by_text('등록',exact=True).click()
        form.get_by_text('저장 확정',exact=True).click()
        expect(cards).to_have_count(5)
        expect(preview).not_to_contain_text('샘플 요금제')
        page.get_by_text('이용 조건 테스트',exact=True).click()
        form.locator('[name=used]').fill('9999')
        expect(form.locator('[role=status]')).to_contain_text('모두 사용')
        page.keyboard.press('Escape')
        page.reload()
        page.locator('#login-id').fill('test')
        page.locator('#login-password').fill('fixture')
        page.locator('#enter').click()
        page.get_by_role('button',name='요금제 설정',exact=True).click()
        expect(plus).to_contain_text('12,500원')
        expect(cards).to_have_count(5)
        page.get_by_role('button',name='FAQ 관리',exact=True).click()
        entries=page.locator('.faqItem')
        expect(entries).to_have_count(9)
        first=entries.filter(has_text='파일을 열면 바로')
        first.get_by_text('수정',exact=True).click()
        form.locator('[name=answer]').fill('테스트용 수정 답변')
        form.get_by_text('저장',exact=True).click()
        expect(first).to_contain_text('테스트용 수정 답변')
        for action in ('비공개 전환','게시하기'):
            first.get_by_text(action,exact=True).click()
            form.get_by_text(action,exact=True).click()
            expect(form).not_to_be_visible()
            items=plan_client.get('/api/faqs?section=help').json()['items']
            assert any(x['body']=='테스트용 수정 답변' for x in items)==(action=='게시하기')
        page.get_by_text('+ FAQ 등록',exact=True).click()
        form.locator('[name=question]').fill('미게시 질문')
        form.locator('[name=answer]').fill('미게시 답변')
        form.get_by_text('저장',exact=True).click()
        expect(entries).to_have_count(10)
        page.get_by_text('새로고침',exact=True).click()
        expect(first).to_contain_text('테스트용 수정 답변')
    page.get_by_role('button',name='대시보드',exact=True).click()
    page.get_by_role('button',name='주별',exact=True).click()
    expect(page.get_by_role('button',name='주별',exact=True)).to_have_class('on')
    page.locator('.cvPlot g[role=button]').first.click()
    expect(page.locator('dialog')).to_be_visible()
    page.keyboard.press('Escape')
    page.locator('#head input').fill('샘플')
    page.locator('#head input').press('Enter')
    expect(page.locator('h1')).to_have_text('회원 관리')
    page.locator('form.dates button.primary').click()
    expect(page.locator('main tbody')).to_contain_text('샘플')
    page.get_by_role('button',name='콘텐츠 · 약관').click()
    page.get_by_role('button',name='새 글 등록').click()
    form=page.locator('dialog form')
    form.locator('[name=title]').fill('문서 테스트')
    form.locator('[name=body]').fill('내용 검증')
    page.once('dialog', lambda d:d.dismiss())
    page.get_by_role('button',name='닫기',exact=True).click()
    expect(form).to_be_visible()
    form.get_by_role('button',name='저장').click()
    page.get_by_role('row').filter(has_text='문서 테스트').get_by_role('button',name='수정').click()
    form.locator('[name=title]').fill('수정 테스트')
    form.get_by_role('button',name='저장').click()
    expect(page.locator('main tbody')).to_contain_text('수정 테스트')
    assert posts[0]['version']==2
    terms=page.get_by_role('row').filter(has_text='서비스 이용약관').get_by_role('button',name='수정')
    for text in ['개인정보 처리방침','청약철회·해지·환불 정책','회원가입 개인정보 수집·이용 안내','마케팅 목적 개인정보 이용 동의서','광고성 정보 수신 동의서']:
        page.get_by_role('row').filter(has_text=text).get_by_role('button',name='수정').click()
        expect(page.get_by_label('문구 1',exact=True)).to_be_visible()
        page.keyboard.press('Escape')
    terms.click()
    first=page.get_by_label('문구 1',exact=True)
    first.fill('변경문구')
    form.get_by_role('button',name='변경 내용 확인').click()
    expect(form.locator('.preview')).to_contain_text('변경문구')
    page.once('dialog',lambda d:d.accept())
    form.get_by_role('button',name='저장 및 게시').click()
    expect(page.locator('dialog')).not_to_be_visible()
    assert pub['version']==3
    terms.click()
    expect(first).to_have_value('변경문구')
    page.keyboard.press('Escape')
    if production:
        # Edit in a real table, review and re-open through the local API fixture.
        privacy=page.get_by_role('row').filter(has_text='개인정보 처리방침').get_by_role('button',name='수정')
        privacy.click()
        find=form.get_by_role('searchbox')
        form.locator('.doc-outline button').filter(has_text='제15조').click()
        page.keyboard.press('Control+f')
        expect(find).to_be_focused()
        find.fill('제공')
        first_match=form.locator('.found').get_attribute('aria-label')
        find.press('Enter')
        assert form.locator('.found').get_attribute('aria-label')!=first_match
        find.press('Shift+Enter')
        expect(form.locator('.found')).to_have_attribute('aria-label',first_match)
        find.fill('privacy.kisa.or.kr')
        expect(form.locator('output')).to_have_text('1 / 1')
        field=form.locator('.found')
        expect(field).to_have_value('privacy.kisa.or.kr')
        form.get_by_role('button',name='링크 삽입').click()
        popup=page.locator('.link-popup')
        expect(popup.get_by_label('연결 주소')).to_have_value('https://privacy.kisa.or.kr/')
        popup.get_by_label('연결 주소').fill('javascript:alert(1)')
        popup.get_by_role('button',name='적용').click()
        expect(popup.locator('[role=alert]')).to_contain_text('올바른')
        popup.get_by_label('연결 주소').fill('https://privacy.kisa.or.kr/')
        popup.get_by_label('표시할 문구').fill('신고센터 바로가기')
        popup.get_by_role('button',name='적용').click()
        form.locator('.edit-chip').click()
        popup.get_by_label('표시할 문구').fill('신고센터 홈페이지')
        popup.get_by_role('button',name='적용').click()
        form.get_by_role('button',name='변경 내용 확인').click()
        expect(form.locator('.preview a')).to_have_text('신고센터 홈페이지')
        form.get_by_role('button',name='계속 수정').click()
        form.get_by_role('button',name='변경 내용 확인').click()
        page.once('dialog',lambda d:d.accept())
        form.get_by_role('button',name='저장 및 게시').click()
        expect(form).not_to_be_visible()
        privacy.click()
        expect(form.locator('.edit-chip')).to_contain_text('신고센터 홈페이지')
        page.set_viewport_size({'width':390,'height':800})
        expect(form.get_by_role('searchbox')).to_be_visible()
        assert page.locator('#modal').evaluate('d=>d.scrollWidth<=d.clientWidth && d.scrollHeight<=d.clientHeight+1')
        form.locator('.edit-chip').click()
        popup.get_by_role('button',name='링크 삭제').click()
        expect(form.locator('.edit-chip')).to_have_count(0)
        page.once('dialog',lambda d:d.accept())
        form.locator('.cancel').click()
        page.set_viewport_size({'width':1440,'height':900})
        # Render the exact saved payload through the public policy reader.
        page.goto(public+'/privacy-policy.html')
        cell=page.locator('[aria-labelledby="article-15"] tbody tr').nth(1).locator('td').last
        link=cell.get_by_role('link',name='신고센터 홈페이지')
        expect(link).to_have_attribute('href','https://privacy.kisa.or.kr/')
        expect(link).to_have_attribute('rel','noopener noreferrer')
        expect(link).to_have_attribute('target','_blank')
        privacy_pub['changes'][0]['text']='[거부](javascript:alert) [거부](https://user@example.test) <b>문자</b>'
        page.reload()
        expect(cell).to_contain_text('<b>문자</b>')
        expect(cell.locator('a,b')).to_have_count(0)
    assert page.evaluate("localStorage.length===0 && sessionStorage.length===0")
    assert not errors,errors
    browser.close()
    print('PASS authenticated viewer, no seeded data, 11 views, six policies, create, edit, publish, reload, no browser storage')
