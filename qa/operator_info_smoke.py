"""Browser-side round trip with synthetic public data and a simulated administrator."""
import os
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = "https://user.test"
ADMIN = "https://admin.test"
data = dict(version=0, operator="HaeDab", department="HaeDab 정보보호팀",
            email="privacy@example.test", phone="", representative="", address="",
            sales_number="", business_number="", support="")


def serve(route):
    request = route.request
    url = urlsplit(request.url)
    path = url.path
    if path == '/api/operator-info':
        return route.fulfill(json=data)
    if path == '/api/admin/operator-info':
        assert url.netloc == 'admin.test' and request.method == 'PUT'
        values = request.post_data_json
        assert values['version'] == data['version']
        data.update(values, version=data['version'] + 1)
        return route.fulfill(json=data)
    if path == '/api/admin/policies':
        return route.fulfill(json={'policies':[]})
    if path == '/admin.js':
        return route.fulfill(content_type='application/javascript',body="""document.getElementById('ops-nav').closest('[hidden]')?.removeAttribute('hidden');
          document.querySelectorAll('[hidden]').forEach(n=>n.hidden=false);
          window.createOperations(async (url,options)=> (await fetch(url,options)).json()).start();""")
    if path == '/auth.js':
        return route.fulfill(content_type='application/javascript',body="window.HWTAuth={ready:true,available:true,onChange(){}}")
    if path == '/api/health':
        return route.fulfill(json={'status':'ok','accounts':'firebase'})
    file = ROOT / ('admin_starter' if url.netloc=='admin.test' else 'web_starter') / 'static' / (path.lstrip('/') or 'index.html')
    return route.fulfill(path=file) if file.is_file() else route.fulfill(status=404)


def check_reading_layout(page, path):
    article = page.locator('.legal-copy')
    expect(article).to_be_visible()
    captures = os.environ.get('HWT_QA_SCREENSHOTS')
    for width in (320, 390, 768, 820, 1024, 1440, 2560, 3440):
        page.set_viewport_size({'width':width, 'height':900})
        assert article.evaluate("""article => {
            if (document.documentElement.scrollWidth > innerWidth) return false;
            if (innerWidth >= 1440 && article.clientWidth < 800) return false;
            return [...article.querySelectorAll('.policy-table')].every(box => {
                if (box.scrollWidth > box.clientWidth) return false;
                const table = box.querySelector('table');
                const labels = [...table.rows[0].cells].map(th => th.textContent);
                if (labels.length < 3) return true;
                if (innerWidth <= 390 && getComputedStyle(table).display !== 'block') return false;
                if (innerWidth >= 1440 && getComputedStyle(table).display !== 'table') return false;
                return [...table.querySelectorAll('td')].every(td =>
                    td.dataset.label === labels[td.cellIndex] && td.scrollWidth <= td.clientWidth);
            });
        }"""), (path, width)
        if captures and path == '/privacy-policy.html' and width in (390, 1440):
            folder = Path(captures)
            folder.mkdir(parents=True, exist_ok=True)
            article.locator('#article-1').evaluate("el => el.scrollIntoView({behavior:'instant'})")
            page.screenshot(path=folder/f'privacy-{width}.png')


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get('HWT_CHROMIUM'))
    ctx=browser.new_context(); ctx.route('**/*',serve)
    admin=ctx.new_page(); admin.goto(ADMIN)
    admin.locator('[data-page=settings]').click()
    for name,value in [('phone','02-000-0000'),('email','team@example.test'),('representative','합성 대표')]:
        admin.locator(f'input[name={name}]').fill(value)
    admin.get_by_role('button',name='공개 정보 저장').click()
    expect(admin.get_by_text('공개 정보를 저장했습니다.')).to_be_visible()
    page=ctx.new_page()
    for path in ('/privacy-policy.html','/notices/signup.html','/notices/marketing.html',
                 '/notices/advertising.html','/terms.html','/#privacy'):
        page.goto(PUBLIC+path)
        for key in ('email','phone','representative'):
            expect(page.locator('main')).to_contain_text(data[key])
        if path=='/#privacy':
            expect(page.locator('#traffic-notice')).to_contain_text(data['email'])
        check_reading_layout(page, path)
        print('PASS',path)
    browser.close()
