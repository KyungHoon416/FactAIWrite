"""No live service. Guest/member editor privacy regression, including actual file parsers."""
from pathlib import Path
import os
import zipfile
from urllib.parse import unquote, urlsplit
from playwright.sync_api import expect, sync_playwright
from io import BytesIO

ROOT = Path(__file__).resolve().parents[1] / 'web_starter/static'
BASE = 'https://editor.test'
MARK = 'DOC-PRIVATE-93'
ASSETS = {'/', '/index.html','/app.js','/auth.js','/seo.js','/portal.js','/import.js','/traffic.js',
          '/style.css','/portal.css','/policy.css','/favicon.svg','/pdf/pdf.min.mjs','/pdf/pdf.worker.min.mjs'}

def run(browser, member, width):
    ctx = browser.new_context(viewport={'width':width, 'height':880}, service_workers='block')
    errors, forbidden, analytics = [], [], []
    filename = 'FILENAME-PRIVATE-247'
    def audit(request):
        path = urlsplit(request.url).path.lower().rstrip('/')
        method = request.method
        if any(path == prefix or path.startswith(prefix + '/') for prefix in ('/api/review','/api/accept')) or (
                method in {'POST','PATCH','PUT'} and path.startswith('/api/documents')):
            forbidden.append(('document endpoint', method))
        fields = [request.url, *request.all_headers().values(),
                  (request.post_data_buffer or b'').decode('utf-8', errors='replace')]
        if any(marker in unquote(field) for marker in (MARK, filename) for field in fields):
            forbidden.append(('private fixture data', method))

    ctx.on('request', audit)
    def route(r):
        u=urlsplit(r.request.url)
        if member and u.netloc=='editor.test' and u.path=='/api/traffic/events' and not u.query:
            data=r.request.post_data_json
            # With telemetry explicitly enabled, send only fixed event labels and opaque IDs.
            if (set(data)-{'kind','source','page','action','event_id','session_id','version','consent_version'} or
                    MARK in r.request.post_data or '작성' in r.request.post_data or
                    data.get('action') not in (None,'review','accept','save-history','confirm-save','open_history','open_editor','pick',
                        'clear','none','all','restore-original','reviewed','confirmed') or data['page'] not in {'editor','history'}):
                forbidden.append(('invalid telemetry',u.path))
            analytics.append(data)
            return r.fulfill(status=204)
        if (u.netloc!='editor.test'  or u.query or r.request.method!='GET' or r.request.post_data_buffer or
                (u.path not in ASSETS and u.path!='/api/health')):
            forbidden.append((r.request.method,u.path)); return r.abort()
        if u.path=='/auth.js':
            profile="window.fixtureUser ||= {uid:'fixture',role:'member',username:'test',getIdToken:async()=>'fixture'}" if member else 'null'
            return r.fulfill(content_type='application/javascript',body=f"""window.HWTAuth={{ready:true,available:true,user:{profile},profile:{profile},
              onChange(){{}},api(path,body){{return fetch(path,{{method:'POST',body:JSON.stringify(body)}})}}}}""")
        if u.path=='/api/health':return r.fulfill(json={'status':'ok','accounts':'firebase','traffic_collection':member,'traffic_version':1})
        return r.fulfill(path=ROOT/(u.path[1:] or 'index.html'))
    ctx.route('**/*',route)
    p=ctx.new_page();p.set_default_timeout(7000)
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.goto(BASE+'/#editor')
    def notices():
        for selector in ['.import-bar + #file-privacy','#source + #text-privacy']:
            notice=p.locator(selector);expect(notice).to_be_visible()
            expect(notice).to_contain_text('당신의 문서는 당신의 것입니다.')
            expect(notice.locator('a')).to_have_attribute('href','/privacy-policy.html#article-2')
    notices()
    if member: p.locator('#traffic-consent input').check()
    text=MARK+' 😀 작성할때 몇일'
    p.locator('#source').fill(text)
    p.locator('#required').evaluate("e=>{e.closest('details').open=true}")
    p.locator('#required').fill('몇일')
    p.locator('#review').click();expect(p.locator('#total')).to_have_text('1')
    p.locator('#none').click();expect(p.locator('#preview')).to_have_text(text)
    p.locator('#all').click();p.locator('#accept').click()
    expect(p.locator('#preview')).to_have_text(MARK+' 😀 작성할 때 몇일')
    p.locator('#save-history').click()
    p.locator('#document-title-input').fill(MARK+'-TITLE')
    p.locator('#confirm-save').click()
    p.locator('#workspace-nav a[href="#history"]').click()
    expect(p.locator('.portal-document-title')).to_have_text(MARK+'-TITLE')
    p.locator('#workspace-nav a[href="#editor"]').click()
    pdf_page=ctx.new_page()
    sample = MARK+' 작성할때'
    pdf_page.set_content('<p style="font-family:Arial">'+sample+'</p>');pdf=pdf_page.pdf();pdf_page.close()
    docx = BytesIO()
    with zipfile.ZipFile(docx, 'w', zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>'+sample+'</w:t></w:r></w:p></w:body></w:document>')
    for ext,raw in [('txt',sample.encode()),('docx',docx.getvalue()),('pdf',pdf)]:
        p.locator('#clear').click()
        p.locator('#upload').set_input_files({'name':filename+'.'+ext,'mimeType':'application/octet-stream','buffer':raw})
        expect(p.locator('#source')).to_have_value(sample);notices()
        p.locator('#review').click();p.locator('#accept').click();expect(p.locator('#copy')).to_be_enabled()
        expect(p.locator('#preview')).to_have_text(MARK+' 작성할 때')
    p.locator('#restore-original').click()
    expect(p.locator('#preview')).to_have_text(sample)
    p.locator('#clear').click()
    expect(p.locator('#source')).to_have_value('')
    p.reload()
    expect(p.locator('#source')).to_have_value('')
    p.locator('#workspace-nav a[href="#history"]').click()
    expect(p.locator('#history-results')).to_contain_text('아직 저장한 문서가 없어요.')
    if member: assert {'session_start','page_view','click','milestone'}=={e['kind'] for e in analytics},analytics
    assert not forbidden,forbidden
    assert not errors,errors
    ctx.close()
    print('PASS', 'member' if member else 'guest',width,'px: typing, protected terms, select/apply, memory-only history, TXT/DOCX/PDF, no document requests')

if __name__=='__main__':
    with sync_playwright() as pw:
        b=pw.chromium.launch(executable_path=os.getenv('HWT_CHROMIUM'))
        run(b,False,390);run(b,True,1280);b.close()
