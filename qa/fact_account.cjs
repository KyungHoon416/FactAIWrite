// Real portal rendering with an in-memory account and no external requests.
const {JSDOM} = require('jsdom');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname,'../web_starter/static',name),'utf8');
const tick = () => new Promise(resolve=>setImmediate(resolve));

async function run() {
  const {window:w} = new JSDOM(read('index.html'),{
    url:'https://editor.test/#editor',runScripts:'outside-only',pretendToBeVisual:true
  });
  const d=w.document, $=id=>d.getElementById(id);
  const goto=async link=>{
    const moved=new Promise(resolve=>w.addEventListener('hashchange',resolve,{once:true}));
    link.click();await moved;await tick();
  };
  const calls=[];
  let changed, signedOut=false, savedChoices;
  const auth=w.HWTAuth={
    ready:true,available:true,user:{uid:'fixture'},
    profile:{uid:'fixture',display_name:'테스트',username:'example',plan_code:'free'},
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
      calls.push(url);
      if(url==='/api/account/marketing' && method==='PUT'){
        savedChoices={...body};
        return savedChoices;
      }
      if(url==='/api/account/consents')return {consents:{document_storage:{granted:false},feedback_stats:{granted:false}}};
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
  $('desk-menu').click();
  assert.ok(!$('desk-nav').hidden);
  assert.deepEqual([...$('desk-nav').children].map(item=>item.textContent.trim()),['요금제','문의']);
  await goto(d.querySelector('#desk-nav a[href="#pricing"]'));
  assert.ok($('desk-nav').hidden);
  assert.equal(d.querySelector('#portal-view a[href="#usage"]').textContent,'사용량');
  await goto($('account-link'));
  assert.equal($('portal-heading').textContent,'마이페이지');
  assert.equal($('account-link').getAttribute('aria-current'),'page');
  assert.equal($('portal-view').dataset.page,'account');
  assert.ok(d.body.classList.contains('fa-portal') && visible(d.querySelector('.member-editor')));
  assert.equal($('account-name').textContent,'테스트');
  assert.equal($('account-email').textContent,'아이디 example');
  assert.deepEqual([...d.querySelectorAll('.account-shortcut')].map(a=>a.hash),['#settings','#history','#usage','#pricing','#support']);
  assert.equal(d.querySelectorAll('[role="tab"]').length,4);
  assert.ok(!$('account-security').hidden && $('account-privacy').hidden);
  assert.equal($('consent-document_storage'),null);
  assert.equal($('logout-everywhere'),null);
  assert.doesNotMatch($('account-security').textContent,/모든 기기에서 로그아웃/);
  assert.equal($('logout-session').textContent,'로그아웃');
  $('logout-session').click();
  assert.ok($('confirm-real-logout'));
  $('portal-dialog').close();
  assert.equal(signedOut,false);
  $('rename-account-open').click();
  assert.equal($('rename-account').value,'테스트');
  $('portal-dialog').close();
  $('account-tab-security').dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowRight'}));
  assert.equal(d.activeElement,$('account-tab-billing'));
  assert.ok($('account-security').hidden && !$('account-billing').hidden);
  assert.match($('account-billing').textContent,/결제 준비 중/);
  $('account-tab-marketing').click();
  const option=name=>d.querySelector('#account-marketing input[name="'+name+'"]');
  const save=async()=>{$('account-marketing').querySelector('button').click();await tick();};
  const channels=()=>[...$('advertising-channels').querySelectorAll('input')];
  assert.deepEqual(channels().map(item=>item.name),['email','sms','kakao','app_push']);
  assert.ok(channels().every(channel=>channel.disabled && !channel.checked));
  option('marketing').click();
  assert.ok(channels().every(channel=>channel.disabled));
  option('advertising').click();
  assert.ok(channels().every(channel=>!channel.disabled && !channel.checked));
  option('email').click();option('app_push').click();
  assert.equal(calls.length,0);
  await save();
  assert.deepEqual(savedChoices,{version:'1.0',marketing:true,advertising:true,email:true,sms:false,kakao:false,app_push:true});
  assert.deepEqual(channels().map(channel=>channel.checked),[true,false,false,true]);
  option('advertising').click();
  assert.ok(channels().every(channel=>channel.disabled && !channel.checked));
  await save();
  assert.ok(savedChoices.marketing && !savedChoices.advertising && !savedChoices.email && !savedChoices.app_push);
  auth.profile.marketing_choices={version:'1.0',marketing:true,email:false,sms:true,kakao:false};
  changed();await tick();
  assert.ok(option('advertising').checked && option('sms').checked && !option('app_push').checked);
  option('marketing').click();
  assert.ok(channels().every(channel=>channel.disabled && !channel.checked));
  $('account-tab-privacy').click();await tick();
  assert.ok($('consent-document_storage') && !$('account-privacy').hidden);
  $('account-tab-security').click();
  $('account-tab-privacy').click();await tick();
  assert.deepEqual(calls,['/api/account/marketing','/api/account/marketing','/api/account/consents']);
  await goto(d.querySelector('.account-shortcut[href="#settings"]'));
  assert.deepEqual([...$('pref-genre').options].map(o=>o.textContent),['일반 문서','블로그','이력서','업무 문서']);
  await goto(d.querySelector('.member-editor'));
  assert.ok(!$('editor-view').hidden && $('portal-view').hidden);
  assert.equal($('source').value,'돌아와도 유지되는 글');
  await goto($('account-link'));
  $('logout-session').click();
  $('confirm-real-logout').click();await tick();
  assert.ok(signedOut && !$('account-link').hidden);
  assert.equal($('account-link').textContent,'로그인');
  assert.equal($('account-link').hash,'#login');
  assert.equal($('account-link').getAttribute('aria-controls'),'login-dialog');
  assert.equal($('source').value,'');
  assert.ok($('clear').disabled && $('source').readOnly);
  w.close();
  console.log('PASS member profile, tabs, permissions, return to draft and logout');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
