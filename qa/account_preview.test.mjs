// node --test qa/account_preview.test.mjs (Node 22+, Chromium and Playwright)
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {existsSync, globSync, readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {resolve} from 'node:path';
import {after, before, test} from 'node:test';
import {accountPreview} from './account_preview.mjs';

const require = createRequire(import.meta.url);
const {chromium} = (() => {
  try { return require('playwright'); }
  catch {
    const driver = process.platform === 'win32' ? '.venv/Lib/site-packages/playwright/driver/package'
      : globSync('.venv/lib/python*/site-packages/playwright/driver/package')[0];
    return require(resolve(driver));
  }
})();
const shell = globSync(homedir()+'/Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-*/chrome-headless-shell');
let browser;
before(async () => {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    (existsSync(chromium.executablePath()) ? undefined : shell.sort().at(-1));
  browser = await chromium.launch({executablePath});
});
after(async () => browser?.close());

// Every case uses its own in-memory accounts. Never touch the interactive preview.
async function open(t, hash = '#signup', width = 1280) {
  const tickets = new Map();
  const server = accountPreview({tickets}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin = 'http://127.0.0.1:'+server.address().port;
  const page = await browser.newPage({viewport:{width,height:820},hasTouch:width<600,reducedMotion:'reduce'});
  const errors = [], posts = [];
  t.after(async () => {
    await page.close();
    server.close();
    assert.deepEqual(errors,[]);
  });
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',request=>{
    if (request.method()==='POST') posts.push({path:new URL(request.url()).pathname,body:request.postDataJSON()});
  });
  await page.route('**/*',route=>{
    const request = route.request(), url = new URL(request.url());
    if (url.origin!==origin) {errors.push(url.origin); return route.abort();}
    return route.continue();
  });
  const go = hash=>page.goto(origin+'/'+hash);
  await go(hash);
  return {page,posts,go,tickets,$:s=>page.locator(s)};
}

for (const width of [320,390,1280]) test('login and signup share one dialog at '+width+'px',async t=>{
  const {page,$,go}=await open(t,'#login',width);
  const modal=$('#login-dialog');
  await $('#login-dialog #auth-id').waitFor();
  const dialogWidth=(await modal.boundingBox()).width;
  await modal.evaluate(d=>d.addEventListener('close',()=>d.dataset.closed='yes'));
  await modal.locator('a[href="#signup"]').click();
  await $('#login-dialog #auth-name').waitFor();
  assert.equal(await modal.getAttribute('aria-label'),'회원가입');
  assert.equal(await modal.getAttribute('data-closed'),null);
  assert.equal(await $('dialog[open]').count(),1);
  assert.ok(await $('#portal-view').isHidden());
  assert.equal((await modal.boundingBox()).width,dialogWidth);
  assert.ok(await modal.evaluate(d=>d.scrollWidth<=d.clientWidth));
  const motto=modal.locator('.brand-motto');
  assert.ok(await motto.isVisible());
  assert.equal(await motto.innerText(),'Find-Ai-Created-Text');
  const brand=modal.locator('.modal-brand');
  assert.equal(await brand.innerText(),'FactAI');
  const labelBox=await brand.boundingBox();
  assert.ok(labelBox.y+labelBox.height<=(await motto.boundingBox()).y);
  assert.equal(await modal.locator('.portal-auth-tabs [aria-current]').innerText(),'회원가입');
  await modal.locator('#auth-submit').scrollIntoViewIfNeeded();
  await modal.locator('a[href="#login"]').click();
  await $('#auth-name').waitFor({state:'detached'});
  assert.equal(await modal.getAttribute('data-closed'),null);
  assert.equal(await modal.evaluate(d=>d.scrollTop),0);
  await page.keyboard.press('Escape');
  await page.waitForURL('**/#editor');
  await go('#signup');
  await $('#login-dialog #auth-name').waitFor();
  await $('#login-close').click();
  await page.waitForURL('**/#editor');
  assert.ok(await modal.isHidden());
});

for (const width of [390,1280]) test('support omits privacy shortcuts and keeps the login and policy links at '+width+'px',async t=>{
  const {page,$}=await open(t,'#support',width);
  await $('#portal-view .portal-page-head').waitFor();
  assert.equal(await $('#portal-heading').innerText(),'고객 지원');
  await page.evaluate(()=>document.fonts.ready);
  const lead=await $('#portal-view .portal-lead').evaluate(el=>({
    lines:Math.round(el.getBoundingClientRect().height/parseFloat(getComputedStyle(el).lineHeight)),
    fits:el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().right<=window.innerWidth
  }));
  assert.ok(lead.fits);
  if(width===1280) assert.equal(lead.lines,1);
  assert.equal(await $('#portal-view .portal-page-head a').count(),0);
  assert.ok(await $('#portal-view a[href="#login"]').isVisible());
  const settings=$('footer a[href="#privacy"]');
  assert.ok(await settings.isHidden());
  assert.ok(await $('footer a[href="/privacy-policy.html"]').isVisible());
  assert.ok(await $('footer a[href="/terms.html"]').isVisible());
  await page.goto(new URL('#help',page.url()).href);
  assert.equal(await settings.count(),0);
});

async function supportPreview(t,{agreed=true,delay=false}={}) {
  const view=await open(t,'#login',390);
  const {page,$}=view;
  let release;
  const gate=delay && new Promise(resolve=>{release=resolve;});
  await page.route('**/__/firebase/*/firebase-app-compat.js',r=>r.fulfill({contentType:'application/javascript',body:
    '('+function(){
      const user={uid:'social',email:'unrelated@example.test',getIdToken:async()=>'fixture'};
      window.firebase={apps:[{}],auth:()=>({currentUser:user,onAuthStateChanged:fn=>fn(user)})};
    }.toString()+')()'}));
  await page.route('**/api/session',r=>{
    agreed=r.request().postDataJSON()?.social_email_agreed ?? agreed;
    return r.fulfill({json:{uid:'social',role:'member',status:'active',sign_in_provider:'naver',
      social_email:{available:true,agreed},display_name:'회원',plan_code:'free'}});
  });
  await page.route('**/api/support/reply-email',async r=>{
    if(gate) await gate;
    return r.fulfill({json:{contact_email:agreed?'member@naver.com':null}});
  });
  await page.route('**/api/support/tickets',r=>r.fulfill({json:r.request().method()==='GET'?
    {tickets:[]}:{...r.request().postDataJSON(),id:'sample',status:'open',created_at:'2026-12-01'}}));
  await page.goto(new URL('/#support',page.url()).href);
  const input=$('#ticket-email');
  await input.waitFor();
  return {...view,input,release};
}

test('social reply email prefills and resets after a one-ticket edit',async t=>{
  const {page,$,posts,input}=await supportPreview(t);
  await page.waitForFunction(()=>document.querySelector('#ticket-email')?.value==='member@naver.com');
  assert.ok(await page.getByText('SNS 이메일 사용').isHidden());
  await input.fill('reply@example.test');
  await $('#ticket-subject').fill('문의');
  await $('#ticket-message').fill('테스트 문의');
  await page.getByRole('button',{name:'문의 접수',exact:true}).click();
  await page.getByText('연락 이메일 · reply@example.test').waitFor();
  assert.equal(posts.find(r=>r.path==='/api/support/tickets').body.contact_email,'reply@example.test');
  assert.equal(await input.inputValue(),'member@naver.com');
});

