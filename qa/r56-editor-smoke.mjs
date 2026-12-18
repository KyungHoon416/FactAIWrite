// Run against "node scripts/r56-local.mjs". No accounts or external servers.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync,existsSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {homedir} from 'node:os';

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
  const cases={
    resume:`대학교 졸업 후 회사에서 작은 도서관의 대출 시스템을 관리했습니다. 아침마다 데스크에서 전날 들어온 문의를 읽고 불편을 겪은 이용자와 직접 이야기를 나눴습니다. 시간이 오래 걸리는 작업이 무엇인지 알기 위해 한 달 동안 반납 과정을 지켜봤습니다.
책이 몰리는 시간에는 화면을 여러 번 전환하는 일이 잦았습니다. 동료 두 명과 함께 검색 결과에서 대출 기록을 바로 여는 기능을 만들었습니다. 바뀐 화면을 처음 접하는 직원도 쉽게 익히도록 짧은 설명과 예시를 추가했습니다. 새로 만든 기능을 일주일간 시험해 보니 책 한 권을 처리하는 시간이 40초에서 25초로 줄었습니다.
다음 과제는 모바일에서도 같은 정보를 읽기 쉽게 만드는 일이었습니다. 작은 화면에서 글자가 잘리는 문제를 발견해 글자 크기와 줄 간격을 조정했습니다. 기기마다 결과가 달라 여러 환경에서 직접 확인햇습니다. 매주 팀원들과 작업 과정을 돌아보면서 의견을 나누는 습관도 생겼습니다. 앞으로도 이용자의 목소리에 귀를 기울이겠습니다.`,
    business:`해솔상점은 지역 농가에서 공급하는 제철 과일을 소량으로 포장해 판매할 계획입니다. 첫 판매 지역은 도심에서 가까운 시장 두 곳입니다. 고객은 아침에 주문한 상품을 퇴근길에 직접 찾아갈 수 있습니다. 배송이 필요하지 않아 포장 비용을 줄이고 과일의 신선도도 유지할 수 있습니다.
지난달 시장을 찾은 방문객 120명에게 선호하는 품목과 구매 주기를 물었습니다. 응답자의 절반은 한 번에 두 종류 이상의 과일을 사고 싶다고 답했습니다. 첫 상품은 사과와 배를 묶은 소형 꾸러미로 정했습니다. 포장 재료와 저온 보관 시설을 확보하는 데 필요한 비용을 확인햇습니다. 시범 운영 예산은 350,000원입니다.
판매 기록은 매주 월요일에 정리합니다. 남은 재고는 당일 오후에 지역 식당과 협의해 공급합니다. 구매 고객에게는 상품을 수령한 다음 날 간단한 설문을 보냅니다. 재구매율과 폐기량을 기준으로 다음 분기의 사업 규모를 결정할 예정입니다. 매장별 매출과 반품 내역은 분기마다 담당자와 함께 검토합니다.`,
    academic:`이 연구에서는 도심의 가로수가 여름철 보행로 표면 온도에 미치는 영향을 분석했다. 조사 대상은 건물의 높이와 도로 폭이 유사한 세 구간이다. 연구진은 구간마다 그늘이 있는 지점과 햇빛이 직접 닿는 지점을 각각 두 곳씩 정했다.
측정 기간은 7월 1일부터 7월 31일까지였다. 매일 오전 9시와 오후 2시에 같은 장비로 표면 온도를 측정했다. 비가 내린 날에는 관측 지점 주변의 강수량도 함께 기록했다. 센서의 높이와 방향은 조사 기간 내내 일정하게 유지했다. 실험 기록에는 다음과 같은 의견이 남았다. 두 연구원이 현장에서 센서의 위치를 확인햇습니다.
관측 결과는 시간대별로 나누어 비교했다. 오후에는 그늘이 있는 지점의 평균 표면 온도가 다른 지점보다 낮았다. 오전에는 구간별 차이가 크지 않았다. 이러한 경향은 측정 기간과 장소에 따라 달라질 수 있다. 향후 연구에서는 수종과 잎의 밀도를 포함해 관찰 범위를 넓힐 필요가 있다. 두 자료 간의 차이는 부록에 수록한 표와 그래프로 제시하였다.`,
    general:`토요일 아침에는 집에서 좀 떨어진 동네 도서관에 갔습니다. 평소와 달리 큰길을 건너지 않고 냇가를 따라 걸었습니다. 물가에 핀 꽃을 보느라 걸음이 자꾸 느려졌습니다. 도서관 앞에는 자전거가 세 대 서 있었고 문을 연 지 얼마 되지 않아 실내는 조용했습니다.
창가에 자리를 잡고 지난번에 미처 다 읽지 못한 여행기를 펼쳤습니다. 주인공이 낯선 마을에서 우연히 만난 사람과 함께 빵을 굽는 장면이 특히 재미있었습니다. 마음에 드는 구절을 공책에 옮겨 적고 잠시 눈을 감았습니다. 점심을 먹으러 나가기 전에 다음에 빌릴 책이 어느 서가에 있는지 확인햇습니다.
맞은편 골목에는 작은 식당이 새로 생겼습니다. 따뜻한 국수 한 그릇을 먹고 다시 도서관으로 돌아왔습니다. 오후에는 빗소리가 들려 가방에서 우산을 꺼냈습니다. 집으로 돌아가는 길에 내일 아침에 먹을 빵과 우유를 샀습니다. 가게 앞에서 만난 이웃이 방금 구운 빵이 맛있다고 알려 주었습니다. 날이 개면 다음 주에도 그 길을 걸어 볼 생각입니다.`
  };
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
