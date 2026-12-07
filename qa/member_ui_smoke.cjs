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
const body=new Element(), changes={}, apiCalls=[];
const portal=els['portal-view'];
const id=k=>els[k]||[...portal.nodes(),...body.nodes()].find(e=>e.id===k);
const byText=t=>[...portal.nodes(),...body.nodes()].find(n=>n.textContent===t && n.tag==='button');
const limits={monthlyReviews:1,monthlyChars:20,maxCharsPerReview:15,maxDocuments:20,generation:false};
const usage={plan_code:'free',period:'2026-12',reset_at:'2027-01-01',limits_enforced:false,
  review_count:2,chars:30,reserved_count:0,limits};
const prefs={default_genre:'resume',protected_terms:['서울','부산'],allow_structure:true,generation_mode:'suggest'};
const consent={granted:true,current_policy_version:'2026-12-07'};
let doc, session;
const auth={ready:true,available:true,betaFree:true,user:{uid:'test',getIdToken:async()=>'mock'},
  profile:{uid:'test',username:'user',plan_code:'free'},onChange:fn=>session=fn,
  plans:async()=>[{name:'Free',prices:{monthly:0,yearly:0},limits,example:true}],
  async api(path,payload,method){
    apiCalls.push([path,payload,method]);
    if(path==='/api/account')return {deleted:true};
    if(path==='/api/usage')return usage;
    if(path.endsWith('/preferences'))return payload||prefs;
    if(path.endsWith('/consents'))return {consents:{document_storage:consent,feedback_stats:consent}};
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
const ctx={confirm:()=>true,document:{body,addEventListener(){},getElementById:id,createElement:t=>new Element(t),createTextNode:t=>String(t),
  querySelectorAll:()=>[],querySelector:()=>new Element(),activeElement:new Element()},
  location:{hash:'#editor',pathname:'/',search:''},history:{replaceState(){}},console,AbortController,crypto,performance,
  CustomEvent:class {constructor(type,options){this.type=type;this.detail=options?.detail}},
  clearTimeout,setTimeout:()=>0,requestAnimationFrame:fn=>fn(),
  scrollTo(){},dispatchEvent(event){changes[event.type]?.(event)},addEventListener:(k,fn)=>changes[k]=fn,HWTAuth:auth,
  async fetch(path,opts){
    if(path==='/api/health')return {ok:true,status:200,json:async()=>({status:'ok',engine_version:'5.0.0',service_version:'0.2.0',mode:'local_demo',accounts:'firebase'})};
    const input=JSON.parse(opts?.body||'{}');
    if(path==='/api/review'){
      assert.equal(opts.headers.Authorization,'Bearer mock');
      assert.deepEqual(input.required,['서울']);
    }
    const edit={id:'a'.repeat(24),rule:'test',reason:'명시적 회원 UI fixture',source:'rule',default_selected:true,
      structure:false,unit:0,paragraph:0,original:'서울',replacement:'서울입니다.',start:0,end:2,preview_start:0,preview_end:6};
    const generation={mode:input.generation_mode,status:input.generation_mode==='off'?'disabled':'complete',
      attempted:0,suggested:0,rejected:0,skipped:0,limit:12,max_unit_chars:180,budget_seconds:6,call_timeout_seconds:2,
      model_version:'style_generator_v50',model_sha256:null,failure:null,rejection_counts:{},skip_counts:{},
      semantic_equivalence_verified:false,human_review_required:true};
    const common={edits:[edit],checks:{valid:true},semantic_equivalence_verified:false,generation_mode:input.generation_mode,generation};
    const data=path==='/api/review'?{...common,original:input.text,version:'5.0.0',service_version:'0.2.0',offset_unit:'unicode_codepoint',
      source_sha256:'a'.repeat(64),output:input.text,preview:'서울입니다.',status:'review_required',applied:false,
      genre:input.genre,required:input.required,allow_structure:input.allow_structure,units:[],context:{}}:
      {...common,output:'서울입니다.',status:'user_selected',applied:true};
    return {ok:true,status:200,json:async()=>data};
  }};
ctx.window=ctx;
vm.createContext(ctx);
for(const f of ['editor-api.js','app.js','portal.js','import.js'])vm.runInContext(read(f),ctx,{filename:f});
async function route(name){
  ctx.location.hash='#'+name;changes.hashchange();await flush();
  assert(!portal.nodes().some(n=>n.textContent==='불러오지 못했습니다.'),name);
}
async function submit(key){await id(key).parentElement.parentElement.emit('submit')}
(async()=>{
  await flush();
  assert.equal(els.genre.value,'resume');
  els.source.value='서울';await els.source.emit('input');
  assert.equal(els.review.disabled,false);
  await els.review.emit('click');await els.accept.emit('click');
  assert.equal(els.copy.disabled,false);
  await els['share-stats'].emit('click');await byText('통계 전송').emit('click');
  const feedback=apiCalls.find(([path])=>path==='/api/feedback')[1];
  assert(!JSON.stringify(feedback).includes('서울'));
  assert.equal(feedback.events[0].decision,'accepted');
  await els['save-history'].emit('click');await submit('confirm-save');
  assert.equal(doc.selected_ids.length,1);
  await route('history');
  const open=()=>portal.nodes().find(e=>e.dataset.action==='open-document').emit('click');
  await open();await id('rename-document').emit('click');
  id('document-title-input').value='새 이름';await submit('confirm-rename');
  assert.equal(doc.title,'새 이름');
  await open();await id('reopen-document').emit('click');await id('confirm-reopen').emit('click');
  assert.equal(els.source.value,doc.text);assert(els.copy.disabled);
  await route('history');
  await open();await id('delete-document').emit('click');await submit('confirm-delete');
  assert.equal(doc,null);
  await route('settings');await byText('저장하고 적용').emit('click');
  assert(apiCalls.some(([p,b,m])=>m==='PUT'&&b.default_genre==='resume'));
  await route('privacy');await id('consent-document_storage').emit('click');
  await byText('삭제하고 철회').emit('click');
  assert(apiCalls.some(([p,b])=>b?.decision==='withdrawn'));
  await route('support?delete');assert.equal(id('ticket-subject').value,'개인정보 삭제 요청');
  id('ticket-message').value='테스트';await portal.querySelector('form').emit('submit');
  assert(apiCalls.some(([p,b])=>b?.category==='account'));
  for(const view of ['home','account','help','pricing','usage'])await route(view);
  usage.limits_enforced=true;await route('usage');
  assert(els.review.disabled && els.generator.disabled);
  usage.limits_enforced=false;await route('usage');
  assert(!els.review.disabled && !els.generator.disabled);
  await route('privacy');
  await byText('회원 탈퇴').emit('click');
  auth.reauthenticate=async pw=>assert.equal(pw,'mock-password');
  auth.signOut=async()=>{auth.user=null;auth.profile=null;session()};
  const modal=body.querySelector('dialog');
  id('leave-password').value='mock-password';
  id('leave-confirm').value='오타';
  await modal.querySelector('form').emit('submit');
  assert(!apiCalls.some(([p])=>p==='/api/account'));
  id('leave-confirm').value='회원 탈퇴';
  await modal.querySelector('form').emit('submit');
  assert(apiCalls.some(([p,b,m])=>p==='/api/account' && m==='DELETE' && b.confirm==='회원 탈퇴'));
  await flush();
  assert.equal(els.source.value,'');
  assert(els['share-stats'].hidden);
  console.log('PASS member UI mock: preferences, quota, review, accept, feedback, CRUD, consents, support, navigation, sign-out');
})().catch(err=>{console.error(err);process.exitCode=1});