test('social reply email waits for consent and preserves the draft',async t=>{
  const {page,$,input}=await supportPreview(t,{agreed:false});
  assert.equal(await input.inputValue(),'');
  await $('#ticket-subject').fill('작성 중인 제목');
  await page.getByRole('button',{name:'SNS 이메일 사용'}).click();
  await page.getByRole('button',{name:'동의하고 저장'}).click();
  await page.waitForFunction(()=>document.querySelector('#ticket-email')?.value==='member@naver.com');
  assert.equal(await $('#ticket-subject').inputValue(),'작성 중인 제목');
});

test('social reply email opt-in keeps a My Page inquiry intact',async t=>{
  const {page,$}=await supportPreview(t,{agreed:false});
  await $('#account-link').click();
  await $('#account-tab-support').click();
  await $('#account-support').getByText('1:1 문의',{exact:true}).click();
  await $('#account-inquiry-message').fill('답변 기다립니다.');
  await $('#account-inquiry').getByRole('button',{name:'SNS 이메일 사용'}).click();
  await page.getByRole('button',{name:'동의하고 저장'}).click();
  await page.waitForFunction(()=>document.querySelector('#account-inquiry-email')?.value==='member@naver.com');
  assert.equal(await $('#account-inquiry-message').inputValue(),'답변 기다립니다.');
});

test('social reply email lookup never replaces manual input',async t=>{
  const {page,input,release}=await supportPreview(t,{delay:true});
  await input.fill('typed@example.test');
  const done=page.waitForResponse('**/api/support/reply-email');
  release();
  await (await done).finished();
  assert.equal(await input.inputValue(),'typed@example.test');
});

test('workspace, about and help omit links to model details',async t=>{
  const {$,go}=await open(t,'#about');
  await $('#portal-view a[href="#help"]').waitFor();
  assert.equal(await $('a[href$="#models" i]').count(),0);
  await go('#help');
  await $('#portal-view a[href="#support"]').waitFor();
  assert.equal(await $('a[href$="#models" i]').count(),0);
});

test('both privacy views keep the amendment notice on site',async t=>{
  const {page,$}=await open(t,'#privacy');
  for (const path of ['#privacy','/privacy-policy.html']) {
    if (path.startsWith('/')) await page.goto(new URL(path,page.url()).href);
    const notice=$('#article-16 + p + p');
    await notice.waitFor();
    assert.match(await notice.textContent(),/이번 변경/);
    assert.equal(await notice.locator('a').count(),0);
    assert.equal(await $('a[href*="github.com"]').count(),0);
  }
});

test('signup accepts a manually typed address without autofill or domain controls',async t=>{
  const {$} = await open(t);
  const email = $('#auth-email');
  await email.pressSequentially('writer+one@');
  assert.equal(await $('input[type=email]').count(),1);
  assert.equal(await email.getAttribute('autocomplete'),'off');
  assert.equal(await email.getAttribute('list'),null);
  assert.equal(await $('.portal-field:has(#auth-email) :is(button,select,datalist)').count(),0);
  await email.pressSequentially('my.example.test');
  await email.press('Tab');
  assert.ok(await $('#auth-password:focus').isVisible());
  assert.equal(await email.inputValue(),'writer+one@my.example.test');
  assert.equal(await $('#auth-email-error').textContent(),'');
});

test('invalid email feedback clears immediately after correction',async t=>{
  const {$} = await open(t);
  for (const value of ['writer','a@@gmail.com','w..w@naver.com','@naver.com','writer@invalid','a@b.c.']) {
    await $('#auth-email').fill(value);
    assert.match(await $('#auth-email-error').textContent(),/이메일 형식/);
    assert.equal(await $('#auth-email').getAttribute('aria-invalid'),'true');
  }
  await $('#auth-email').fill('writer@domain.test');
  assert.equal(await $('#auth-email').getAttribute('aria-invalid'),null);
});

test('mobile typo hint never changes the address or adds action buttons',async t=>{
  const {page,$} = await open(t,'#signup',320);
  for (const width of [320,390]) {
    await page.setViewportSize({width,height:820});
    await $('#auth-email').fill('writer@');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.equal(await $('.portal-field:has(#auth-email) button').count(),0);
    await $('#auth-email').fill('writer@gmial.com');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.equal(await $('#auth-email').inputValue(),'writer@gmial.com');
    assert.match(await $('#auth-email-hint').textContent(),/gmail\.com/);
    assert.equal(await $('.portal-field:has(#auth-email) button').count(),0);
    await $('#auth-email').fill('writer@gmail.com');
    assert.ok(await $('#auth-email-hint').isHidden());
  }
});

test('ID and password recovery also require manual email entry',async t=>{
  const {$,go} = await open(t,'#login?find=id');
  for (const kind of ['id','password']) {
    if (kind==='password') await go('#login?find=password');
    const email = $('#recovery-email');
    await email.fill('writer@');
    assert.equal(await email.getAttribute('autocomplete'),'off');
    assert.equal(await $('.portal-field:has(#recovery-email) :is(button,select,datalist)').count(),0);
    await email.fill('writer@gmial.com');
    await email.blur();
    assert.equal(await email.inputValue(),'writer@gmial.com');
    assert.match(await $('#recovery-email-hint').textContent(),/gmail\.com/);
    assert.equal(await $('.portal-field:has(#recovery-email) button').count(),0);
  }
});

async function fillSignup($,id) {
  await $('#auth-name').fill('테스트 회원');
  await $('#auth-id').fill(id);
  await $('#auth-password').fill('local-example-123');
  await $('#auth-confirm-password').fill('local-example-123');
  await $('[name=age_15_or_older]').check();
  await $('[name=terms_agreed]').check();
}

test('keep original address, sign up with only required consent, then check duplicate',async t=>{
  const {page,$,posts} = await open(t);
  await fillSignup($,'writer_test');
  await $('#auth-submit').click();
  assert.match(await $('#auth-email-error').textContent(),/입력/);
  assert.ok(!posts.some(r=>r.path==='/__local/register'));
  await $('#auth-email').fill('writer@gmial.com');
  await $('#auth-email').blur();
  assert.equal(await $('#auth-email').inputValue(),'writer@gmial.com');
  await $('#auth-submit').click();
  await page.waitForURL('**/#editor');
  assert.equal(posts.find(r=>r.path==='/api/session').body.contact_email,'writer@gmial.com');
  assert.equal(await page.evaluate(()=>window.HWTAuth.profile.email_verified),false);
  await page.reload();
  await page.goto(new URL('/pages/signup/#signup',page.url()).href);
  await $('#auth-id').fill('WRITER_TEST');
  await $('#auth-id-status[data-state=taken]').waitFor();
  assert.match(await $('#auth-id-status').textContent(),/이미 사용/);
  assert.equal(posts.filter(r=>r.path==='/__local/register').length,1);
});

for (const width of [1280,390]) test('signup ID rejects typed and pasted whitespace at '+width+'px',async t=>{
  const {page,$,posts} = await open(t,'#signup',width);
  const id=$('#auth-id'), status=$('#auth-id-status');
  async function blocked(expected) {
    assert.equal(await id.inputValue(),expected);
    assert.equal(await status.innerText(),'아이디에 공백을 사용할 수 없습니다.');
    assert.equal(await id.getAttribute('aria-invalid'),'true');
    assert.ok((await status.boundingBox()).y >= (await id.boundingBox()).y + (await id.boundingBox()).height);
  }
  await id.press('Space');
  await blocked('');
  await fillSignup($,'valid_id');
  await $('#auth-email').fill('valid@example.test');
  await $('#auth-id-status[data-state=available]').waitFor();
  await id.press('Home');
  await id.press('ArrowRight');
  await id.press('Space');
  await blocked('valid_id');
  await id.press('End');
  await id.press('Space');
  await blocked('valid_id');
  for (const text of [' otherid','other id','otherid ','a\tb','a\nb','a\u00a0b','a\u3000b','a'.repeat(20)+' ']) {
    await id.selectText();
    const allowed=await id.evaluate((input,text)=>{
      const data=new DataTransfer();
      data.setData('text/plain',text);
      return input.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,cancelable:true}));
    },text);
    assert.equal(allowed,false);
    await blocked('valid_id');
  }
  await id.evaluate(input=>{
    input.value='bad id';
    input.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await $('#auth-submit').click();
  await blocked('valid_id');
  assert.ok(!posts.some(r=>r.path==='/__local/register'));
  await id.fill('sampleuser');
  await $('#auth-id-status[data-state=taken]').waitFor();
  await id.fill('fixed_id');
  await $('#auth-id-status[data-state=available]').waitFor();
  assert.equal(await id.getAttribute('aria-invalid'),null);
  await $('#auth-submit').click();
  await page.waitForURL('**/#editor');
});

