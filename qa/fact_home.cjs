// Homepage and guest handoff. Run with Node and jsdom, without a server or a real account.
const {JSDOM} = require('jsdom');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '../web_starter/static', file), 'utf8');

async function test() {
  const {window:w} = new JSDOM(read('index.html'), {
    url:'https://factai.co.kr/', runScripts:'outside-only', pretendToBeVisual:true,
  });
  const d = w.document;
  const $ = selector => d.querySelector(selector);
  const requests = [];
  w.fetch = async url => {requests.push(url); return {ok:false};};
  w.scrollTo = () => {};
  w.HTMLDialogElement.prototype.showModal = function(){this.open = true;};
  w.HTMLDialogElement.prototype.close = function(){
    this.open = false;
    this.dispatchEvent(new w.Event('close'));
  };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.matchMedia = () => ({matches:true, addEventListener(){}});
  w.HWTAuth = {ready:true, available:true, profile:null, user:null, onChange(){}};
  for (const file of ['seo.js','app.js','home/home.js','portal.js']) w.eval(read(file));
  const home = $('#fact-home');
  assert.ok(d.body.classList.contains('fa-landing') && !home.hidden);
  assert.ok($('#editor-view').hidden && $('#portal-view').hidden);
  assert.equal(home.querySelector('[href="#login"]'), null);
  assert.equal(home.querySelectorAll('[href="#editor"]').length, 3);
  assert.match(d.title, /FactAI$/);
  assert.ok(home.querySelector('picture source[media]'));
  const draft = '테스트 원문은 그대로입니다.';
  $('#source').value = draft;
  for (const [category, expected] of [
    ['blog','입장권은 미리 구매했어요.'], ['paper','자료를 수집해 분석하였다.'],
    ['slides','문의 건수가 줄었습니다.'], ['resume','실무 경험을 쌓았습니다.'],
  ]) {
    const button = $('[data-example="' + category + '"]');
    button.click();
    assert.equal(button.getAttribute('aria-pressed'),'true');
    assert.equal(home.querySelectorAll('[aria-pressed="true"]').length, 1);
    assert.equal($('.fa-result p').textContent, expected);
    assert.equal($('#source').value, draft);
  }
  $('[data-example="resume"]').dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowLeft'}));
  assert.equal(d.activeElement, $('[data-example="paper"]'));
  assert.equal(home.querySelector('nav, [data-jump], .fa-menu'), null);
  for (const link of home.querySelectorAll('[href="#editor"]')) {
    assert.equal(link.textContent.trim(), '문서 편집 시작하기');
  }
  assert.equal(home.querySelectorAll('.fa-plush').length, 3);
  assert.equal($('.fa-motion').hidden, true, 'Reduced motion keeps the cast still');
  $('.fa-check').click();
  assert.equal($('.fa-check').getAttribute('aria-expanded'), 'true');
  $('.fa-style').click();
  assert.equal($('.fa-check').getAttribute('aria-expanded'), 'false');
  assert.equal($('.fa-style').getAttribute('aria-expanded'), 'true');
  function navigate(action) {
    return new Promise(resolve => {
      w.addEventListener('hashchange', resolve, {once:true});
      action.click();
    });
  }
  await navigate($('.fa-copy .fa-go'));
  assert.ok(home.hidden && !$('#editor-view').hidden);
  assert.ok(!d.body.classList.contains('fa-landing'));
  assert.equal($('#source').value, draft);
  await navigate($('#review'));
  assert.equal(w.location.hash, '#login');
  assert.ok($('#login-dialog').open && $('#login-dialog #auth-id'));
  assert.equal($('#editor-view').hidden, false);
  await navigate($('#login-close'));
  assert.ok(!$('#login-dialog').open);
  assert.equal($('#source').value, draft);
  await navigate($('.brand'));
  assert.ok(!home.hidden && $('#editor-view').hidden);
  assert.equal($('#source').value, draft);
  assert.deepEqual(requests, ['/api/health']);
  w.close();
  console.log('PASS FactAI home, 4 samples, navigation, tips, draft, guest login without sending text');
}
test().catch(error => {console.error(error);process.exitCode = 1;});
