"""Exercise the isolated admin demo without contacting production."""
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1] / 'admin_starter' / 'demo'
URL = 'http://127.0.0.1:8002/'


def main():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get('HWT_CHROMIUM') or None)
        page = browser.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))

        def serve(route):
            name = route.request.url.removeprefix(URL).split('?')[0] or 'index.html'
            if name in {f.name for f in ROOT.iterdir() if f.is_file()}:
                return route.fulfill(path=ROOT / name)
            route.abort()

        page.route('**/*', serve)
        page.goto(URL)
        chart = page.locator('.cvPlot svg')
        expect(chart.locator('circle')).to_have_count(21)
        for width in [1600, 1227, 1000, 390, 320, 1440]:
            page.set_viewport_size({'width':width, 'height':900})
            for group,count in [('일별',7),('주별',None),('월별',None),('일별',7)]:
                page.get_by_role('button', name=group, exact=True).click()
                page.wait_for_function("""() => {
                  const s=document.querySelector('.cvPlot svg');
                  return s && Math.abs(s.querySelector('path').getBBox().width+80-s.clientWidth)<1
                }""",timeout=3000)
                if count:
                    expect(chart.locator('circle')).to_have_count(3*count)
                assert chart.evaluate("""s=>{
                  const dots=[...s.querySelectorAll('circle')], lines=[...s.querySelectorAll('polyline')];
                  const n=lines[0].points.length;
                  return dots.every((c,i)=>{
                    const r=c.getBoundingClientRect(), pt=lines[Math.floor(i/n)].points.getItem(i%n);
                    return r.width>0 && Math.abs(r.width-r.height)<0.05 &&
                      Math.abs(c.cx.baseVal.value-pt.x)<0.05 && Math.abs(c.cy.baseVal.value-pt.y)<0.05
                  })
                }"""), (width,group)
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'),(width,group)
        chart.locator('g[role=button]').first.click()
        expect(page.locator('dialog')).to_be_visible()
        page.keyboard.press('Escape')
        for name in page.locator('#side nav button').all_text_contents():
            page.get_by_role('button', name=name, exact=True).first.click()
            expect(page.locator('h1')).to_have_text(name)
        assert not errors, errors
        browser.close()
        print('PASS 11 admin pages, daily/weekly/monthly marker aspect, line alignment, detail dialog and page widths')


if __name__ == '__main__':
    main()