test('signup ID whitespace warning survives a delayed duplicate check',async t=>{
  const {page,$}=await open(t);
  const path='**/api/auth/id-availability', held=Promise.withResolvers();
  await page.route(path,async route=>{
    await held.promise;
    await route.fulfill({json:{available:false}});
  });
  const started=page.waitForRequest(path);
  await $('#auth-id').fill('sampleuser');
  await started;
  const aborted=page.waitForEvent('requestfailed',req=>req.url().endsWith('/id-availability'));
  await $('#auth-id').press('Space');
  held.resolve();
  await aborted;
  await $('#auth-id').blur();
  assert.equal(await $('#auth-id-status').innerText(),'아이디에 공백을 사용할 수 없습니다.');
});

test('delayed result cannot overwrite a newer ID and invalid IDs are not sent',async t=>{
  const {page,$,posts} = await open(t);
  const path = '/api/auth/id-availability';
  const held = Promise.withResolvers();
  await page.route('**'+path,async route=>{
    if (route.request().postDataJSON().username!=='sampleuser') return route.fallback();
    await held.promise;
    await route.fulfill({json:{available:false}});
  });
  await $('#auth-id').fill('9');
  await $('#auth-id-status[data-state=invalid]').waitFor();
  const started = page.waitForRequest('**'+path);
  await $('#auth-id').fill('sampleuser');
  await started;
  await $('#auth-id').fill('another');
  await $('#auth-id-status[data-state=available]').waitFor();
  held.resolve();
  await $('#auth-id').blur();
  assert.deepEqual(posts.filter(r=>r.path===path).map(r=>r.body),[{username:'sampleuser'},{username:'another'}]);
  assert.match(await $('#auth-id-status').textContent(),/사용할 수 있는/);
});

test('availability failure or duplicate prevents creation',async t=>{
  const {page,$,posts} = await open(t);
  await fillSignup($,'sampleuser');
  await $('#auth-email').fill('other@example.test');
  await $('#auth-id-status[data-state=taken]').waitFor();
  await $('#auth-submit').click();
  await page.route('**/api/auth/id-availability',route=>route.fulfill({status:503,json:{}}));
  await $('#auth-id').fill('otheruser');
  await $('#auth-id-status[data-state=error]').waitFor();
  await $('#auth-submit').click();
  await $('#auth-id-status[data-state=error]').waitFor();
  assert.ok(!posts.some(r=>r.path==='/__local/register'));
});

const rejoinMessage='2027년 1월 7일 14:30:42부터 다시 가입할 수 있습니다. (한국 시간)';
const held=route=>route.fulfill({status:409,headers:{'X-Signup-Conflict':'rejoin'},json:{detail:rejoinMessage}});
for (const width of [1280,390]) test('withdrawn ID or email shows the server deadline at '+width+'px',async t=>{
  const {page,$,posts}=await open(t,'#signup',width);
  await page.route('**/api/auth/id-availability',held);
  await page.route('**/api/auth/email-availability',held);
  await fillSignup($,'recentuser');
  await $('#auth-email').fill('recent@example.test');
  for (const field of ['id','email']) {
    const status=$('#auth-'+field+'-status[data-state=invalid]');
    await status.waitFor();
    assert.equal(await status.innerText(),rejoinMessage);
    assert.ok(await status.evaluate(e=>e.scrollWidth<=e.clientWidth));
  }
  await $('#auth-submit').click();
  assert.ok(!posts.some(r=>r.path==='/__local/register'));
});

test('final signup conflict shows the deadline and releases the provisional account',async t=>{
  const {page,$,posts}=await open(t);
  await page.route('**/api/session',held);
  await fillSignup($,'recentuser');
  await $('#auth-email').fill('recent@example.test');
  await $('#auth-submit').click();
  await $('#auth-error:not(:empty)').waitFor();
  assert.equal(await $('#auth-error').innerText(),rejoinMessage);
  assert.equal(posts.filter(r=>r.path==='/__local/discard').length,1);
});

for (const width of [1280,390]) test('withdrawal shows the deadline and cancels without deletion at '+width+'px',async t=>{
  const {page,$,go}=await open(t,'#signup',width);
  const deletes=[];
  page.on('request',r=>{if(r.method()==='DELETE')deletes.push(r.url());});
  await fillSignup($,'leave_test');
  await $('#auth-email').fill('leave@example.test');
  await $('#auth-submit').click();
  await page.waitForURL('**/#editor');
  await go('#account');
  await $('#account-tab-security').click();
  await page.clock.setFixedTime(new Date('2026-12-30T16:20:00Z'));
  await page.getByRole('button',{name:'회원 탈퇴',exact:true}).click();
  const dialog=$('#portal-dialog');
  assert.match(await dialog.innerText(),/복구할 수 없습니다.*삭제되는 정보.*보관되는 이력.*탈퇴 후 7일이 지나면 다시 가입할 수 있습니다\..*2027년 1월 7일 01:20.*탈퇴하기/s);
  assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth));
  await dialog.getByRole('button',{name:'취소'}).click();
  await dialog.waitFor({state:'detached'});
  assert.ok(await $('#account-security').isVisible());
  assert.deepEqual(deletes,[]);
});

test('a registration conflict after a successful availability check keeps the form',async t=>{
  const {page,$} = await open(t);
  await fillSignup($,'late_conflict');
  await $('#auth-email').fill('writer@example.test');
  await $('#auth-id-status[data-state=available]').waitFor();
  await page.route('**/api/session',route=>route.fulfill({status:409,headers:{'X-Signup-Conflict':'username'},json:{}}));
  await $('#auth-submit').click();
  await $('#auth-id-status[data-state=taken]').waitFor();
  assert.equal(await $('#auth-email').inputValue(),'writer@example.test');
  assert.ok(await $('#auth-submit').isEnabled());
});

test('existing servers without account recovery keep the existing signup payload',async t=>{
  const {page,$,posts} = await open(t);
  await page.route('**/api/health',route=>route.fulfill({json:{accounts:'firebase',status:'ok'}}));
  await page.route('**/api/session',route=>route.fulfill({json:{uid:'fixture',username:'legacy',plan_code:'free'}}));
  await page.reload();
  await fillSignup($,'legacy');
  assert.equal(await $('#auth-email').count(),0);
  await $('#auth-submit').click();
  await page.waitForURL('**/#editor');
  assert.equal(posts.filter(r=>r.path.startsWith('/api/auth/')).length,0);
  assert.deepEqual(Object.keys(posts.find(r=>r.path==='/api/session').body).sort(),['display_name','signup_acknowledgement']);
});

async function lookup($,name='테스트 회원',email='sample@example.test') {
  await $('#recovery-name').fill(name);
  await $('#recovery-email').fill(email);
  await $('.auth-recovery button[type=submit]').click();
}

