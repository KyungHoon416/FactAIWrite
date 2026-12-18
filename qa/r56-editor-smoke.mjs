// Run against "node scripts/r56-local.mjs". No accounts or external servers.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync,existsSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {cases} from './r56-member-cases.mjs';

const require=createRequire(import.meta.url);
function playwright() {
  try {return require('playwright');} catch {
    const lib=fileURLToPath(new URL('../.venv/lib/',import.meta.url));
    const driver=readdirSync(lib).map(p=>join(lib,p,'site-packages/playwright/driver/package')).find(existsSync);
    if(!driver)throw Error('Playwright is required');
    return require(driver);
  }
}
const {chromium}=playwright();
const port=Number(process.env.R56_PORT||8056);
const origin='http://127.0.0.1:'+port;
const supplied=process.argv.includes('--stdin');
const short=!supplied && process.argv.includes('--short');
const captureName=short?'r56-short':'r56';
const text=supplied?JSON.parse(readFileSync(0,'utf8')).join(''):
  short?'되엇습니다. 확인햇습니다. 진행할 떄. 성장할수 있는.':
  '업무 자료가 준비되엇습니다. 검토 내역을 확인햇습니다. 작업을 진행할 떄 누락된 항목을 읽어 봅니다. 우리는 함께 성장할수 있는 팀을 만듭니다.';
const corrections=[['되엇습니다','되었습니다'],['확인햇습니다','확인했습니다'],['떄','때'],['성장할수','성장할 수']];
const expected=corrections.reduce((s,[a,b])=>s.replace(a,b),text);
const macShell=join(homedir(),'Library/Caches/ms-playwright');
const fallback=process.platform==='darwin' && existsSync(macShell) &&
  readdirSync(macShell).filter(s=>s.startsWith('chromium_headless_shell-')).sort().reverse()
  .map(p=>join(macShell,p,'chrome-headless-shell-mac-arm64/chrome-headless-shell')).find(existsSync);
const executablePath=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||
  (existsSync(chromium.executablePath())?undefined:fallback||undefined);
