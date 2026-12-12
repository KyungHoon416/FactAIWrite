// Local DOM test. No authentication, network request or document persistence.
const {JSDOM}=require('jsdom'),assert=require('node:assert/strict'),fs=require('node:fs');
const read=f=>fs.readFileSync(require('node:path').join(__dirname,'../web_starter/static',f),'utf8');
const {window:w}=new JSDOM(read('index.html'),{runScripts:'outside-only',url:'https://example.invalid/'});
const $=id=>w.document.getElementById(id), tick=()=>new Promise(r=>setImmediate(r));
const t='😀 보고서을 작성할때 실무경험을 42만 원과 협업하여 검토후 되요. 저의 강점입니다.';
let copied,saved,stats;
Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async text=>{copied=text;}}});
let result,requests=0;
w.HWTAuth={user:{getIdToken:async()=>'mock'}};
w.HWTPortal={canReview:()=>true,confirmReview:run=>run(),requireReviewLogin:()=>true,recordReview:data=>{stats=data;},saveDocument:doc=>{saved=doc;}};
w.fetch=async path=>{
  if(path==='/api/health')return {ok:false};
  assert.equal(path,'/api/ai-review');requests++;return {ok:true,json:async()=>result};
};
const entry=(original,replacement,extra={})=>{
  const start=Array.from(t.slice(0,t.indexOf(original))).length;
  return {start,end:start+Array.from(original).length,original,replacement,...extra};
};
w.scrollTo=()=>{};
w.eval(read('app.js'));
const review=async data=>{
  result={original:t,version:'5.0.0',...data};
  $('source').value=t;$('source').dispatchEvent(new w.Event('input'));
  $('review').click();await tick();
};
(async()=>{
 const style=entry('저의 강점','제 강점',{edit_type:'style',reason:'간결한 표현'});
 const spacing=entry('작성할때','작성할 때',{edit_type:'spacing'});
 const legacyStyle=entry('협업하여','협업해',{rule:'collaboration'});
 const legacySpacing=entry('검토후','검토 후',{rule:'spacing_after'});
 const hidden=[
   entry('보고서을','보고서를',{edit_type:'particle'}),
   entry('되요','돼요',{rule:'spelling_dwae'}),
   entry('실무경험을','실무 경험을',{edit_type:'spelling'}),
   entry('42만 원과','42만 원',{edit_type:'duplicate'}),
   entry('작성할때','작성할 때도',{edit_type:'spacing+particle'}),
   entry('저의 강점','장점',{edit_type:'unknown',rule:'importance_end'}),
   entry('42만','43만',{rule:'unrecognized'})
 ];
 const extra=[
   entry('실무경험을','실무 경험을',{selectable:true,safety:'verified',reason:'verifier:unlicensed_insert'}),
   entry('42만','43만',{reason:'semantic_change',selectable:false}),
   entry('보고서을','<img src=x onerror=alert(1)>',{safety:'locked'}),
   {...style,reason:'overlaps_rule_edit',sources:['excluded']}
 ];
 const cards=()=>[...$('list').querySelectorAll('.edit-card')];
 const filters=()=>[...$('review-filters').querySelectorAll('button')];
 const expected=t.replace('작성할때','작성할 때').replace('협업하여','협업해').replace('검토후','검토 후').replace('저의 강점','제 강점');
 await review({edits:[style,...hidden,legacySpacing,legacyStyle,spacing,{...style}],review_candidates:extra,preview:'ignore unfiltered preview'});
 assert.equal(cards().length,4);assert.equal($('total').textContent,'4');assert.equal(stats.suggestions,4);
 assert.match($('suggestions-heading').textContent,/교정 제안/);
 assert.deepEqual(filters().map(b=>b.textContent),['전체 4','문체 2','띄어쓰기 2']);
 assert.deepEqual(cards().map(c=>c.querySelector('.choice-type').textContent),['띄어쓰기','문체','띄어쓰기','문체']);
 assert.equal($('preview').textContent,expected);assert.equal($('source').value,t);
 assert.equal($('preview').querySelectorAll('u').length,4);
 assert.equal($('list').querySelector('img'),null);
 assert.doesNotMatch($('list').textContent+' '+$('execution').textContent,/표현 확인|확인만|개별 선택|맞춤법|조사|43만|보고서를|돼요|excluded/);
 assert.equal($('list').querySelector('button'),null);
 assert.equal(cards()[0].getAttribute('aria-checked'),'true');
 $('copy').click();await tick();assert.equal(copied,expected);
 assert.match($('execution').textContent,/교정 제안 4개 · 문체 2개 · 띄어쓰기 2개/);
 cards()[0].click();assert.equal($('preview').textContent,expected.replace('작성할 때','작성할때'));
 filters()[1].click();assert.equal(cards().length,2);
 assert(cards().every(c=>c.querySelector('.choice-type').textContent==='문체'));
 filters()[2].click();assert.equal(cards()[0].getAttribute('aria-checked'),'false');
 cards()[0].click();assert.equal($('preview').textContent,expected);
 filters()[0].click();
 for(const card of cards())card.click();
 assert.equal($('preview').textContent,t);
 cards()[0].dispatchEvent(new w.KeyboardEvent('keydown',{key:' '}));
 $('copy').click();await tick();
 assert.equal(copied,t.replace('작성할때','작성할 때'));
 $('accept').click();
 const chosen=t.replace('작성할때','작성할 때');
 assert.equal($('preview').textContent,chosen);
 assert.equal($('preview-heading').textContent,'교정 결과');
 assert.match($('execution').textContent,/변경 1개 · 원본 유지 3개/);
 assert.equal(cards()[0].dataset.decision,'change');
 assert.equal(cards()[1].dataset.decision,'keep');assert.equal($('accept').disabled,true);
 $('copy').click();$('save-history').click();await tick();
 assert.equal(copied,chosen);assert.equal(saved.output,chosen);assert.equal(saved.original,t);
 assert.equal(requests,1);
 $('clear').click();assert.equal(cards().length,0);assert.equal($('source').value,'');assert.equal($('preview').textContent,'');
 await review({edits:hidden,review_candidates:extra});
 assert.equal(cards().length,0);assert.equal($('total').textContent,'0');assert.equal(stats.suggestions,0);
 assert.equal($('review-filters').hidden,true);assert.equal($('decision-bar'),null);
 assert.equal($('preview').textContent,t);assert.equal($('preview').querySelectorAll('u').length,0);
 for(const key of ['accept','save-history'])assert.equal($(key).disabled,true);
 assert.ok(!$('copy').disabled);$('copy').click();await tick();assert.equal(copied,t);
 assert.match($('badge').textContent,/제안 없음/);assert.equal($('execution').textContent.includes('확인만'),false);
 $('clear').click();assert.equal(cards().length,0);assert.equal($('execution').textContent,'');
 await review({edits:[style]});assert.equal(cards().length,1);
 cards()[0].click();$('accept').click();assert.equal($('preview').textContent,t);
 assert.match($('execution').textContent,/변경 0개 · 원본 유지 1개/);
 await review({edits:[style,{...style,replacement:'겹친 제안'}]});
 assert.match($('badge').textContent,/실패/);assert.equal(cards().length,0);
 w.close();console.log('PASS style and spacing only, legacy edits, filters, Unicode, copy, history, excluded-only, overlap');
})().catch(err=>{console.error(err);process.exitCode=1});