test('ID lookup shows only a masked hint on the site and returns to login',async t=>{
  const {page,$,posts} = await open(t,'#login');
  await $('a[href="#login?find=id"]').click();
  const response = page.waitForResponse('**/api/auth/recovery/id');
  await lookup($);
  await $('.recovery-done').waitFor();
  assert.deepEqual(await (await response).json(),{masked_username:'sam****'});
  assert.equal(await $('.recovery-result strong').innerText(),'sam****');
  assert.doesNotMatch(await $('.auth-recovery').innerText(),/sampleuser|sample@/);
  assert.deepEqual(posts,[{path:'/api/auth/recovery/id',body:{display_name:'테스트 회원',email:'sample@example.test'}}]);
  assert.equal(new URL(page.url()).hash,'#login?find=id');
  await $('.auth-recovery .modal-primary').click();
  await $('#auth-submit').waitFor();
});

test('missing or incorrect name and incorrect email cannot reveal an ID',async t=>{
  const {page,$,posts,tickets} = await open(t,'#login?find=id',320);
  await lookup($,'  ');
  assert.equal(posts.length,0);
  for (const [name,email] of [['다른 이름','sample@example.test'],['테스트 회원','none@example.test']]) {
    const response = page.waitForResponse('**/api/auth/recovery/id');
    await lookup($,name,email);
    assert.deepEqual(await (await response).json(),{masked_username:null});
    await page.getByText(/아이디를 확인할 수 없어요/).waitFor();
    assert.equal(await $('.recovery-result').count(),0);
  }
  await $('a[href="#login?inquiry=id"]').click();
  await $('#inquiry-message').waitFor();
  assert.equal(await $('#recovery-id').count(),0);
  await $('#recovery-email').fill('reply@example.test');
  await $('.auth-recovery button[type=submit]').click();
  await $('.recovery-done').waitFor();
  const ticket = tickets.get(await $('.recovery-result strong').innerText());
  assert.equal(ticket.topic,'find_id');
  assert.equal(ticket.contact_email,'reply@example.test');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
});


for (const width of [1280,390]) test('signup keeps ID guidance and offers lookup on duplicate email at '+width+'px',async t=>{
  const {page,$,posts} = await open(t,'#signup',width);
  const help='영문 소문자, 숫자, 밑줄(_)을 사용해 4~20자로 입력해 주세요.';
  assert.equal(await $('#auth-id-help').innerText(),help);
  await fillSignup($,'sampleuser');
  await $('#auth-email').fill('Sample@example.test');
  await $('#auth-id-status[data-state=taken]').waitFor();
  assert.equal(await $('#auth-id-status').innerText(),'이미 사용 중인 아이디입니다.');
  assert.equal(await $('#auth-id-help').innerText(),help);
  await $('#auth-id').fill('another');
  await $('#auth-id-status[data-state=available]').waitFor();
  assert.equal(await $('#auth-id-help').innerText(),help);
  await $('#auth-email-status[data-state=taken]').waitFor();
  await $('#auth-submit').click();
  assert.ok(!posts.some(r=>r.path==='/__local/register'||r.path==='/api/auth/recovery/id'));
  assert.equal(await $('#auth-email-status a').innerText(),'아이디 찾기');
  await $('#auth-email-status a').click();
  assert.equal(await $('.recovery-result strong').innerText(),'sam****');
  assert.equal(new URL(page.url()).hash,'#login?find=id');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
});

test('duplicate email on a new account keeps lookup editable if name is wrong',async t=>{
  const {page,$,go,posts} = await open(t);
  await fillSignup($,'abc1');
  await $('#auth-email').fill('author@example.test');
  await $('#auth-submit').click();
  await page.waitForURL('**/#editor');
  await page.reload();
  await go('#signup');
  await fillSignup($,'abc2');
  await $('#auth-name').fill('다른 이름');
  await $('#auth-email').fill('Author@example.test');
  await $('#auth-email-status a').click();
  await page.getByText(/아이디를 확인할 수 없어요/).waitFor();
  assert.equal(await $('.recovery-result').count(),0);
  assert.equal(await $('#recovery-name').inputValue(),'다른 이름');
  assert.equal((await $('#recovery-email').inputValue()).toLowerCase(),'author@example.test');
  await $('#recovery-name').fill('테스트 회원');
  await $('.auth-recovery button[type=submit]').click();
  assert.equal(await $('.recovery-result strong').innerText(),'ab****');
  assert.equal(posts.filter(r=>r.path==='/__local/register').length,1);
});

test('duplicate email alone opens lookup without submitting an empty name',async t=>{
  const {$,posts}=await open(t);
  await $('#auth-email').fill('sample@example.test');
  await $('#auth-email-status a').click();
  assert.equal(await $('#recovery-name').inputValue(),'');
  assert.equal(await $('#recovery-email').inputValue(),'sample@example.test');
  assert.ok(!posts.some(r=>r.path==='/api/auth/recovery/id'));
});

test('email checks ignore stale results and prevent signup on failure',async t=>{
  const {page,$,posts}=await open(t);
  const path='**/api/auth/email-availability', held=Promise.withResolvers();
  await page.route(path,async route=>{
    const email=route.request().postDataJSON().contact_email;
    if (email==='fail@example.test') return route.fulfill({status:503,json:{}});
    if (email!=='sample@example.test') return route.fallback();
    await held.promise;
    await route.fulfill({json:{available:false}});
  });
  await fillSignup($,'writer123');
  const started=page.waitForRequest(path);
  await $('#auth-email').fill('sample@example.test');
  await started;
  await $('#auth-email').fill('another@example.test');
  await $('#auth-email-status[data-state=available]').waitFor();
  held.resolve();
  await $('#auth-email').blur();
  assert.equal(await $('#auth-email-status a').count(),0);
  await $('#auth-email').fill('fail@example.test');
  await $('#auth-submit').click();
  await $('#auth-email-status[data-state=error]').waitFor();
  assert.ok(!posts.some(r=>r.path==='/__local/register'));
});

for(const conflict of ['Firebase','session']) test('email conflict at '+conflict+' releases only a provisional login',async t=>{
  const {page,$,posts}=await open(t);
  await page.route('**/api/auth/email-availability',route=>route.fulfill({json:{available:true}}));
  if (conflict==='session') await page.route('**/api/session',r=>r.fulfill({
    status:409,headers:{'X-Signup-Conflict':'contact-email'},json:{}}),{times:1});
  await fillSignup($,'conflict123');
  await $('#auth-email').fill(conflict==='Firebase'?'sample@example.test':'reserved@example.test');
  await $('#auth-submit').click();
  await $('#auth-email-status[data-state=taken] a').waitFor();
  assert.equal(posts.filter(r=>r.path==='/__local/discard').length,conflict==='session'?1:0);
  await fillSignup($,'conflict123');
  await $('#auth-email').fill('new@example.test');
  await $('#auth-submit').click();
  await page.waitForURL('**/#editor');
});

test('unexpected unmasked response is never shown and throttling allows retry later', async t=>{
  const {page,$} = await open(t,'#login?find=id');
  await page.route('**/api/auth/recovery/id',route=>route.fulfill({json:{masked_username:'sampleuser'}}));
  await lookup($);
  await page.getByText(/요청을 처리하지 못했습니다/).waitFor();
  assert.doesNotMatch(await $('.auth-recovery').innerText(),/sampleuser/);
  await page.route('**/api/auth/recovery/id',route=>route.fulfill({status:429,json:{}}));
  await lookup($);
  await page.getByText(/시도가 많아/).waitFor();
  assert.ok(await $('.auth-recovery button[type=submit]').isEnabled());
});