const browser=await chromium.launch({headless:true,executablePath});
try {
  const page=await browser.newPage({viewport:{width:1280,height:960},locale:'ko-KR'});
  page.setDefaultTimeout(12000);
  const failed=[],outside=[],requests=[];
  page.on('pageerror',err=>failed.push(err.name));
  page.on('console',msg=>{if(msg.type()==='error')failed.push(msg.text().includes('Content Security Policy')?'CSP':'console');});
  await page.route('**/*',route=>{
    const req=route.request(), url=new URL(req.url());
    if(url.origin!==origin) { outside.push(url.origin);return route.abort(); }
    if(req.method()==='POST')requests.push(req);
    return route.continue();
  });
  const $=s=>page.locator(s);
  await page.goto(origin+'/pages/editor/#editor');
  await page.waitForFunction(()=>window.HWTEditor?.localR56 && window.HWTAuth?.localDemo);
  assert.ok(await $('#source').evaluate(s=>s.readOnly));
  await $('#account-link').click();
  await $('#start-demo').click();
  await $('#login-dialog').waitFor({state:'hidden'});
  await page.waitForFunction(()=>!document.querySelector('#source').readOnly);
  await $('#genre').selectOption('resume');
  await $('#source').click();
  await $('#source').fill('가'.repeat(1001));
  assert.ok(await $('#review').isDisabled(),JSON.stringify(await page.evaluate(()=>({
    count:document.getElementById('count').textContent,
    length:document.getElementById('source').value.length,
    member:window.HWTPortal?.canReview(),
    message:document.getElementById('input-error').textContent
  })))+failed);
  await $('#source').fill('');
  if(supplied)await $('#source').fill(text);
  else await $('#upload').setInputFiles({name:'do-not-send-name.txt',mimeType:'text/plain',buffer:Buffer.from(text)});
  await page.waitForFunction(()=>document.querySelector('#source').value.length>0);
  assert.ok(await $('#source').inputValue()===text);
  await $('#review').click();
  assert.ok((await $('#portal-dialog-description').textContent()).includes('로컬'));
  await page.keyboard.press('Escape');
  assert.equal(requests.length,0);
  await $('#review').click();
  const reply=page.waitForResponse(r=>r.url()===origin+'/api/rank56',{timeout:45000});
  await $('#confirm-review').click();
  const response=await reply;
  assert.equal(response.status(),200);
  const data=await response.json();
  await $('#rank56-summary').waitFor();
  assert.equal(requests.length,1);
  const [review]=requests;
  assert.equal(review.url(),origin+'/api/rank56');
  assert.equal(review.headers()['x-ai-consent'],'review-once-v1');
  assert.equal(review.headers().authorization,undefined);
  assert.equal(review.headers().cookie,undefined);
  assert.ok(review.postData()===JSON.stringify({text,genre:'resume',required:[]}));
  assert.equal(data.engine,'rank56');
  assert.ok(data.preview===expected && data.edits.every(e=>e.state==='pass'));
  assert.equal(data.edits.length,4);
  assert.equal(await $('#preview u').count(),4);
  assert.ok(await $('#preview').textContent()===expected);
  assert.equal(await $('#list [role=checkbox]').count(),4);
  assert.equal(await $('#rank56-summary dd').last().textContent(),'4');
  await $('#review-filters button').filter({hasText:'맞춤법'}).click();
  assert.equal(await $('#list [role=checkbox]').count(),3);
  const first=$('#list [role=checkbox]').first();
  await first.press('Space');
  assert.ok(await $('#preview').textContent()===corrections.slice(1).reduce((s,[a,b])=>s.replace(a,b),text));
  assert.equal(await $('#rank56-summary dd').last().textContent(),'3');
  await first.press('Enter');
  await $('#review-filters button').filter({hasText:'전체'}).click();
  const checkWidth=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await checkWidth();
  if(!supplied && process.env.R56_SCREENSHOTS) {
    await $('#portal-live').waitFor({state:'hidden'});
    await page.setViewportSize({width:1280,height:1140});
    await page.mouse.move(1,1);
    await $('.edits').screenshot({path:join(process.env.R56_SCREENSHOTS,captureName+'-suggestions.png')});
  }
  await page.setViewportSize({width:390,height:840});
  await checkWidth();
  await $('#rank56-summary summary').first().click();
  await checkWidth();
  await $('#rank56-summary summary').first().click();
  if(!supplied && process.env.R56_SCREENSHOTS) {
    await page.setViewportSize({width:390,height:1150});
    await $('.edits').screenshot({path:join(process.env.R56_SCREENSHOTS,captureName+'-mobile.png')});
    await page.setViewportSize({width:390,height:840});
  }
  await $('#accept').click();
  assert.ok(await $('#preview').textContent()===expected);
  assert.equal(await $('#list [role=checkbox]').count(),0);
  assert.equal(await $('#editor-view').getAttribute('data-stage'),'done');
  assert.equal(requests.length,1);
  assert.equal(outside.length,0);
  assert.deepEqual(failed,[]);
  console.log('PASS R56 editor',JSON.stringify({input:[...text].length,output:[...expected].length,post:requests.length,
    edits:data.edits.map(e=>[e.n,e.edit_type]),sentences:data.analysis.rows.length,detected:data.analysis.detected,
    networks:data.analysis.models,ms:data.analysis.elapsed,external:outside.length}));
  if(!supplied) {
    await $('[data-view="source"]').click();
    await $('#source').fill('직원은 명단을 사전에 미리 확인했습니다.');
    assert.ok(await $('#rank56-summary').isHidden());
    await $('#review').click();
    await $('#confirm-review').click();
    await $('#rank56-summary').waitFor({timeout:45000});
    assert.equal(await $('#total').textContent(),'1');
    assert.equal(await $('#preview').textContent(),'직원은 명단을 미리 확인했습니다.');
    await $('#accept').click();
    assert.equal(await $('#editor-view').getAttribute('data-stage'),'done');
    assert.equal(requests.length,2);
    assert.ok(requests.every(r=>r.url()===origin+'/api/rank56'));
    assert.equal(outside.length,0);
    assert.deepEqual(failed,[]);
    console.log('PASS R56 second document, style and apply');
    if (process.argv.includes('--genres')) {
      await checkGenres(page,$,requests);
      assert.equal(outside.length,0);
      assert.deepEqual(failed,[]);
    }
  }
} finally {await browser.close();}

// Synthetic inputs are separate from the user's document, which is read only
// from stdin. Check genre routing and full outputs in the same browser session.
async function checkGenres(page, $, requests) {
  let total=0, wall=0;
  for(const [genre,source] of Object.entries(cases)) {
    assert.equal(source.length,500);
    const before=requests.length;
    await $('[data-view="source"]').click();
    await $('#source').fill(source);
    await $('#genre').selectOption(genre);
    await $('#review').click();
    const start=Date.now();
    const result=page.waitForResponse(r=>r.url()===origin+'/api/rank56',{timeout:45000});
    await $('#confirm-review').click();
    const response=await result;
    assert.equal(response.status(),200);
    const {analysis,edits,preview}=await response.json();
    await $('#rank56-summary').waitFor({timeout:45000});
    const elapsed=Date.now()-start;
    wall+=elapsed;
    total+=analysis.elapsed;
    assert.equal(requests.length,before+1);
    assert.deepEqual(requests.at(-1).postDataJSON(),{text:source,genre,required:[]});
    assert.equal(analysis.models.skipped,0);
    assert.equal(preview,source.replace('확인햇습니다','확인했습니다'));
    assert.equal(await $('#preview').textContent(),preview);
    await $('#accept').click();
    assert.equal(await $('#preview').textContent(),preview);
    assert.equal(await $('#editor-view').getAttribute('data-stage'),'done');
    console.log('PASS',genre,JSON.stringify({sentences:analysis.rows.length,detected:analysis.detected,
      candidates:analysis.candidates,held:analysis.held,retry:analysis.retry,edits:edits.length,
      ms:analysis.elapsed,wall:elapsed}));
  }
  console.log('Mean engine and browser time (ms)',total/4,wall/4);
}
