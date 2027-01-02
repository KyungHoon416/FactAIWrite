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

def route(r):
    path=urlsplit(r.request.url).path
    if production and r.request.url.startswith(public+'/'):
        assert 'authorization' not in r.request.headers
        return r.fulfill(path=root.parent/'web_starter/static'/(path[1:] or 'index.html'),headers={'Access-Control-Allow-Origin':base})
    assert r.request.url.startswith(base+'/')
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
        if path=='/api/admin/published-policies/terms':
            assert data['version']==pub['version'] and len(data['changes'])==1 and data['changes'][0]['index']==0
            pub.update(version=pub['version']+1,changes=data['changes'])
            return r.fulfill(json=pub)
        assert (path,r.request.method) in [('/api/admin/policies','POST'),('/api/admin/policies/abc','PUT')]
        posts[:]=[dict(**data,id='abc',version=len(posts)+1,updated_at=stamp)]
        return r.fulfill(json=posts[0],status=200 if r.request.method=='PUT' else 201)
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
    assert page.evaluate("localStorage.length===0 && sessionStorage.length===0")
    assert not errors,errors
    browser.close()
    print('PASS authenticated viewer, no seeded data, 11 views, six policies, create, edit, publish, reload, no browser storage')