test('account mismatch stays on the first screen without making a ticket', async t=>{
  const {page,$,tickets}=await open(t,'#login?reset=synthetic-only',320);
  await $('#recovery-id').waitFor();
  assert.equal(new URL(page.url()).hash,'#login?find=password');
  assert.equal(await $('#inquiry-message').count(),0);
  const submit=$('.auth-recovery button[type=submit]');
  assert.ok(await submit.isDisabled());
  await $('#recovery-id').fill('sampleuser');
  await $('#recovery-email').fill('another@example.test');
  await submit.click();
  await page.getByText(/가입 이메일이 일치하지/).waitFor();
  assert.equal(await $('#reset-new').count(),0);
  assert.equal(tickets.size,0);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
});

const invalidDisplayNames = ['김','  김  ','ㅁOㅈ','이ㄱ수','김ᅡ','가\u200b','A','😀',
  '123','김민1','김２민','김민!','홍@길동','A_B','Lee-Jin','김민😀','김\u200b민','김\t민'];

for (const width of [1280,390]) test('signup name blocks single letters, jamo, numbers and symbols at '+width+'px',async t=>{
  const {page,$,posts}=await open(t,'#signup',width);
  const name=$('#auth-name'), error=$('#auth-name-error');
  assert.equal(await error.isVisible(),false);
  await fillSignup($,'namecheck');
  await $('#auth-email').fill('namecheck@example.test');
  for (const value of invalidDisplayNames) {
    await name.fill(value);
    assert.equal(await error.textContent(),'이름을 올바르게 입력해 주세요.');
    assert.ok(await error.isVisible());
    assert.equal(await name.getAttribute('aria-invalid'),'true');
    await $('#auth-submit').click();
    assert.ok(await $('#auth-name:focus').isVisible());
  }
  assert.equal(posts.some(r=>r.path==='/__local/register'),false);
  for (const value of ['Li','Kim Min','Jose\u0301','김민','王小明']) {
    await name.fill(value);
    assert.equal(await error.isVisible(),false);
  }
  await name.evaluate(input=>{
    input.value='김ㅁ';
    input.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
  });
  assert.equal(await error.isVisible(),false);
  await name.dispatchEvent('compositionend');
  assert.ok(await error.isVisible());
  await name.fill('  김민  ');
  assert.equal(await error.isVisible(),false);
  assert.equal(await name.getAttribute('aria-invalid'),null);
  await $('#auth-submit').click();
  await page.waitForURL('**/#editor');
  assert.equal(posts.find(r=>r.path==='/api/session').body.display_name,'김민');
});

for (const width of [1280,390]) test('My Page name uses signup rules before saving at '+width+'px',async t=>{
  const {page,$,posts}=await open(t,'#signup',width);
  await fillSignup($,'renamecheck');
  await $('#auth-email').fill('renamecheck@example.test');
  await $('#auth-submit').click();
  await page.waitForURL('**/#editor');
  await page.route('**/api/account/profile',route=>route.fulfill({json:route.request().postDataJSON()}));
  const changes=()=>posts.filter(r=>r.path==='/api/account/profile').map(r=>r.body);
  await $('#account-link').click();
  await $('#account-tab-general').click();
  await $('#rename-account-open').click();
  const name=$('#rename-account'), error=$('#rename-account-error');
  assert.equal(await name.inputValue(),'테스트 회원');
  assert.equal(await error.isVisible(),false);
  for (const value of invalidDisplayNames) {
    await name.fill(value);
    assert.equal(await error.textContent(),'이름을 올바르게 입력해 주세요.');
    assert.ok(await error.isVisible());
    assert.equal(await name.getAttribute('aria-invalid'),'true');
    await $('#portal-dialog button[type=submit]').click();
    assert.ok(await $('#rename-account:focus').isVisible());
  }
  await name.clear();
  await name.press('Enter');
  assert.equal(await error.textContent(),'이름을 입력해 주세요.');
  assert.deepEqual(changes(),[]);
  assert.equal(await $('#account-name').textContent(),'테스트 회원');
  await name.fill('  김민  ');
  assert.equal(await error.isVisible(),false);
  assert.equal(await name.getAttribute('aria-invalid'),null);
  await name.press('Enter');
  await $('#portal-dialog').waitFor({state:'hidden'});
  assert.deepEqual(changes(),[{display_name:'김민'}]);
  assert.equal(await $('#account-name').textContent(),'김민');
});

for (const width of [1280,390]) test('signup channel choices and preferences after logout at '+width+'px',async t=>{
  const {page,$,go}=await open(t,'#signup',width);
  await fillSignup($,'channeltest');
  await $('#auth-email').fill('channeltest@example.test');
  assert.equal(await $('#signup-channels, [name^=channel_]').count(),0);
  assert.equal(await $('[name=advertising]').isChecked(),false);
  if (width===1280) await $('[name=marketing]').check();
  await $('[name=advertising]').check();
  assert.equal(await $('[name=marketing]').isChecked(),true);
  await $('#auth-submit').click();
  async function verify(selected) {
    await page.waitForURL('**/#editor');
    await $('#account-link').click();
    await $('#account-tab-marketing').click();
    await $('#advertising-channels').waitFor();
    assert.equal(await $('#account-marketing [name=marketing]').isChecked(),true);
    assert.deepEqual(await $('#advertising-channels input:checked').evaluateAll(inputs=>inputs.map(i=>i.name)),selected);
  }
  await verify(['email','sms','kakao','app_push']);
  await $('#advertising-channels [name=email]').uncheck();
  await $('#advertising-channels [name=app_push]').uncheck();
  await $('#account-marketing fieldset:not([aria-busy])').waitFor();
  if (width===390) await $('#account-dialog [aria-label="이전 화면"]').click();
  await $('#account-tab-security').click();
  await $('#logout-session').click();
  await $('#confirm-real-logout').click();
  await page.waitForURL('**/#editor');
  await go('#login');
  await $('#auth-id').fill('channeltest');
  await $('#auth-password').fill('local-example-123');
  await $('#auth-submit').click();
  await verify(['sms','kakao']);
  if (width===390) {
    const marketing = $('#account-marketing [name=marketing]');
    await marketing.uncheck();
    await $('#account-marketing fieldset:not([aria-busy])').waitFor();
    await $('#advertising-channels [name=email]').click();
    assert.equal(await $('#advertising-channels input:checked').count(),0);
  }
});

for (const width of [1280,390]) test('Firebase reset link and 180 second resend at '+width+'px',async t=>{
  const {page,$,posts,tickets}=await open(t,'#login?find=password',width);
  await page.clock.install();
  await $('#recovery-id').fill('sampleuser');
  await $('#recovery-email').fill('sample@example.test');
  await $('.auth-recovery button[type=submit]').click();
  const resend=$('#reset-resend');
  await resend.waitFor();
  assert.ok(await resend.isDisabled());
  assert.equal(await $('#reset-code,#reset-new,input[type=password]:visible').count(),0);
  assert.ok(await $('#login-dialog').evaluate(d=>d.scrollWidth<=d.clientWidth));
  await page.clock.fastForward(178000);
  assert.ok(await resend.isDisabled());
  await page.clock.fastForward(2500);
  assert.ok(await resend.isEnabled());
  const response=page.waitForResponse('**/api/auth/recovery/email-link');
  await resend.click();
  assert.ok((await (await response).json()).retry_after>0);
  assert.ok(await resend.isDisabled());
  assert.equal(tickets.size,0);
  assert.deepEqual(posts.filter(r=>r.path.includes('/recovery/')).map(r=>r.body),
    Array(2).fill({username:'sampleuser',email:'sample@example.test'}));
});

