// Run with Node.js and jsdom installed. No network requests or real accounts.
const {JSDOM}=require('jsdom'),fs=require('fs'),assert=require('node:assert/strict');
const read=name=>fs.readFileSync(require('node:path').join(__dirname,'../web_starter/static',name),'utf8');
const {window:w}=new JSDOM(read('index.html'),{runScripts:'outside-only',url:'https://factai.co.kr/pages/editor/#editor',pretendToBeVisual:true});
const $=id=>w.document.getElementById(id),tick=()=>new Promise(r=>setImmediate(r));
let calls=[],resolve;
w.fetch=async(url,opts)=>{
 if(url==='/api/health')return {ok:false};
 calls.push({url,opts});
 return new Promise(r=>{resolve=r});
};
let change;
w.scrollTo=()=>{};
w.HTMLDialogElement.prototype.showModal=function(){this.open=true};
w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'))};
w.HWTAuth={available:true,ready:true,user:null,profile:null,onChange(fn){change=fn}};
w.eval(read('seo.js'));
w.eval(read('app.js'));w.eval(read('home/desk.js'));w.eval(read('portal.js'));w.eval(read('import.js'));
// New-page social redirects and direct auth links have no originating editor in memory.
async function authEntry(path,restricted=false){
 const {window:tab}=new JSDOM(read('index.html'),{runScripts:'outside-only',url:'https://factai.co.kr'+path,pretendToBeVisual:true});
 const get=id=>tab.document.getElementById(id);
 tab.scrollTo=()=>{};
 tab.HTMLDialogElement.prototype.showModal=w.HTMLDialogElement.prototype.showModal;
 tab.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new tab.Event('close'))};
 let changed;
 const auth=tab.HWTAuth={ready:false,available:true,profile:null,user:null,onChange(fn){changed=fn;},
   api:async()=>({consents:{}})};
 tab.fetch=async(url)=>{assert.equal(url,'/api/health');return {ok:false};};
 for(const asset of ['seo.js','app.js','home/desk.js','portal.js'])tab.eval(read(asset));
 const moved=()=>new Promise((done,fail)=>{
   const timer=setTimeout(()=>fail(Error('Missing redirect for '+path)),2000);
   tab.addEventListener('hashchange',()=>{clearTimeout(timer);done();},{once:true});
 });
 assert.ok(get('source').readOnly);
 auth.ready=true;
 auth.user={uid:'user'};
 auth.profile={uid:'user',username:'test',must_change_password:restricted};
 const ready=moved();changed();await ready;
 if(restricted){
   assert.equal(tab.location.hash,'#account');
   assert.ok(get('must-change-notice') && get('source').readOnly && get('upload').disabled);
   auth.changePassword=async()=>{auth.profile={...auth.profile,must_change_password:false};changed();};
   get('current-password').value='previous-fixture';
   get('new-password').value=get('new-password-confirm').value='next-fixture';
   const done=moved();get('change-password-submit').click();await done;
 }
 assert.equal(tab.location.hash,'#editor');
 assert.equal(tab.location.pathname,path.startsWith('/pages/')?'/pages/editor/':'/');
 assert.ok(!get('editor-view').hidden && !get('login-dialog').open);
 assert.ok(!get('source').readOnly && !get('upload').disabled && get('example').hidden);
 assert.equal(get('account-link').textContent,'마이페이지');
 assert.equal(get('account-link').hash,'#account');
 assert.equal(get('account-link').getAttribute('aria-haspopup'),'dialog');
 assert.equal(get('account-link').getAttribute('aria-controls'),'account-dialog');
 assert.deepEqual([...get('desk-nav').children].map(item=>item.textContent.trim()),['요금제','문의']);
 assert.equal(get('confirm-review'),null);
 tab.close();
}
(async()=>{
 for(const path of ['/pages/login/','/#login?social=kakao','/#signup'])await authEntry(path);
 await authEntry('/#login',true);
 await tick();
 const input=text=>{$('source').value=text;$('source').dispatchEvent(new w.Event('input'))};
 const text='😀 저는 실무 경험을 축적했습니다.';
 const route=async (id,hash,trigger=()=>$(id).click())=>{
   const next=new Promise((resolve,reject)=>{
     const timer=setTimeout(()=>reject(Error('Missing navigation after '+id)),2000);
     w.addEventListener('hashchange',()=>{clearTimeout(timer);resolve();},{once:true});
   });
   trigger();await next;await tick();
   assert.equal(w.location.hash,hash);
 };
 const popup=()=>{
   assert.ok($('login-dialog').open && !$('editor-view').hidden);
   assert.ok($('login-dialog').contains($('auth-submit')));
   assert.doesNotMatch($('login-dialog').textContent,/로그인 해주세요|다시 만나 반가워요/);
   assert.equal($('login-dialog').querySelectorAll('.social-provider').length,4);
 };
 assert.ok(!$('sample-cloud').hidden && !$('example').hidden);
 assert.ok($('source').readOnly && $('upload').disabled);
 let fileDialogs=0;
 $('upload').addEventListener('click',e=>{e.preventDefault();fileDialogs++});
 $('source').focus();
 assert.ok(!$('login-dialog').open, 'Returning focus must not reopen the popup');
 for(const id of ['source','pick','file-note']){
   await route(id,'#login');popup();
   await route('login-close','#editor');
   assert.equal(fileDialogs,0);
 }
 for(const event of [
   new w.KeyboardEvent('keydown',{key:'Tab',cancelable:true}),
   new w.KeyboardEvent('keydown',{key:'v',metaKey:true,cancelable:true}),
   new w.KeyboardEvent('keydown',{key:'Process',cancelable:true}),
   new w.KeyboardEvent('keydown',{key:'가',cancelable:true}),
   ...['paste','drop','beforeinput'].map(type=>new w.Event(type,{cancelable:true}))
 ]){
   if(event.key==='Tab'){
     assert.ok($('source').dispatchEvent(event));
     assert.equal(w.location.hash,'#editor');
     continue;
   }
   await route(event.type,'#login',()=>assert.equal($('source').dispatchEvent(event),false));
   popup();
   await route('login-close','#editor');
 }
 assert.equal($('source').value,'');
 assert.equal(calls.length,0);
 await route('review','#login');popup();
 $('auth-submit').click();
 assert.match($('auth-error').textContent,/아이디를 입력/);
 await route('login-close','#editor');
 assert.equal($('auth-submit'),null);
 await route('account-link','#login');popup();
 await route('login-close','#editor');
 input(text);
 $('sample-cloud').click();
 const sample=$('source').value;
 assert.equal(Array.from(sample).length,44);
 $('source').click();
 assert.equal(w.location.hash,'#editor');
 assert.ok($('source').readOnly && $('upload').disabled);
 assert.ok(!$('sample-hint').hidden);
 assert.ok($('review').classList.contains('sample-next'));
 const guide=$('sample-hint').querySelector('.sample-mate');
 assert.ok(guide && guide.getAttribute('aria-hidden')==='true');
 $('sample-instruction').click();
 assert.ok(!$('login-dialog').open && !$('confirm-review'));
 await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('Missing sample results')),4000);
   const observer=new w.MutationObserver(()=>{
     if($('total').textContent==='4'){observer.disconnect();clearTimeout(timer);resolve();}
   });
   observer.observe($('total'),{childList:true});
 });
 await tick();
 assert.equal(calls.length,0);
 assert.equal(w.document.activeElement,$('accept'));
 assert.ok(!$('sample-apply-hint').hidden && $('sample-back-hint').hidden);
 assert.equal($('accept').textContent,'교정하기');
 assert.equal($('accept').getAttribute('aria-describedby'),'apply-instruction');
 assert.equal($('sample-apply-hint').querySelector('.tip-step').textContent,'2');
 assert.equal($('status').textContent,'문체 2건 · 띄어쓰기 2건');
 assert.equal($('list').querySelectorAll('article').length,4);
 assert.equal($('list').querySelectorAll('button').length,0);
 assert.ok(!$('accept').disabled && !$('decision-bar') && !$('all') && !$('none') && !$('selection-count'));
 assert.equal($('preview').querySelectorAll('u').length,4);
 const result='저는 보고서를 작성할 때 관련 자료를 꼼꼼히 살펴보며 실무 경험을 쌓았습니다.';
 assert.equal($('preview').textContent,result);
 assert.ok($('accept').classList.contains('sample-next'));
 assert.ok($('sample-apply-hint').contains(guide));
 const words=$('preview').querySelectorAll('u'), rows=$('list').querySelectorAll('article');
 const comparison=w.document.querySelector('.sample-comparison');
 assert.ok(comparison.hidden);
 words[2].focus();
 assert.ok(!comparison.hidden && rows[2].classList.contains('sample-highlight'));
 assert.match(comparison.textContent,/면밀히 검토하며.*꼼꼼히 살펴보며/);
 assert.ok($('editor-view').classList.contains('manual-comparison'));
 words[2].dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 assert.ok(comparison.hidden && !$('sample-apply-hint').hidden);
 rows[1].click();
 assert.ok(words[1].classList.contains('sample-highlight'));
 words[3].click();
 assert.ok(rows[3].classList.contains('sample-highlight') && !rows[1].classList.contains('sample-highlight'));
 assert.equal($('preview').textContent,result);
 assert.equal($('source').value,sample);
 $('apply-instruction').click();await tick();
 assert.equal($('editor-view').dataset.stage,'done');
 assert.equal($('source').value,sample);
 assert.equal($('preview').textContent,result);
 assert.equal($('preview').querySelectorAll('u').length,0);
 assert.ok($('sample-back-hint').contains(guide));
 assert.ok(comparison.hidden && !comparison.textContent && !$('editor-view').classList.contains('manual-comparison'));
 assert.equal($('sample-back-hint').querySelector('.tip-step').textContent,'3');
 assert.equal(w.document.activeElement,$('sample-back'));
 assert.ok($('sample-back').classList.contains('sample-next'));
 assert.ok($('sample-apply-hint').hidden && !$('sample-back-hint').hidden);
 assert.match($('sample-back-hint').textContent,/뒤로가기/);
 assert.equal($('sample-back').getAttribute('aria-describedby'),'back-instruction');
 assert.ok(!$('login-dialog').open && $('copy').disabled && $('save-history').disabled);
 $('sample-back-hint').querySelector('.tip-close').click();
 assert.ok($('sample-back-hint').hidden && !$('sample-back').hidden);
 assert.ok(!$('sample-back').classList.contains('sample-next'));
 assert.ok(!guide.isConnected);
 await route('sample-back','#login');popup();
 assert.equal($('source').value,text);
 assert.equal(calls.length,0);
 await route('login-close','#editor');
 assert.equal($('editor-view').dataset.stage,'input');
 assert.equal($('source').value,text);
 input(sample);
 await route('review','#login');popup();
 assert.equal(calls.length,0);
 await route('login-close','#editor');
 input(text);await route('review','#login');popup();
 assert.equal(calls.length,0);assert.equal($('source').value,text);
 w.HWTAuth.user={uid:'member',getIdToken:async()=>'test'};
 w.HWTAuth.profile={uid:'member',display_name:'Test'};
 change();await new Promise(r=>setTimeout(r,50));
 assert.equal(w.location.hash,'#editor');assert.equal($('source').value,text);
 assert.equal($('editor-view').hidden,false);assert.equal(calls.length,0);
 assert.ok(!$('login-dialog').open && $('sample-cloud').hidden && $('example').hidden);
 assert.ok(!$('source').readOnly && !$('upload').disabled);
 $('source').click();
 $('pick').click();
 assert.equal(fileDialogs,1);
 assert.equal(w.location.hash,'#editor');
 assert.ok(!$('source').hasAttribute('aria-haspopup'));
 assert.equal($('ai-review'),null);
 assert.equal($('ai-consent'),null);
 assert.equal($('execution').hidden,true);
 $('review').click();
 assert.equal(calls.length,0);
 $('portal-dialog').querySelector('.portal-dialog-content button').click();
 assert.equal(calls.length,0);assert.equal($('source').value,text);
 const submit=async()=>{
   $('review').click();
   assert.ok($('confirm-review'));
   $('confirm-review').click();
   await tick();
 };
 await submit();
 assert.equal(calls.length,1);
 assert.equal(calls[0].url,'/api/ai-review');
 assert.equal(calls[0].opts.headers.Authorization,'Bearer test');
 assert.equal(calls[0].opts.headers['X-AI-Consent'],'review-once-v1');
 assert.equal(JSON.parse(calls[0].opts.body).text,text);
 assert.equal($('review').disabled,true);assert.match($('badge').textContent,/분석 중/);
 const ok={ok:true,json:async()=>({original:text,version:'5.0.0',
   neural_execution:{parameters_invoked:74313,parameters_loaded:100000,parameters_available:2442337,
     coverage:{units:1,segments:2,protected_spans:1,candidates:5,context_candidates:1,duplicates:1,rejected:3,accepted:1},
     rejection_counts:{'verifier:unlicensed_replace':1,'verifier:unlicensed_insert':1,semantic_change:1},
     models_invoked:[{model_id:'editorial_rank_v50',parameters:74313,calls:3}]},
   edits:[{start:5,end:18,rule:'experience',original:'실무 경험을 축적했습니다',replacement:'실무 경험을 쌓았습니다'}]})};
 resolve(ok);await tick();assert.match($('badge').textContent,/제안 1개/);
 assert.equal($('execution').hidden,false);
 assert.match($('execution').textContent,/HWT 5.0.0.*호출 모델 1개.*파라미터 74,313.*editorial_rank_v50.*호출 3회/);
 assert.doesNotMatch($('execution').textContent,/100,000|2,442,337/);
 assert.match($('execution').textContent,/교정 제안 1개 · 문체 1개/);
 assert.doesNotMatch($('execution').textContent,/후보|개별 점검|확인만|실무 경험|unlicensed/);
 w.HWTPortal.navigate('models');await new Promise(r=>setTimeout(r,40));
 assert.match($('portal-view').textContent,/editorial_rank_v50/);
 assert.match($('portal-view').textContent,/후보 5개 · 중복 1개 · 개별 점검 3개 · 검사 통과 1개/);
 assert.match($('portal-view').textContent,/분석 구간 2개 · 보호 구간 1개/);
 assert.match($('portal-view').textContent,/규칙 미충족 2개 · 의미 변경 위험 1개/);
 w.HWTPortal.navigate('editor');await new Promise(r=>setTimeout(r,40));
 $('accept').click();assert.equal($('preview').textContent,'😀 저는 실무 경험을 쌓았습니다.');
 assert.equal(calls.length,1);
 $('sample-back').click();await tick();
 await submit();input('다른 문서');resolve(ok);await tick();
 assert.equal($('badge').textContent,'교정 전');assert.equal($('execution').hidden,true);
 await submit();resolve({ok:true,json:async()=>({original:'다른 문서',version:'5.0.0',edits:[],
   neural_execution:{models_invoked:[],parameters_invoked:0}})});await tick();
 assert.equal(w.HWTEditor.modelCoverage(),undefined);assert.match($('badge').textContent,/제안 없음/);assert.match($('execution').textContent,/호출 모델 0개.*파라미터 0/);
 $('sample-back').click();await tick();
 await submit();resolve({ok:false,status:503});await tick();
 assert.match($('badge').textContent,/실패/);assert.equal($('source').value,'다른 문서');
 assert.equal($('execution').hidden,true);
 w.HWTAuth.user=null;w.HWTAuth.profile=null;change();
 assert.equal($('source').value,'');
 assert.ok($('source').readOnly && $('upload').disabled && !$('example').hidden);
 await route('source','#login');popup();
 w.close();console.log('PASS guest entry gates, guest sample, four suggestions, popup login, draft recovery, consent/cancel, model counts, Unicode, apply, stale response, zero edits, failure');
})().catch(e=>{console.error(e);process.exit(1)});
