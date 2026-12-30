// Real portal rendering with an in-memory account and no external requests.
const {JSDOM} = require('jsdom');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname,'../web_starter/static',name),'utf8');
const tick = () => new Promise(resolve=>setImmediate(resolve));

async function run() {
  const {window:w} = new JSDOM(read('index.html'),{
    url:'https://factai.co.kr/pages/editor/',runScripts:'outside-only',pretendToBeVisual:true
  });
  const d=w.document, $=id=>d.getElementById(id);
  const goto=async link=>{
    const moved=new Promise(resolve=>w.addEventListener('hashchange',resolve,{once:true}));
    link.click();await moved;await tick();
  };
  const calls=[];
  const tickets=[];
  let resize;
  const media = {matches:false,addEventListener(type,fn){resize=fn;}};
  w.matchMedia=()=>media;
  const dismiss = async()=>{
    const moved=new Promise(resolve=>w.addEventListener('hashchange',resolve,{once:true}));
    d.querySelector('#account-dialog [aria-label="팝업 닫기"]').click();
    await moved; await tick();
  };
  let changed, signedOut=false, savedChoices;
  const auth=w.HWTAuth={
    ready:true,available:true,user:{uid:'fixture'},
    profile:{uid:'fixture',display_name:'테스트',username:'example',sign_in_provider:'password',plan_code:'free'},
    betaFree:true,paymentMode:'off',onChange(fn){changed=fn;},
    plans:async()=>[{name:'무료',code:'free',description:'테스트 요금제'}],
    async signOut(all){
      assert.equal(all,false);
      signedOut=true;auth.profile=auth.user=null;changed();
    },
    async refresh(){
      auth.profile.marketing_choices = savedChoices;
      changed();
    },
    async api(url,body,method){
      if(url==='/api/usage') return {review_count:2,chars:88};
      if(url==='/api/payments/subscription')return {name:'Plus',mode:'one_time',start:'2026-12-01',end:'2027-01-01'};
      if(url==='/api/payments/history?limit=20')return {data:[{name:'Plus',date:'2026-12-01',amount:1000,status:'paid'}],headers:{get:()=>null}};
      if(url==='/api/support/reply-email'){
        assert.equal(method,'GET');
        return {contact_email:'signup@example.test'};
      }
      if(url==='/api/support/tickets'){
        if(body){tickets.push({...body,id:'ticket123',created_at:'2026-12-01',status:'open'});return tickets[0];}
        return {tickets};
      }
      calls.push(url);
      if(url==='/api/account/marketing' && method==='PUT'){
        savedChoices={...body};
        return savedChoices;
      }
      throw new Error('Unexpected request '+url);
    }
  };
  w.scrollTo=w.HTMLElement.prototype.scrollIntoView=()=>{};
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
  w.fetch=async url=>{assert.equal(url,'/api/health');return {ok:false};};
  for(const file of ['seo.js','app.js','home/desk.js','portal.js'])w.eval(read(file));
  const el=d.createElement('style');
  el.textContent=['style.css','portal.css','home/desk.css','home/account.css'].map(read).join('\n');
  d.head.append(el);
  const visible=node=>w.getComputedStyle(node).display!=='none';
  await tick();
  assert.equal($('account-link').textContent,'마이페이지');
  assert.equal($('account-link').hash,'#account');
  assert.ok($('desk-nav').hidden);
  assert.ok(!visible(d.querySelector('.member-editor')) && !$('source').readOnly);
  assert.ok(!visible($('clear')) && $('clear').disabled && !visible(d.querySelector('.result-panel')));
  $('source').value='돌아와도 유지되는 글';
  $('source').dispatchEvent(new w.Event('input'));
  assert.ok(!visible($('clear')));
  // Back must dismiss a popup even on a direct Hosting URL with no fragment.
  const editorURL=w.location.href;
  await goto($('account-link'));
  assert.equal(w.location.href,new URL('#account',editorURL).href);
  assert.match(d.title,/마이페이지/);
  assert.equal(d.querySelector('meta[name=robots]').content,'noindex,nofollow');
  const returned=new Promise(resolve=>w.addEventListener('hashchange',resolve,{once:true}));
  w.history.back(); await returned; await tick();
  assert.equal(w.location.href,editorURL);
  assert.equal($('account-link').getAttribute('aria-expanded'),'false');
  assert.ok(!$('account-dialog') && !$('editor-view').hidden);
  assert.equal($('source').value,'돌아와도 유지되는 글');
  assert.match(d.title,/편집실/);
  $('desk-menu').click();
  assert.ok(!$('desk-nav').hidden);
  assert.deepEqual([...$('desk-nav').children].map(item=>item.textContent.trim()),['요금제','문의']);
  await goto(d.querySelector('#desk-nav a[href="#pricing"]'));
  assert.ok($('desk-nav').hidden);
  const pricingPath=w.location.pathname;
  assert.equal(d.querySelector('#portal-view a[href="#usage"]').textContent,'사용량');
  await goto($('account-link'));
  assert.ok($('account-dialog').open && $('account-dialog').contains($('account-name')));
  assert.equal($('account-link').getAttribute('aria-expanded'),'true');
  assert.equal($('account-link').getAttribute('aria-controls'),'account-dialog');
  assert.equal($('portal-view').dataset.page,'pricing');
  assert.equal(w.location.pathname,pricingPath);
  assert.equal($('account-name').textContent,'테스트');
  assert.equal($('account-email').textContent,'아이디 example');
  assert.equal($('account-title').textContent,'설정');
  assert.deepEqual([...d.querySelectorAll('.account-tab')].map(b=>b.textContent),
    ['일반','구독','결제','알림','개인정보','계정','고객센터']);
  assert.match($('account-general').textContent,/분석 2회 · 88자/);
  assert.ok(!$('account-general').hidden && $('account-privacy').hidden);
  $('account-tab-plan').click();
  assert.ok(!$('account-plan').hidden && $('account-general').hidden);
  assert.equal($('account-plan').querySelector('a').hash,'#pricing');
  d.querySelector('#account-dialog [aria-label="이전 화면"]').click();
  assert.ok(!$('account-general').hidden);
  $('rename-account-open').focus();
  $('rename-account-open').click();
  assert.equal($('rename-account').value,'테스트');
  $('portal-dialog').close();
  assert.ok($('account-dialog').open && d.activeElement === $('rename-account-open'));
  await dismiss();
  assert.equal(w.location.hash,'#pricing');
  assert.ok(!$('account-dialog') && d.activeElement === $('account-link'));
  await goto(d.querySelector('.member-editor'));
  auth.accountRecovery = true;
  auth.profile.has_recovery_email = true;
  await goto($('account-link'));
  assert.match($('account-general').textContent,/계정 복구 이메일.*등록 완료.*이메일 변경/);
  assert.ok(!$('editor-view').hidden && $('portal-view').hidden);
  assert.equal($('source').value,'돌아와도 유지되는 글');
  $('account-tab-security').click();
  const togglePassword = d.querySelector('.account-password');
  assert.equal(togglePassword.textContent,'비밀번호 변경');
  assert.equal(togglePassword.closest('.portal-card').querySelector('h2').textContent,'로그인 방식');
  assert.equal($('issue-recovery').textContent,'복구 코드 발급');
  assert.equal($('issue-recovery').closest('.portal-card').querySelector('h2').textContent,'계정 복구');
  assert.ok($('change-password-form').hidden);
  togglePassword.click();
  assert.equal(togglePassword.getAttribute('aria-expanded'),'true');
  assert.equal(d.activeElement,$('current-password'));
  $('current-password').value='synthetic';
  togglePassword.click();
  assert.ok($('change-password-form').hidden);
  assert.equal($('current-password').value,'');
  assert.equal($('consent-document_storage'),null);
  assert.equal($('logout-everywhere'),null);
  assert.doesNotMatch($('account-security').textContent,/모든 기기에서 로그아웃/);
  assert.doesNotMatch($('account-security').textContent,/작업 공간|문체 설정|내 문서|보관 문서|보관한 문서/);
  assert.equal($('account-security').querySelector('a[href="#settings"],a[href="#history"]'),null);
  assert.match($('account-security').textContent,/계정 삭제.*탈퇴 시 계정, 사용량.*동의·철회 이력은 유지합니다/);
  const leave = [...$('account-security').querySelectorAll('button')].find(b=>b.textContent==='회원 탈퇴');
  const now = w.Date.now;
  w.Date.now = () => Date.parse('2026-12-30T16:20:00Z');
  leave.click();
  w.Date.now = now;
  assert.ok($('leave-confirm') && $('leave-password'));
  assert.doesNotMatch($('portal-dialog').textContent,/문서/);
  assert.match($('portal-dialog').textContent,/복구할 수 없습니다/);
  assert.match($('portal-dialog').textContent,/삭제되는 정보.*보관되는 이력.*미처리 문의.*처리 완료/);
  assert.match($('leave-rejoin-date').textContent,/2027년 1월 7일 01:20/);
  assert.equal($('portal-dialog').querySelector('button[type=submit]').textContent,'탈퇴하기');
  assert.equal($('portal-dialog').querySelector('.leave-rejoin strong').textContent,'탈퇴 후 7일이 지나면 다시 가입할 수 있습니다.');
  [...$('portal-dialog').querySelectorAll('button')].find(b=>b.textContent==='취소').click();
  assert.equal($('portal-dialog'),null);
  assert.ok(!calls.includes('/api/account') && !$('account-security').hidden);
  assert.equal($('logout-session').textContent,'로그아웃');
  const logoutNotice='진행 중인 작업을 마무리한 후 로그아웃해 주세요.';
  assert.equal($('logout-session').closest('.portal-card').querySelector('p').textContent,logoutNotice);
  $('logout-session').click();
  assert.ok($('confirm-real-logout'));
  assert.equal($('portal-dialog-description').textContent,logoutNotice);
  $('portal-dialog').close();
  assert.equal(signedOut,false);
  assert.ok($('account-dialog').open);
  $('account-tab-billing').click();
  assert.ok($('account-security').hidden && !$('account-billing').hidden);
  assert.match($('account-billing').textContent,/결제 준비 중/);
  $('account-tab-marketing').click();
  const option=name=>d.querySelector('#account-marketing input[name="'+name+'"]');
  const channels=()=>[...$('advertising-channels').querySelectorAll('input')];
  assert.equal($('account-marketing').querySelector('button'),null);
  assert.equal(option('advertising'),null);
  assert.deepEqual(channels().map(item=>item.name),['email','sms','kakao','app_push']);
  option('sms').click();await tick();
  assert.ok(!option('sms').checked && !option('marketing').checked);
  assert.equal(calls.length,0);
  option('marketing').click();await tick();
  assert.ok(savedChoices.marketing && !savedChoices.advertising);
  option('email').click();option('app_push').click();await tick();
  assert.deepEqual(savedChoices,{version:'1.0',marketing:true,advertising:true,email:true,sms:false,kakao:false,app_push:true});
  assert.deepEqual(auth.profile.marketing_choices,savedChoices);
  const api=auth.api;
  auth.api=async()=>{throw new Error('offline');};
  option('sms').click();await tick();
  assert.ok(!option('sms').checked && option('email').checked);
  auth.api=api;
  option('email').click();option('app_push').click();await tick();
  assert.ok(savedChoices.marketing && !savedChoices.advertising && !savedChoices.email && !savedChoices.app_push);
  auth.profile.marketing_choices={version:'1.0',marketing:true,email:false,sms:true,kakao:false};
  changed();await tick();
  assert.ok(option('sms').checked && !option('app_push').checked);
  option('marketing').click();
  assert.ok(channels().every(channel=>!channel.disabled && !channel.checked));
  $('account-tab-privacy').click();await tick();
  const checkPrivacy=()=>{
    const panel=$('account-privacy');
    assert.ok(!panel.hidden);
    assert.doesNotMatch(panel.textContent,/계정 동의 관리|문서 보관|편집 선택 통계 제공|개인정보 삭제 요청|삭제할 개인정보의 범위/);
    assert.doesNotMatch(panel.textContent,/약관 및 동의|마케팅 및 광고 수신 동의/);
    assert.equal($('account-deletion'),null);
    assert.deepEqual([...panel.querySelectorAll('a')].map(a=>a.pathname),
      ['/privacy-policy.html','/terms.html','/notices/signup.html']);
    assert.deepEqual([...panel.querySelectorAll('h3')].map(h=>h.textContent),['개인정보 관리']);
    assert.equal(panel.querySelector('button.account-jump'),null);
  };
  checkPrivacy();
  $('account-tab-marketing').click();
  assert.ok(!$('account-marketing').hidden);
  $('account-tab-security').click();
  $('account-tab-privacy').click();await tick();
  checkPrivacy();
  assert.deepEqual(calls,Array(6).fill('/api/account/marketing'));
  assert.ok(!savedChoices.marketing && !savedChoices.sms && !savedChoices.advertising);
  await dismiss();
  await goto(d.querySelector('#workspace-nav a[href="#settings"]'));
  assert.equal($('account-dialog'),null);
  assert.deepEqual([...$('pref-genre').options].map(o=>o.textContent),['일반 문서','블로그','이력서','업무 문서']);
  await goto(d.querySelector('.member-editor'));
  assert.ok(!$('editor-view').hidden && $('portal-view').hidden);
  assert.equal($('source').value,'돌아와도 유지되는 글');
  media.matches=true;
  await goto($('account-link'));
  const menu=d.querySelector('.account-nav'), content=d.querySelector('.account-content');
  assert.ok(!menu.hidden && content.hidden && $('account-title').textContent==='마이페이지');
  $('account-tab-privacy').click();
  checkPrivacy();
  d.querySelector('#account-dialog [aria-label="이전 화면"]').click();
  assert.ok(!menu.hidden && content.hidden);
  $('account-tab-general').click();
  assert.ok(menu.hidden && !content.hidden && !$('account-general').hidden);
  d.querySelector('#account-dialog [aria-label="이전 화면"]').click();
  assert.ok(!menu.hidden && content.hidden);
  media.matches=false;resize();
  assert.ok(!menu.hidden && !content.hidden && !$('account-general').hidden);
  $('account-tab-support').click();
  $('account-support').querySelectorAll('button')[1].click();await tick();
  $('account-inquiry-subject').value='테스트 문의';
  $('account-inquiry-message').value='로컬 입력';
  const send=$('account-inquiry').querySelector('button[type=submit]');
  const reply=$('account-inquiry-email'), replyError=$('account-inquiry-email-error');
  assert.equal(reply.value,'signup@example.test');
  assert.equal(reply.labels[0].textContent,'답변 받을 이메일 (필수)');
  reply.value='';
  send.click();await tick();assert.equal(tickets.length,0);
  assert.match(replyError.textContent,/입력해 주세요/);
  reply.value='wrong@domain';
  send.click();await tick();assert.equal(tickets.length,0);
  assert.match(replyError.textContent,/형식/);
  reply.value='writer@example.test';
  send.click();await tick();
  assert.equal(tickets[0].contact_email,'writer@example.test');
  assert.match($('account-tickets').textContent,/미처리/);
  assert.match($('account-tickets').textContent,/writer@example.test/);
  assert.equal($('account-tickets').querySelectorAll('.ticket-detail').length,1);
  assert.match($('account-tickets').textContent,/테스트 문의/);
  $('account-tab-privacy').click();await tick();
  checkPrivacy();
  assert.ok(!calls.includes('/api/account/consents'));
  assert.equal(tickets.length,1);
  await dismiss();
  assert.equal(w.location.hash,'#editor');
  assert.equal($('source').value,'돌아와도 유지되는 글');
  auth.paymentMode='test';
  await goto($('account-link'));
  $('account-tab-plan').click();await tick();
  assert.match($('account-plan').textContent,/Plus/);
  assert.doesNotMatch($('account-plan').textContent,/결제 내역/);
  $('account-tab-billing').click();await tick();
  assert.match($('account-billing').textContent,/1,000/);
  assert.doesNotMatch($('account-billing').textContent,/이용 기간/);
  $('account-tab-security').click();
  $('logout-session').click();
  $('confirm-real-logout').click();await tick();
  assert.ok(signedOut && !$('account-link').hidden);
  assert.equal($('account-link').textContent,'로그인');
  assert.equal($('account-link').hash,'#login');
  assert.equal($('account-link').getAttribute('aria-controls'),'login-dialog');
  assert.equal($('source').value,'');
  assert.ok($('clear').disabled && $('source').readOnly);
  w.close();
  console.log('PASS member popup, mobile menu, permissions, return to draft and logout');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