test('Firebase unavailable keeps password reset form open',async t=>{
  const {page,$}=await open(t,'#login?find=password');
  await page.route('**/api/auth/recovery/email-link',r=>r.fulfill({status:503,json:{}}));
  await $('#recovery-id').fill('sampleuser');
  await $('#recovery-email').fill('sample@example.test');
  await $('.auth-recovery button[type=submit]').click();
  await page.getByText(/메일을 보내지 못했습니다/).waitFor();
  assert.equal(await $('#reset-resend').count(),0);
  assert.ok(await $('.auth-recovery button[type=submit]').isEnabled());
});

test('legacy ID owner verifies a real address before linking',async t=>{
  const {page,$} = await open(t,'#login',390);
  await page.route('**/api/health',r=>r.fulfill({json:{status:'ok',accounts:'firebase',mode:'hosted_demo',account_recovery:true}}));
  await page.route('**/__/firebase/*/firebase-app-compat.js',r=>r.fulfill({contentType:'application/javascript',body:
    '('+function(){
      const user={uid:'fixture',email:'writer@id.factaiwrite.web.app',getIdToken:async()=>'fixture',
        async verifyBeforeUpdateEmail(address){window.verification=address;},async reauthenticateWithCredential(credential){
          if(credential!=='test-only')throw {code:'auth/wrong-password'};
        }};
      function auth(){return {currentUser:user,onAuthStateChanged:fn=>fn(user)};}
      auth.EmailAuthProvider={credential:(email,password)=>password};
      window.firebase={apps:[{}],auth};
    }.toString()+')()'}));
  await page.route('**/api/session',r=>r.fulfill({json:{uid:'fixture',display_name:'회원',username:'writer',role:'member',
    status:'active',authenticated:true,sign_in_provider:'password',has_recovery_email:true,reset_email_linked:false}}));
  await page.route('**/api/account/recovery-email/check',r=>r.fulfill({json:{available:true}}));
  await page.goto(new URL('/pages/account/#account',page.url()).href);
  await $('#account-tab-general').click();
  await page.getByRole('button',{name:'이메일 연결'}).click();
  await $('#account-recovery-email').fill('typed@example.test');
  await $('#recovery-current-password').fill('test-only');
  await $('#portal-dialog button[type=submit]').click();
  await $('#portal-dialog').waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.verification),'typed@example.test');
  assert.equal(await $('#issue-recovery').count(),0);
});

for (const width of [1280,390]) test('My Page keeps password change separate from recovery email and one-time code at '+width+'px',async t=>{
  const {page,$} = await open(t,'#login',width);
  await page.route('**/api/health',r=>r.fulfill({json:{status:'ok',accounts:'firebase',mode:'hosted_demo',account_recovery:true}}));
  await page.route('**/__/firebase/*/firebase-app-compat.js',r=>r.fulfill({contentType:'application/javascript',body:
    '('+function(){
      const user={uid:'fixture',email:'writer@id.factaiwrite.web.app',getIdToken:async()=>'fixture',
        async reauthenticateWithCredential(credential){
          if(credential!=='test-only')throw {code:'auth/wrong-password'};
        }};
      function auth(){return {currentUser:user,onAuthStateChanged:fn=>fn(user)};}
      auth.EmailAuthProvider={credential:(email,password)=>password};
      window.firebase={apps:[{}],auth};
    }.toString()+')()'}));
  await page.route('**/api/session',r=>r.fulfill({json:{uid:'fixture',display_name:'회원',username:'writer',role:'member',
    status:'active',authenticated:true,sign_in_provider:'password',has_recovery_email:false}}));
  const changes=[], issues=[];
  await page.route('**/api/account/recovery-code',r=>{
    issues.push([r.request().method(),r.request().postDataJSON()]);
    return r.fulfill({json:{code:'EXAMPLE-ONLY-DO-NOT-USE'}});
  });
  await page.route('**/api/account/recovery-email',r=>{
    changes.push([r.request().method(),r.request().postDataJSON()]);
    return r.fulfill({json:{has_recovery_email:true}});
  });
  await page.goto(new URL('/pages/account/#account',page.url()).href);
  await page.waitForFunction(()=>window.HWTAuth?.ready);
  assert.equal(await page.evaluate(()=>window.HWTAuth.profile?.uid),'fixture');
  await $('#account-tab-general').click();
  assert.match(await $('#account-general').textContent(),/계정 복구 이메일.*미등록/);
  assert.equal(await $('#issue-recovery').count(),0);
  await page.getByRole('button',{name:'이메일 등록'}).click();
  await $('#account-recovery-email').fill('typed@example.test');
  await $('#recovery-current-password').fill('wrong');
  await $('#portal-dialog button[type=submit]').click();
  await $('#portal-dialog .portal-form-error:not(:empty)').waitFor();
  assert.deepEqual(changes,[]);
  await $('#recovery-current-password').fill('test-only');
  await $('#portal-dialog button[type=submit]').click();
  await $('#portal-dialog').waitFor({state:'hidden'});
  await page.getByRole('button',{name:'이메일 변경'}).waitFor();
  assert.deepEqual(changes,[['PUT',{contact_email:'typed@example.test'}]]);
  await page.getByRole('button',{name:'이메일 변경'}).click();
  await $('#account-recovery-email').fill('updated@example.test');
  await $('#recovery-current-password').fill('test-only');
  await $('#portal-dialog button[type=submit]').click();
  await $('#portal-dialog').waitFor({state:'hidden'});
  assert.deepEqual(changes[1],['PUT',{contact_email:'updated@example.test'}]);
  if (width===390) await $('#account-dialog [aria-label="이전 화면"]').click();
  await $('#account-tab-security').click();
  const toggle = $('#account-security .account-password');
  const issue = $('#issue-recovery');
  assert.equal(await toggle.textContent(),'비밀번호 변경');
  assert.equal(await issue.textContent(),'복구 코드 발급');
  assert.equal(await $('#account-security').evaluate(el=>el.scrollWidth>el.clientWidth),false);
  const a=await toggle.boundingBox(), b=await issue.boundingBox();
  assert.ok(a.y+a.height<=b.y);
  await toggle.click();
  await $('#current-password').waitFor();
  await toggle.click();
  assert.ok(await $('#change-password-form').isHidden());
  await issue.click();
  await $('#issue-recovery-password').fill('wrong');
  await $('#portal-dialog button[type=submit]').click();
  await $('#portal-dialog .portal-form-error:not(:empty)').waitFor();
  assert.deepEqual(issues,[]);
  await $('#issue-recovery-password').fill('test-only');
  await $('#portal-dialog button[type=submit]').click();
  await $('.recovery-secret').waitFor();
  assert.deepEqual(issues,[['POST',{}]]);
  assert.equal(await $('.recovery-secret').textContent(),'EXAMPLE-ONLY-DO-NOT-USE');
  await $('#portal-dialog .portal-close').click();
  await $('.recovery-secret').waitFor({state:'detached'});
});

