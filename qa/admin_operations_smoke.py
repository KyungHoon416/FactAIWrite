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
        grant={'plan_code':'free'}
        traffic = {'response': 'ok'}
        inquiry = dict(id='sample123',subject='계정 문의',message='합성 문의',status='open',
                       category='account',contact_email='writer@example.test',created_at='2026-12-01')
        def route(r):
            if r.request.url == 'https://factaiwrite.web.app/':
                assert 'authorization' not in r.request.headers
                return r.fulfill(body=(ROOT/'web_starter/static/index.html').read_text(), content_type='text/html',headers={'Access-Control-Allow-Origin':BASE})
            if r.request.url.startswith('https://factaiwrite.web.app/'):
                assert 'authorization' not in r.request.headers
                resource = r.request.url.split('.app/')[1]
                assert resource in ('portal.js','terms.html','privacy-policy.html','payment-refund.html',
                                    'notices/signup.html','notices/advertising.html','notices/marketing.html')
                return r.fulfill(path=ROOT/'web_starter/static'/resource, headers={'Access-Control-Allow-Origin':BASE})
            path = r.request.url.removeprefix(BASE)
            if path.startswith('/api/published-policies/'):
                return r.fulfill(json={'changes':[], 'version':0})
            if path == '/api/operator-info':
                return r.fulfill(json={'operator':'테스트 운영자','department':'고객지원','email':'test@example.test'})
            if path == '/__/firebase/init.json':
                return r.fulfill(json={'apiKey': 'mock'})
            if path.startswith('/__/firebase/'):
                return r.fulfill(content_type='text/javascript', body='')
            if path == '/api/plans':
                return r.fulfill(json={'plans':[]})
            if path.startswith('/api/admin/'):
                assert r.request.headers.get('authorization') == 'Bearer fixture'
                if path=='/api/admin/support/tickets/sample123':
                    assert r.request.method=='POST'
                    data = r.request.post_data_json
                    assert list(data)==['status'] and data['status'] in ('open','closed')
                    inquiry.update(data)
                    return r.fulfill(json=inquiry)
                if path.startswith('/api/admin/support/tickets'):
                    return r.fulfill(json={'tickets':[inquiry] if '?' not in path or path.endswith('='+inquiry['status']) else []})
                if path=='/api/admin/accounts/member/payments':
                    return r.fulfill(json={'payments':[]})
                if path=='/api/admin/accounts/another/payments':
                    return r.fulfill(json={'payments':[dict(plan_code='review20',cycle='once',amount=5000,
                        currency='KRW',paid_at='2026-12-24T16:20:00Z',status='paid')],'next_cursor':'next'})
                if path=='/api/admin/accounts/another/payments?after=next':
                    return r.fulfill(json={'payments':[dict(plan_code='plus',cycle='monthly',amount=7500,
                        currency='KRW',paid_at='2026-11-01T00:20:00Z',expires_at='2026-11-30T15:00:00Z',
                        status='partial_refund',refunded=1500)]})
                if path.startswith('/api/admin/published-policies/'):
                    body=r.request.post_data_json
                    assert r.request.method=='PUT' and len(body['changes'])==1
                    return r.fulfill(json={**body,'version':1})
                if path=='/api/admin/accounts/member/prices':
                    if r.request.method=='PUT':
                        assert r.request.post_data_json==dict(version=0,product='plus_monthly',amount=7500,reason='test')
                        return r.fulfill(json=dict(version=1,prices={'plus_monthly':7500}))
                    return r.fulfill(json=dict(version=0,prices={},plans=[dict(code='plus',name='Plus',prices=dict(monthly=9900))]))
                if path == '/api/admin/accounts/member/plan':
                    assert r.request.method=='POST' and r.request.post_data_json=={'plan_code':'plus','reason':'테스트 이용권','expires_on':'2099-12-31'}
                    grant['plan_code']='plus'
                    grant['grant_expires_at']='2099-12-31T15:00:00+00:00'
                    return r.fulfill(json={'plan_code':'plus','source':'admin_grant'})
                if path=='/api/admin/accounts/last' and r.request.method=='DELETE':
                    assert r.request.post_data_json=={'confirm':'last','reason':'test'}
                    grant['deleted']=True
                    return r.fulfill(json={'deleted':True})
                if path == '/api/admin/accounts?include_profile=true':
                    return r.fulfill(json=dict(next_cursor='member', accounts=[dict(uid='member',
                        username='fixture',status='active',plan_code='free',payment_status='unpaid',
                        member_profile=dict(registered_email='member@example.test',preferences=dict(email=False)))]))
                if path == '/api/admin/accounts?include_profile=true&after=member':
                    return r.fulfill(json=dict(accounts=[dict(uid='social',status='active',
                        member_profile=dict(login_provider='naver',registered_email=None))]))
                if path.endswith('&after=another'):
                    return r.fulfill(json={'accounts':[] if grant.get('deleted') else [dict(uid='last',status='active',plan_code='free')]})
                if path.startswith('/api/admin/accounts'):
                    return r.fulfill(json={'next_cursor':'another','accounts':[{'uid':'member','username':'fixture','status':'active','created_at':'2025-12-24T16:00:00Z','payment_status':'unpaid','total_review_count':0,**grant},
                        dict(uid='social',email='relay@privaterelay.appleid.com',status='active',role='admin',plan_code='free'),
                        dict(uid='kakao1',email='reader@kakao.com',status='active',role='member',plan_code='free'),
                        *[dict(uid='x'+str(i),status='active',role='admin',plan_code='free') for i in range(16)],
                        {'uid':'another','username':'second','status':'active','plan_code':'team','paid_plan':'review20',
                         'paid_at':'2026-12-24T16:20:00Z','subscription_plan':'plus','subscription_end':'2027-01-31T15:00:00Z','subscription_state':'expired'}]})
                if path.startswith('/api/admin/revenue') and 'days=30' in path:
                    return r.fulfill(json={'currency':'KRW','approved':4000,'refunded':1000,'net':3000})
                if path=='/api/admin/revenue?start=2025-01-02&end=2025-01-02':
                    return r.fulfill(json={'currency':'KRW','approved':8000,'refunded':1000,'net':7000})
                if path=='/api/admin/traffic?start=2025-01-02&end=2025-01-02':
                    return r.fulfill(json={'version':1,'sources':[],'pages':[{'page':'home','guest':12,'member':4}],'clicks':[]})
                if path.startswith('/api/admin/traffic'):
                    if traffic['response']=='absent': return r.fulfill(status=404,json={})
                    if traffic['response']=='malformed': return r.fulfill(json={'version':1,'sources':[],'pages':[]})
                    if traffic['response']=='empty': return r.fulfill(json={'version':1,'sources':[],'pages':[],'clicks':[]})
                    return r.fulfill(json={'version':1,'sources':[{'source':'naver','guest':3,'member':1}],
                        'pages':[{'page':'editor','guest':6,'member':4}],
                        'clicks':[{'page':'editor','action':'review','guest':3,'member':2}]})
                return r.fulfill(status=404,json={})
            if path in ('/','/style.css','/operations.js','/workspace.js','/workspace.css','/admin.js','/member-directory.js','/member-directory.css','/check.webp','/mascots.webp','/FactType.woff2'):
                return r.fulfill(path=STATIC/(path[1:] or 'operations.html'))
            return r.abort()
        page.route('**/*',route)
        page.add_init_script("""const auth={currentUser:null,setPersistence:async mode=>{if(mode!=='none')throw Error('persistent session')},onAuthStateChanged:f=>{window.changed=f;f(null)},signOut:async()=>{auth.currentUser=null;window.changed?.(null)}};
            window.login=role=>{auth.currentUser={uid:'test',email:'test@example.invalid',getIdTokenResult:async()=>({claims:{role}}),getIdToken:async()=>'fixture'};changed(auth.currentUser)};
            window.firebase={initializeApp(){},auth:Object.assign(()=>auth,{Auth:{Persistence:{NONE:'none'}}})}""")
        page.goto(BASE)
        expect(page.locator('#login-view')).to_be_visible()
        page.evaluate("login('member')");expect(page.locator('#operations')).to_be_hidden()
        page.evaluate("login('admin')");box=page.locator('#ops-content')
        expect(box).to_contain_text('최근 가입 회원')
        expect(box.locator('.overview-grid,.overview-card,.share-preview')).to_have_count(0)
        for old_title in ('매출 현황','방문과 클릭','회원 현황','사용자 홈페이지 메타태그'):
            expect(box.get_by_text(old_title, exact=True)).to_have_count(0)
        box.get_by_label('조회 기간',exact=True).select_option('30')
        expect(box.locator('.desk-kpi')).to_have_count(4)
        expect(box.locator('.desk-plot circle')).to_have_count(30)
        box.get_by_role('button',name='월별',exact=True).click()
        expect(box.get_by_role('button',name='월별',exact=True)).to_have_attribute('aria-pressed','true')
        if os.environ.get('HWT_DASHBOARD_SCREENSHOT'):
            page.screenshot(path=os.environ['HWT_DASHBOARD_SCREENSHOT'],full_page=True)
        page.set_viewport_size({'width':390,'height':844})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        box.get_by_label('시작일').fill('2025-01-02')
        box.get_by_label('종료일').fill('2025-01-01')
        box.get_by_role('button',name='조회',exact=True).click()
        expect(box.get_by_role('alert')).to_contain_text('종료일은')
        box.get_by_label('종료일').fill('2025-01-02')
        box.get_by_role('button',name='조회',exact=True).click()
        expect(box.locator('.desk-plot circle')).to_have_count(1)
        page.locator('#nav-trigger').click()
        page.locator('[data-page="revenue"]').click()
        expect(box).to_contain_text('7,000원')
        page.locator('#nav-trigger').click()
        page.locator('[data-page="traffic"]').click()
        expect(box.get_by_label('시작일')).to_have_value('2025-01-02')
        expect(box.get_by_role('row',name='페이지 조회 12 4 16')).to_be_visible()
        page.locator('#nav-trigger').click()
        page.locator('[data-page="dashboard"]').click()
        box.get_by_label('조회 기간',exact=True).select_option('1')
        assert box.get_by_label('시작일').input_value()==box.get_by_label('종료일').input_value()
        box.get_by_label('조회 기간',exact=True).select_option('7')
        def tab(key):
            menu = page.locator('#nav-trigger')
            if menu.is_visible(): menu.click()
            page.locator('[data-page="'+key+'"]').click()
        tab('reviews')
        expect(box).to_contain_text('누적 교정 횟수')
        tab('plans')
        expect(box).to_contain_text('공개된 요금제가 없습니다.')
        tab('faq')
        expect(box).to_contain_text('어떤 부분을 교정하나요?')
        page.get_by_label('회원 통합 검색').fill('member@example.test')
        page.get_by_label('회원 통합 검색').press('Enter')
        expect(page.locator('.member-records tbody tr')).to_have_count(1)
        tab('support')
        box.locator('.ticket-state').click()
        expect(box.get_by_role('link',name='이메일로 회신')).to_have_attribute('href','mailto:writer@example.test')
        box.get_by_role('button',name='처리완료로 변경').click()
        expect(box.locator('.ticket-state')).to_have_text('처리완료')
        box.get_by_role('button',name='미처리로 변경').click()
        expect(box.locator('.ticket-state')).to_have_text('미처리')
        box.get_by_label('문의 상태').select_option('closed')
        expect(box).to_contain_text('해당하는 문의가 없습니다.')
        tab('accounts')
        rows=page.locator('.member-records tbody tr')
        expect(rows).to_have_count(2)
        expect(rows.nth(1)).to_contain_text('네이버')
        expect(rows.first).to_contain_text('member@example.test')
        rows.first.get_by_role('button',name='상세').click()
        detail=page.locator('dialog.member-detail')
        expect(detail.locator('.member-profile>p')).to_have_text('member@example.test')
        expect(detail.locator('.member-profile')).to_contain_text('미동의')
        page.keyboard.press('Escape')
        box.get_by_role('button',name='기존 회원 관리').click()
        expect(page.locator('#accounts-body')).to_contain_text('fixture')
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        row=page.locator('#accounts-body tr').first
        expect(page.locator('#accounts-body tr')).to_have_count(20)
        expect(page.locator('#accounts-body tr').nth(1).locator('td').first).to_have_text('relay@privaterelay.appleid.com')
        expect(page.locator('#accounts-body tr').nth(2).locator('td').first).to_have_text('reader@kakao.com')
        for width in (320,390,768,1024,1140,1220,1440,1920):
            page.set_viewport_size({'width':width,'height':844})
            page.evaluate('document.fonts.ready')
            overflow = page.evaluate('''() => {
                const wrap = document.querySelector('#console-view .table-wrap');
                const bounds = wrap.getBoundingClientRect();
                return [document.documentElement,wrap,...wrap.querySelectorAll('tbody td,button')].filter(el=>{
                    const rect = el.getBoundingClientRect();
                    return el.scrollWidth > el.clientWidth + 1 ||
                        (el.tagName === 'BUTTON' && (rect.left < bounds.left-1 || rect.right > bounds.right+1));
                }).map(el=>[el.tagName,el.className,el.clientWidth,el.scrollWidth]).slice(0,3);
            }''')
            assert not overflow, (width,overflow)
            if width in (390,1220) and (folder := os.environ.get("HWT_QA_SCREENSHOTS")):
                page.locator('#console-view').scroll_into_view_if_needed()
                page.evaluate("document.querySelector('#console-view').scrollIntoView()")
                page.screenshot(path=Path(folder)/f'members-{width}.png')
        page.set_viewport_size({'width':390,'height':844})
        expect(row).to_contain_text('2025-12-25')
        expect(page.locator('#accounts-body tr').nth(1).locator('.remove-account')).to_have_count(0)
        page.locator('#members-next').click()
        expect(page.locator('#members-page')).to_contain_text('2페이지')
        page.locator('#members-prev').click()
        expect(page.locator('#members-page')).to_contain_text('1페이지')
        page.locator('#members-next').click()
        page.get_by_role('button',name='last 계정 삭제').click()
        page.locator('#delete-reason').fill('test')
        page.locator('#delete-check').fill('wrong')
        expect(page.locator('#delete-submit')).to_be_disabled()
        page.locator('#delete-check').fill('last')
        page.locator('#delete-submit').click()
        expect(page.locator('#members-page')).to_contain_text('1페이지')
        expect(row).to_contain_text('미결제');expect(row).to_contain_text('0회')
        expect(page.locator('#accounts-body tr').last).to_contain_text('미집계')
        expect(page.locator('#accounts-body tr').last).to_contain_text('미확인')
        other=page.locator('#accounts-body tr').last
        history=page.locator('#history-dialog')
        other.locator('td').nth(1).click()
        expect(history).to_contain_text('5,000원')
        expect(history).to_contain_text('기한 없음')
        page.locator('#history-more').click()
        for text in ['전체 2건','7,500원','2026-11-30','부분 환불','환불 1,500원','20회 횟수권']:
            expect(history).to_contain_text(text)
        assert history.evaluate('d=>d.scrollWidth<=d.clientWidth')
        page.keyboard.press('Escape')
        row.locator('.history-link').press('Enter')
        expect(history).to_contain_text('결제 내역이 없습니다.')
        expect(history).not_to_contain_text('7,500원')
        page.locator('#history-close').click()
        for expected in ['만료일 미지정','2026-12-25 01:20','20회 횟수권','Plus · 만료','2027-01-31까지']:
            expect(other).to_contain_text(expected)
        row.get_by_role('button',name='fixture 이용권 변경').click()
        page.locator('#grant-plan').select_option('plus')
        page.locator('#grant-end').fill('2099-12-31')
        page.locator('#grant-reason').fill('테스트 이용권');page.locator('#grant-save').click()
        expect(row).to_contain_text('2099-12-31까지')
        expect(row).to_contain_text('Plus');expect(row).to_contain_text('미결제')
        page.on('dialog',lambda d:d.accept())
        row.get_by_role('button',name='fixture 상품 금액').click()
        expect(page.locator('#price-amount')).to_have_value('9900')
        page.locator('#price-amount').fill('7500')
        page.locator('#price-reason').fill('test')
        page.locator('#price-save').click()
        expect(page.locator('#price-result')).to_contain_text('7,500원 저장 완료')
        page.locator('#price-close').click()
        tab('settings')
        expect(box.locator('.published>.hint')).to_contain_text('불러온 문서 7건')
        for detail in box.locator('.published details').all():
            detail.locator('summary').click()
            expect(detail.locator('.policy-body')).to_contain_text('테스트 운영자')
            detail.get_by_text('내용 수정',exact=True).click()
            detail.locator('.editable-copy').first.fill('변경 테스트')
            detail.get_by_text('저장 및 게시',exact=True).click()
            expect(detail.locator('.policy-tools')).to_contain_text('게시 완료')
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            detail.locator('summary').click()
        expect(box.get_by_label('운영 주체')).to_have_value('테스트 운영자')
        for removed in ('정책 문서 작성','새 문서','저장한 문서','저장한 초안'):
            expect(box.get_by_text(removed,exact=True)).to_have_count(0)
        tab('traffic')
        for title,row in [('유입 경로별 방문 세션','네이버 3 1 4'),('페이지별 조회수','문서 편집실 6 4 10'),('화면·버튼별 클릭 수','문서 편집실 · 문서 분석 3 2 5')]:
            expect(box.get_by_role('table',name=title).get_by_role('row',name=row)).to_be_visible()
        traffic['response']='empty';box.locator('select').select_option('30')
        expect(box.get_by_role('row',name='페이지 조회 0 0 0')).to_be_visible()
        traffic['response']='malformed';box.locator('select').select_option('7')
        expect(box).to_contain_text('데이터를 불러오지 못했습니다')
        traffic['response']='absent';box.get_by_role('button',name='다시 조회').click()
        expect(box).to_contain_text('집계 API 연결 전')
        tab('revenue');expect(box).to_contain_text('집계 API 연결 전');box.locator('select').select_option('30');expect(box).to_contain_text('3,000원')
        page.locator('#admin-logout').click();expect(page.locator('#operations')).to_be_hidden();expect(page.locator('#login-view')).to_be_visible()
        browser.close()
        print('PASS admin/guest gates, dashboard, members, published policy editing, traffic, revenue, sign-out')


if __name__ == '__main__':
    main()
