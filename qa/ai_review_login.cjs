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
w.eval(read('app.js'));w.eval(read('portal.js'));
(async()=>{
 await tick();
 const input=text=>{$('source').value=text;$('source').dispatchEvent(new w.Event('input'))};
 const text='😀 저는 실무 경험을 축적했습니다.';
 input(text);$('review').click();
 await new Promise(r=>setTimeout(r,50));
 assert.equal($('portal-live').textContent,'로그인 해주세요!');
 assert.equal(w.location.hash,'#login');
 assert.ok($('auth-submit'));assert.ok($('editor-view').hidden);
 assert.equal(calls.length,0);assert.equal($('source').value,text);
 w.HWTAuth.user={uid:'member',getIdToken:async()=>'test'};
 w.HWTAuth.profile={uid:'member',display_name:'Test'};
 change();await new Promise(r=>setTimeout(r,50));
 assert.equal(w.location.hash,'#editor');assert.equal($('source').value,text);
 assert.equal($('editor-view').hidden,false);assert.equal(calls.length,0);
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
 await submit();input('다른 문서');resolve(ok);await tick();
 assert.equal($('badge').textContent,'교정 전');assert.equal($('execution').hidden,true);
 await submit();resolve({ok:true,json:async()=>({original:'다른 문서',version:'5.0.0',edits:[],
   neural_execution:{models_invoked:[],parameters_invoked:0}})});await tick();
 assert.equal(w.HWTEditor.modelCoverage(),undefined);assert.match($('badge').textContent,/제안 없음/);assert.match($('execution').textContent,/호출 모델 0개.*파라미터 0/);
 await submit();resolve({ok:false,status:503});await tick();
 assert.match($('badge').textContent,/실패/);assert.equal($('source').value,'다른 문서');
 assert.equal($('execution').hidden,true);
 w.close();console.log('PASS login, consent/cancel, model counts, Unicode, apply, stale response, zero edits, failure');
})().catch(e=>{console.error(e);process.exit(1)});