for (const width of [1280,390]) test('privacy shows optional analytics only in settings at '+width+'px',async t=>{
  const {page,$,go,posts}=await open(t,'#home',width);
  await page.route('**/api/health',r=>r.fulfill({json:{status:'ok',mode:'account_preview',accounts:'firebase',
    traffic_collection:true,traffic_version:1}}));
  await page.route('**/api/published-policies/*',r=>r.fulfill({json:{changes:[]}}));
  await page.route('**/api/traffic/events',r=>r.fulfill({json:{}}));
  await go('pages/privacy/#privacy');
  await $('.embedded-policy').waitFor();
  assert.equal(await $('#portal-view #traffic-notice').count(),0);
  const settings=page.getByRole('button',{name:'이용 통계 설정'});
  const check=$('#portal-dialog #traffic-consent input');
  await settings.click();
  await check.waitFor();
  assert.equal(await check.isChecked(),false);
  assert.doesNotMatch(await $('#portal-dialog').textContent(),/이 탭에서 이용 통계 제공에 동의합니다/);
  assert.equal(await $('#portal-dialog').evaluate(el=>el.scrollWidth>el.clientWidth),false);
  assert.equal(posts.filter(p=>p.path==='/api/traffic/events').length,0);
  const started=page.waitForRequest(r=>r.url().endsWith('/api/traffic/events')&&r.postDataJSON().kind==='page_view');
  await check.check();
  await started;
  await page.keyboard.press('Escape');
  await $('#portal-dialog').waitFor({state:'detached'});
  await settings.click();
  assert.ok(await check.isChecked());
  await check.uncheck();
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('factaiwrite.traffic.v1')),null);
  await $('#portal-dialog .portal-close').click();
  await $('#portal-dialog').waitFor({state:'detached'});
  assert.equal(await $('#portal-view #traffic-notice').count(),0);
});

async function pricingPreview(t, {guest=false, width=1080, payments='live'}={}) {
  const view=await open(t,'#login',width);
  const {page,$}=view;
  const pack=JSON.parse(readFileSync(new URL('../scripts/review20.json',import.meta.url),'utf8'));
  const plans=[{code:'plus',name:'Plus',description:'월간 플랜',limits:{monthlyReviews:300,monthlyChars:1500000,maxCharsPerReview:12345},
    prices:{monthly:9900,yearly:94800},currency:'KRW',example:false},{...pack,code:'review20'}];
  await page.route('**/api/health',r=>r.fulfill({json:{status:'ok',accounts:'firebase',beta_free:true,payments}}));
  await page.route(guest ? '**/api/plans' : '**/api/account/plans',r=>r.fulfill({json:{plans}}));
  if (!guest) {
    await page.route('**/__/firebase/*/firebase-app-compat.js',r=>r.fulfill({contentType:'application/javascript',body:
      '('+function(){
        const user={uid:'fixture',getIdToken:async()=>'fixture'};
        window.firebase={apps:[{}],auth:()=>({currentUser:user,onAuthStateChanged:fn=>fn(user)})};
      }.toString()+')()'}));
    await page.route('**/api/session',r=>r.fulfill({json:{uid:'fixture',display_name:'회원',username:'writer',
      role:'member',status:'active',plan_code:'plus',sign_in_provider:'password'}}));
  }
  await page.goto(new URL('/pages/pricing/#pricing',page.url()).href);
  await $('.review-pack').waitFor();
  return view;
}

