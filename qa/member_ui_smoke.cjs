// Run with Node 22+. No network, accounts, or persistent storage.
// Minimal DOM for testing the actual editor and portal scripts against member API fixtures.
const {readFileSync}=require('node:fs');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const read=f=>readFileSync(__dirname+'/../web_starter/static/'+f,'utf8');
class Element {
  constructor(tag='div') {
    Object.assign(this,{tag,children:[],value:'',textContent:'',events:{},dataset:{},isConnected:true,
      classList:{toggle(){},add(){},remove(){}},parentElement:{classList:{toggle(){}}}});
  }
  append(...args){for(const el of args){if(typeof el==='object')el.parentElement=this;this.children.push(el)}}
  replaceChildren(...args){this.children=[];this.append(...args)}
  setAttribute(k,v){this[k]=v}
  removeAttribute(k){delete this[k]}
  addEventListener(k,fn){this.events[k]=fn}
  async emit(k){await this.events[k]({preventDefault(){},target:this});await flush()}
  nodes(){return [this,...this.children.flatMap(e=>e.nodes?.()||[])]}
  querySelectorAll(s){return this.nodes().filter(e=>s.split(/, */).includes(e.tag)||e.className===s.slice(1))}
  querySelector(s){return this.querySelectorAll(s)[0]}
  after(){}
  reset(){}
  cloneNode(){return new Element()}
  focus(){}
  scrollIntoView(){}
  closest(){return null}
  showModal(){this.open=true}
  close(){this.open=false;this.events.close?.()}
  remove(){this.isConnected=false;this.parentElement.children=this.parentElement.children.filter(e=>e!==this)}
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const els=Object.fromEntries([...read('index.html').matchAll(/ id="([^"]+)"/g)].map(m=>[m[1],new Element()]));
const brand=new Element();
brand.className='modal-brand';
els['login-dialog'].append(brand);
const body=new Element(), changes={}, apiCalls=[];
const portal=els['portal-view'];
const id=k=>els[k]||[...portal.nodes(),...body.nodes()].find(e=>e.id===k);
const byText=t=>[...portal.nodes(),...body.nodes()].find(n=>n.textContent===t && n.tag==='button');
const limits={monthlyReviews:1,monthlyChars:20,maxCharsPerReview:15,maxDocuments:20,generation:false};
const usage={plan_code:'free',period:'2026-12',reset_at:'2027-01-01',limits_enforced:false,
  review_count:2,chars:30,reserved_count:0,limits};
const prefs={default_genre:'resume',protected_terms:['서울','부산'],allow_structure:true,generation_mode:'suggest'};
let doc, session, reviews=0;
const auth={ready:true,available:true,betaFree:true,user:{uid:'test',getIdToken:async()=>'mock'},
  profile:{uid:'test',username:'user',sign_in_provider:'password',plan_code:'free'},onChange:fn=>session=fn,
  plans:async()=>[{name:'Free',prices:{monthly:0,yearly:0},limits,example:true}],
  async api(path,payload,method){
    apiCalls.push([path,payload,method]);
    if(path==='/api/account')return {deleted:true};
    if(path==='/api/usage')return usage;
    if(path.endsWith('/preferences'))return payload||prefs;
    if(path==='/api/feedback')return {stored:payload.events.length};
    if(path==='/api/support/tickets')return {tickets:[]};
    if(path.startsWith('/api/documents?'))return {documents:doc?[doc]:[]};
    if(path==='/api/documents') doc={...payload,id:'doc1',version:1,source_text:payload.text,result_text:'서울입니다.',
      options:{genre:'resume',required:['서울']},updated_at:'2026-12-07',created_at:'2026-12-07',preview:'서울',char_count:3};
    else if(path==='/api/documents/doc1'){
      if(method==='PATCH')doc.title=payload.title;
      if(method==='DELETE')doc=null;
    } else throw Error(path);
    return doc;
  }};
const ctx={confirm:()=>true,document:{body,addEventListener(){},getElementById:id,createElement:t=>new Element(t),createElementNS:(_,t)=>new Element(t),createTextNode:t=>String(t),
  querySelectorAll:()=>[],querySelector:()=>new Element(),activeElement:new Element()},
  location:{hash:'#editor',pathname:'/',search:''},history:{replaceState(){}},console,AbortController,AbortSignal,crypto,performance,
  CustomEvent:class {constructor(type,options){this.type=type;this.detail=options?.detail}},
  clearTimeout,setTimeout:()=>0,requestAnimationFrame:fn=>fn(),
  scrollTo(){},dispatchEvent(event){changes[event.type]?.(event)},addEventListener:(k,fn)=>changes[k]=fn,HWTAuth:auth,
  async fetch(path,opts){
    // Exercise the explicit rollback profile with the original response fixture.
    // r56-member-smoke.mjs covers the default member path using real inference.
    if(path==='/api/health')return {ok:true,status:200,json:async()=>({status:'ok',engine_version:'5.0.0',service_version:'0.2.0',mode:'local_demo',accounts:'firebase',review_engine:'legacy'})};
    if(path==='/api/ai-review'){
      reviews++;
      assert.equal(opts.headers['X-AI-Consent'],'review-once-v1');
      assert.equal(opts.headers.Authorization,'Bearer mock');
      const {text}=JSON.parse(opts.body);
      assert.equal(text,'서울에서 작성할때');
      return {ok:true,status:200,json:async()=>({original:text,edits:[
        {start:5,end:9,edit_type:'spacing',original:'작성할때',replacement:'작성할 때',default_selected:false}
      ]})};
    }
    throw Error('Unexpected fetch: '+path);
  }};
ctx.window=ctx;
vm.createContext(ctx);
for(const f of ['app.js','portal.js','import.js'])vm.runInContext(read(f),ctx,{filename:f});
async function route(name){
  ctx.location.hash='#'+name;changes.hashchange();await flush();
  assert(!portal.nodes().some(n=>n.textContent==='불러오지 못했습니다.'),name);
}
async function submit(key){await id(key).parentElement.parentElement.emit('submit')}
(async()=>{
  await flush();
  els.genre.value='resume';els.source.value='서울에서 작성할때';await els.source.emit('input');
  await els.review.emit('click');assert.equal(reviews,0);
  await id('confirm-review').emit('click');assert.equal(reviews,1);
  assert.equal(els.accept.disabled,false);
  await els.accept.emit('click');assert.equal(els.copy.disabled,false);
  assert.equal(els['save-history'],undefined);
  assert.equal(ctx.HWTPortal.saveDocument,undefined);
  assert(!apiCalls.some(([path])=>path==='/api/documents'||path==='/api/review'||path==='/api/accept'));
  await route('settings');await byText('이 탭에 적용').emit('click');
  assert(!apiCalls.some(([p,b,m])=>m==='PUT'&&p.includes('preferences')));
  await route('account');await id('account-tab-privacy').emit('click');
  assert(!id('consent-document_storage') && !id('consent-feedback_stats') && !id('account-deletion'));
  assert(!apiCalls.some(([p])=>p==='/api/account/consents'));
  assert(!id('account-privacy').nodes().some(n=>/약관 및 동의|마케팅 및 광고 수신 동의/.test(n.textContent)));
  assert(id('account-privacy').nodes().some(n=>n.textContent==='개인정보 관리'));
  await route('support?delete');assert.equal(id('ticket-subject').value,'개인정보 삭제 요청');
  id('ticket-email').value='reader@example.test';id('ticket-email').validity={typeMismatch:false};
  id('ticket-message').value='테스트';await portal.querySelector('form').emit('submit');
  assert(apiCalls.some(([p,b])=>b?.category==='account'));
  for(const view of ['home','account','help','pricing','usage'])await route(view);
  usage.limits_enforced=true;await route('usage');
  assert(!els.review.disabled);
  usage.limits_enforced=false;await route('usage');
  assert(!els.review.disabled);
  await route('account');await id('account-tab-security').emit('click');
  assert(!id('account-security').nodes().some(n=>/작업 공간|보관 문서/.test(n.textContent)));
  await byText('회원 탈퇴').emit('click');
  auth.reauthenticate=async pw=>assert.equal(pw,'mock-password');
  auth.signOut=async()=>{auth.user=null;auth.profile=null;session()};
  const modal=id('portal-dialog');
  assert(id('account-dialog').open && modal.open);
  id('leave-password').value='mock-password';
  id('leave-confirm').value='오타';
  await modal.querySelector('form').emit('submit');
  assert(!apiCalls.some(([p])=>p==='/api/account'));
  id('leave-confirm').value='회원 탈퇴';
  await modal.querySelector('form').emit('submit');
  assert(apiCalls.some(([p,b,m])=>p==='/api/account' && m==='DELETE' && b.confirm==='회원 탈퇴'));
  await flush();
  assert.equal(els.source.value,'');
  assert.equal(els['share-stats'],undefined);
  console.log('PASS member UI mock: tab preferences, consented review, apply, no document history, privacy, support, navigation, sign-out');
})().catch(err=>{console.error(err);process.exitCode=1});
