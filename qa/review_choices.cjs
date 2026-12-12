// Local DOM test. No authentication, network request or document persistence.
const {JSDOM}=require('jsdom'),assert=require('node:assert/strict'),fs=require('node:fs');
const read=f=>fs.readFileSync(require('node:path').join(__dirname,'../web_starter/static',f),'utf8');
const {window:w}=new JSDOM(read('index.html'),{runScripts:'outside-only',url:'https://example.invalid/'});
const $=id=>w.document.getElementById(id), tick=()=>new Promise(r=>setImmediate(r));
const t='😀 보고서을 실무경험을 42만 원과 프로젝트에 관해 작성했습니다.';
let result,requests=0;
w.HWTAuth={user:{getIdToken:async()=>'mock'}};
w.HWTPortal={canReview:()=>true,confirmReview:run=>run(),requireReviewLogin:()=>true,recordReview:()=>{}};
w.fetch=async path=>{
  if(path==='/api/health')return {ok:false};
  assert.equal(path,'/api/ai-review');requests++;return {ok:true,json:async()=>result};
};
const entry=(original,replacement,extra={})=>{
  const start=Array.from(t.slice(0,t.indexOf(original))).length;
  return {start,end:start+Array.from(original).length,original,replacement,...extra};
};
w.eval(read('app.js'));
const review=async data=>{
  result={original:t,version:'5.0.0',...data};
  $('source').value=t;$('source').dispatchEvent(new w.Event('input'));
  $('review').click();await tick();
};
(async()=>{
 const safe={selectable:true,safety:'verified',reason:'verifier:unlicensed_insert'};
 const normal=entry('보고서을','보고서를',{default_selected:false,reason:'조사'});
 await review({edits:[normal],review_candidates:[
    entry('실무경험을','실무 경험을',safe),
    entry('42만','43만',{...safe,reason:'semantic_change'}),
    entry('프로젝트','<img src=x onerror=alert(1)>',{safety:'locked',selectable:false}),
    entry('보고서을','보고서를',{sources:['gap_editor:r5'],reason:'overlaps_rule_edit'}),
    entry('작성했습니다','작성할까요',{selectable:true})
 ]});
 const cards=()=>[...$('list').querySelectorAll('.edit-card')], choices=i=>cards()[i].querySelectorAll('.choice-actions button');
 assert.equal(cards().length,5);assert.equal($('total').textContent,'5');
 assert.match($('suggestions-heading').textContent,/교정 제안/);
 assert.equal($('preview').textContent,t.replace('보고서을','보고서를'));
 assert.equal($('preview').querySelector('u').textContent,'보고서를');assert.equal($('source').value,t);
 assert.equal($('list').querySelector('img'),null);
 assert.equal(choices(0)[0].textContent,'변경하기');assert.equal(choices(0)[1].textContent,'원본 유지');
 assert.equal(choices(1)[0].getAttribute('aria-pressed'),'false');
 assert.ok([2,3,4].every(i=>choices(i)[0].disabled));
 assert.match($('execution').textContent,/일반 선택 1개 · 개별 선택 1개 · 확인만 3개/);
 choices(0)[1].click();assert.equal($('preview').textContent,t);
 $('all').click();assert.equal($('preview').textContent,t.replace('보고서을','보고서를'));
 choices(1)[0].click();assert.equal($('preview').querySelectorAll('u').length,2);
 cards()[1].querySelector('.edit-location').click();
 assert.equal(t.slice($('source').selectionStart,$('source').selectionEnd),'실무경험을');
 $('none').click();assert.equal($('preview').textContent,t);
 choices(1)[0].click();$('accept').click();
 assert.equal($('preview').textContent,t.replace('실무경험을','실무 경험을'));
 assert.equal($('preview-heading').textContent,'교정 결과');
 assert.match($('execution').textContent,/변경 1개 · 원본 유지 4개/);
 assert.equal(cards()[1].querySelector('.choice-state').textContent,'적용 완료');
 assert.equal(cards()[0].querySelector('.choice-state').textContent,'원본 유지');
 assert.equal(requests,1);
 $('restore-original').click();assert.equal(cards().length,0);assert.equal($('source').value,t);
 await review({edits:[],review_candidates:[entry('실무경험을','실무 경험을',safe)]});
 assert.equal($('preview').textContent,t);assert.equal($('all').disabled,true);
 choices(0)[0].click();assert.equal($('preview').textContent,t.replace('실무경험을','실무 경험을'));
 $('clear').click();assert.equal(cards().length,0);assert.equal($('execution').textContent,'');
 await review({edits:[normal]});assert.equal(cards().length,1);
 choices(0)[1].click();$('accept').click();assert.equal($('preview').textContent,t);
 assert.match($('execution').textContent,/변경 0개 · 원본 유지 1개/);
 w.close();console.log('PASS unified proposals, explicit choice, applied result, Unicode, overlap, unsafe, reset and fallback');
})().catch(err=>{console.error(err);process.exitCode=1});