test('20-review pack fits small screens, sends guests to login and keeps the period options for Plus',async t=>{
  const {page,$,posts}=await pricingPreview(t,{guest:true,width:320});
  assert.equal(await $('#portal-heading').innerText(),'요금제');
  assert.ok((await $('.portal-page-head').innerText()).includes('더 자연스러운 문장, 더 완성도 높은 글쓰기. FactAI와 함께하세요.'));
  assert.equal(await $('.portal-page-head a[href="#usage"]').count(),0);
  assert.match(await $('.pack-cost').innerText(),/5,000원[\s\S]*회당 250원/);
  assert.match(await $('.review-pack').innerText(),/무료 베타 중에는 차감하지 않아요/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
  assert.match(await $('.portal-plan-grid').innerText(),/1개월.*9,900/);
  assert.match(await $('.portal-plan-grid').innerText(),/1회 최대 12,345자/);
  await $('.review-pack button').click();
  await $('#auth-id').waitFor();
  assert.equal(posts.some(p=>p.path==='/api/payments/orders'),false);
});

test('pack checkout requires consent, reconfirms price changes and opens only the one-time order',async t=>{
  const {page,$}=await pricingPreview(t);
  const orders=[];
  await page.route('**/api/payments/orders',r=>{
    orders.push(r.request().postDataJSON());
    if (orders.length===1) return r.fulfill({status:409,json:{code:'price_changed',amount:5400,detail:'가격 변경'}});
    return r.fulfill({json:{order_id:'pack_001',plan_code:'review20',kind:'review_pack',units:20,mode:'one_time',
      cycle:'once',amount:5400,pg:{}}});
  });
  await page.evaluate(()=>{window.launchPayment=(order,close)=>{window.openedOrder=order.order_id;close();};});
  await $('.review-pack button').click();
  const check=$('#portal-dialog input[type=checkbox]'),submit=$('.payment-confirmation button.primary');
  assert.equal(await $('#portal-dialog select').count(),0);
  assert.equal(await check.count(),1);
  assert.ok(await submit.isDisabled());
  await check.check(); await submit.click();
  await page.getByText(/20회 · 회당 270원/).waitFor();
  assert.equal(await check.isChecked(),false);
  assert.ok(await submit.isDisabled());
  await check.check(); await submit.click();
  await page.waitForFunction(()=>window.openedOrder==='pack_001');
  assert.deepEqual(orders.map(({idempotency_key,...body})=>body),[5000,5400].map(expected_amount=>(
    {plan_code:'review20',cycle:'once',mode:'one_time',expected_amount})));
  assert.ok(orders[0].idempotency_key && orders[0].idempotency_key!==orders[1].idempotency_key);
});

test('web checkout stays closed when payments are disabled',async t=>{
  const {$,posts}=await pricingPreview(t,{payments:'off'});
  await $('.review-pack button').click();
  assert.match(await $('#portal-dialog').innerText(),/온라인 결제를 이용할 수 없습니다/);
  assert.equal(await $('.payment-confirmation').count(),0);
  assert.equal(posts.some(p=>p.path==='/api/payments/orders'),false);
});

test('result uses server approval and shows credits without a subscription period',async t=>{
  const {page,$}=await pricingPreview(t);
  let status='confirming';
  await page.route('**/api/payments/orders/pack_001',r=>r.fulfill({json:{name:'20회 횟수권',kind:'review_pack',
    status,units:20,amount:5000,currency:'KRW',start:null,end:null}}));
  await page.route('**/api/usage',r=>r.fulfill({json:{plan_code:'plus',period:'2026-12',reset_at:'2027-01-01',
    limits_enforced:true,limits:{monthlyReviews:300,monthlyChars:1500000,maxCharsPerReview:20000},
    review_count:301,chars:2000,credit_reviews:1,credit_chars:200,reserved_count:0,review_credits:19}}));
  await page.goto(new URL('/pages/billing/#billing?payment=pack_001&result=paid',page.url()).href);
  await page.getByText('결제 확인 중',{exact:true}).waitFor();
  assert.equal(await $('.member-page .portal-card h2').innerText(),'결제 확인 중');
  assert.equal(await $('.member-page .portal-card .portal-summary').count(),0);
  status='paid';
  await page.getByRole('button',{name:'주문 상태 다시 확인'}).click();
  await page.getByText('AI 교정 충전',{exact:true}).waitFor();
  assert.doesNotMatch(await $('.member-page .portal-card').innerText(),/null|예상 이용 기간/);
  await page.getByText('남은 횟수 확인').click();
  await page.getByText('19회',{exact:true}).waitFor();
  await page.goto(new URL('/pages/account/#account',page.url()).href);
  await $('#account-tab-general').click();
  await page.getByRole('button',{name:/이번 달 사용량/}).click();
  await page.getByText('AI 교정 횟수권',{exact:true}).waitFor();
  assert.match(await $('#account-dialog').innerText(),/사용 가능\s*19회\s*이번 달 사용\s*1회/);
});

async function openAdminInbox(page,$,rows) {
  const origin=new URL(page.url()).origin;
  const reads=[],writes=[];
  await page.route('**/*',async r=>{
    const req=r.request(),url=new URL(req.url()),path=url.pathname;
    if (url.origin!==origin) return r.fulfill({status:404});
    if (['/operations.html','/admin.js','/operations.js','/style.css','/workspace.js','/workspace.css','/member-directory.css','/member-directory.js'].includes(path))
      return r.fulfill({body:readFileSync('admin_starter/static'+path),contentType:
        path.endsWith('.js')?'application/javascript':path.endsWith('.css')?'text/css':'text/html; charset=utf-8'});
    if (path==='/__/firebase/init.json') return r.fulfill({json:{apiKey:'preview'}});
    if (path.includes('/__/firebase/')) return r.fulfill({contentType:'application/javascript',body:
      '('+function(){
        let listener;
        const user={email:'staff@example.test',getIdToken:async()=>'admin-fixture',
          getIdTokenResult:async()=>({claims:{role:'admin'}})};
        const auth={currentUser:null,async setPersistence(){},onAuthStateChanged(fn){listener=fn;fn(null);},
          async signInWithEmailAndPassword(){this.currentUser=user;listener(user);},
          async signOut(){this.currentUser=null;listener?.(null);}};
        window.firebase={initializeApp(){},auth:Object.assign(()=>auth,{Auth:{Persistence:{NONE:'none'}}})};
      }.toString()+')()'});
    if (path.startsWith('/api/admin/support/tickets')){
      if (req.headers().authorization!=='Bearer admin-fixture') return r.fulfill({status:403,json:{}});
      if(req.method()==='POST'){
        const ticket=rows.find(item=>item.id===path.split('/').at(-1));
        writes.push([path,req.postDataJSON()]);
        ticket.status=req.postDataJSON().status;
        return r.fulfill({json:ticket});
      }
      reads.push(url.search);
      const status=url.searchParams.get('status');
      return r.fulfill({json:{tickets:rows.filter(row=>!status || status===row.status)}});
    }
    return r.fulfill({json:{accounts:[]}});
  });
  await page.goto(origin+'/operations.html');
  await $('#login-id').fill('staff');
  await $('#login-password').fill('test-only');
  await $('#login-submit').click();
  if (await $('#nav-trigger').isVisible()) await $('#nav-trigger').click();
  await $('#ops-nav [data-page=support]').click();
  return {reads,writes};
}

test('admin inbox shows guest inquiries as text, requires confirmation and clears on logout',async t=>{
  const {page,$,tickets} = await open(t,'#login?inquiry=id',390);
  const message='<img src=x onerror=alert(1)> 비밀번호 재설정 요청';
  await $('#recovery-email').fill('guest@example.test');
  await $('#inquiry-message').fill(message);
  await $('.auth-recovery button[type=submit]').click();
  const id=await $('.recovery-result strong').innerText();
  const ticket={...tickets.get(id),id,guest:true,created_at:'2026-12-17T00:00:00Z'};
  const {reads,writes}=await openAdminInbox(page,$,[ticket]);
  await page.getByText('문의 목록 1건').waitFor();
  assert.match(await $('.ticket summary').innerText(),/비회원/);
  assert.match(await $('.ticket summary').innerText(),/guest@example.test/);
  assert.ok((await $('.ticket summary').innerText()).includes(message));
  assert.equal(await $('.ticket-controls select').inputValue(),'all');
  await $('.ticket-controls select').selectOption('open');
  await $('.ticket summary').click();
  assert.match(await $('.ticket').innerText(),/아이디 확인 문의/);
  assert.match(await $('.ticket').innerText(),/본인 확인 전/);
  assert.ok((await $('.ticket').innerText()).includes(message));
  assert.equal(await $('.ticket img').count(),0);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  page.once('dialog',d=>d.dismiss());
  await $('.ticket button').click();
  assert.equal(writes.length,0);
  page.once('dialog',d=>d.accept());
  await $('.ticket button').click();
  await page.getByText('해당하는 문의가 없습니다.').waitFor();
  assert.deepEqual(writes,[['/api/admin/support/tickets/'+id,{status:'closed'}]]);
  await $('.ticket-controls select').selectOption('closed');
  await $('.ticket summary').click();
  assert.doesNotMatch(await $('.ticket').innerText(),/guest@example/);
  assert.deepEqual(reads,['','?status=open','?status=open','?status=closed']);
  await $('#admin-logout').click();
  await $('#login-submit').waitFor();
  assert.equal(await $('.ticket').count(),0);
});

test('admin inbox shows active and withdrawn inquiries without expanding and clears completed details',async t=>{
  const {page,$}=await open(t,'#login',1280);
  const base={category:'other',status:'open',created_at:'2026-12-17T00:00:00Z'};
  const {writes}=await openAdminInbox(page,$,[
    {...base,id:'first',username:'member1',subject:'회원 문의',message:'내용 확인\n두 번째 줄',contact_email:'member@example.test'},
    {...base,id:'second',withdrawn:true,subject:'탈퇴 전 제목',message:'탈퇴 전 내용',contact_email:'left@example.test'},
    {...base,id:'third',subject:'간편 로그인',message:'A'.repeat(2000),contact_email:'a'.repeat(64)+'@example.test'},
    {...base,id:'last',withdrawn:true,status:'closed',subject:'삭제된 제목',message:'삭제된 본문',contact_email:'hidden@example.test'}
  ]);
  await page.getByText('문의 목록 4건').waitFor();
  const summaries=$('.ticket summary');
  assert.equal(await $('.ticket[open]').count(),0);
  assert.match(await summaries.nth(0).innerText(),/내용 확인\s+두 번째 줄.*회원.*member1.*member@example.test/s);
  assert.match(await summaries.nth(1).innerText(),/탈퇴 전 내용.*탈퇴 회원.*left@example.test/s);
  assert.doesNotMatch(await summaries.nth(3).innerText(),/삭제된|hidden@example/);
  for (const width of [1280,860,390,320]) {
    await page.setViewportSize({width,height:900});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
      [...document.querySelectorAll('.ticket-list,.ticket summary,.ticket-content,.ticket-sender')].every(el=>el.scrollWidth<=el.clientWidth+1)),String(width));
  }
  await summaries.nth(1).click();
  assert.equal(await $('.ticket[open] a').getAttribute('href'),'mailto:left@example.test');
  page.once('dialog',d=>d.accept());
  await $('.ticket[open] button').click();
  await page.getByText('문의 상태를 처리완료로 변경했습니다.').waitFor();
  assert.deepEqual(writes,[['/api/admin/support/tickets/second',{status:'closed'}]]);
  assert.doesNotMatch(await $('.ticket-list').innerText(),/탈퇴 전|left@example/);
  assert.equal(await $('.ticket[open] button,.ticket[open] a').count(),0);
});

test('published FAQs use the right section and keep admin text literal',async t=>{
  const {page,$,go}=await open(t,'#login');
  await page.route('**/api/faqs**',r=>{
    const home=new URL(r.request().url()).searchParams.get('section')==='home';
    return r.fulfill({json:{items:[{id:home?'home-3':'help-1',title:home?'홈 질문':'도움말 질문',body:'<b>답변</b>'}]}});
  });
  await go('#help');
  await $('.public-faq summary').filter({hasText:'도움말 질문'}).click({timeout:5000});
  assert.equal(await $('.public-faq details').count(),1);
  assert.equal(await $('.public-faq p').innerText(),'<b>답변</b>');
  await go('#home');
  await $('#fa-faq summary').filter({hasText:'홈 질문'}).click({timeout:5000});
  assert.equal(await $('#fa-faq details').count(),1);
  assert.equal(await $('#fa-faq details a').getAttribute('href'),'/privacy-policy.html#article-2');
});
