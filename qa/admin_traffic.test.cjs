const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {randomUUID}=require('node:crypto');
const script=fs.readFileSync(require('node:path').join(__dirname,'../web_starter/static/traffic.js'),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function tab(options={}) {
  const req=[],listeners={},win={}, storage=options.storage||new Map();
  const input={checked:false,addEventListener:(k,v)=>listeners[k]=v}, label={hidden:true,querySelector:()=>input};
  const loc={origin:'https://factaiwrite.web.app',search:options.search||'',hash:options.hash||'#home'};
  const clock={now:options.now||10000000};
  const auth={user:null,profile:null,ready:true,available:true,onChange(fn){this.change=fn;},...options.auth};
  const ctx={window:{HWTServiceHealth:Promise.resolve(options.health||{traffic_collection:true,traffic_version:1}),HWTAuth:auth,
    FactSEO:{entry:()=>loc.hash.slice(1).split('?')[0]},addEventListener:(k,v)=>win[k]=v},navigator:options.nav||{},
    sessionStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
    document:{getElementById:()=>label,referrer:options.referrer||'',addEventListener:(k,v)=>listeners[k]=v},location:loc,
    Date:{now:()=>clock.now},URLSearchParams,URL,crypto:{randomUUID},fetch:async(url,opts)=>{req.push({url,opts,data:JSON.parse(opts.body)});return {ok:true};}};
  await vm.runInNewContext(script,ctx);
  return {req,storage,input,label,auth,clock,win,consent(v){input.checked=v;listeners.change();},route(v){loc.hash='#'+v;win.hashchange();},
    click(id='',extra={}){listeners.click({isTrusted:true,target:{closest:()=>({id,tagName:'BUTTON',type:'button',dataset:{},textContent:'비밀 문서 제목',classList:{contains:()=>false},...extra})}});}};
}
test('guest clicks distinguish CTA locations, examples and recovery without dynamic text',async()=>{
  const t=await tab();t.consent(true);
  for(const name of ['fa-open','fa-go'])t.click('',{tagName:'A',getAttribute:()=>'#editor',classList:{contains:k=>k===name},closest:()=>null});
  t.click('',{dataset:{example:'slides'}});
  t.click('',{tagName:'A',getAttribute:()=>'#login?find=password'});
  t.click('',{dataset:{example:'private'}});
  assert.deepEqual(t.req.filter(r=>r.data.kind==='click').map(r=>r.data.action),
    ['editor_top','editor_bottom','demo_slides','find_password','other_button']);
});
test('explicit consent counts the first view, refresh, real navigation and back without component/anchor duplicates',async()=>{
  const a=await tab({search:'?utm_source=naver&token=private'});assert.equal(a.req.length,0);
  a.consent(true);a.route('editor');a.route('source');a.route('guide');a.route('result');a.route('editor');
  assert.deepEqual(a.req.map(r=>r.data.kind+':'+r.data.page),['session_start:home','page_view:home','page_view:editor','page_view:result','page_view:editor']);
  const b=await tab({storage:a.storage,hash:'#editor'});
  assert.deepEqual(b.req.map(r=>r.data.kind),['page_view']);assert.equal(b.req[0].data.session_id,a.req[0].data.session_id);
  assert.equal(b.req[0].data.source,'naver');assert.equal(new Set([...a.req,...b.req].map(r=>r.data.event_id)).size,a.req.length+b.req.length);
  b.clock.now+=30*60000;b.click('review');assert.deepEqual(b.req.slice(-2).map(r=>r.data.kind),['session_start','click']);
  assert.notEqual(b.req.at(-1).data.session_id,a.req[0].data.session_id);
  b.consent(false);b.click('review');b.route('help');assert.equal(b.req.length,3);assert.equal(b.storage.size,0);
});
test('server auth determines stage; no identifiers, DOM text, raw referrers or URL parameters enter payloads',async()=>{
  const a=await tab({referrer:'https://m.search.naver.com/search?query=secret'});a.consent(true);
  assert.equal(a.req[0].data.source,'naver');
  a.auth.user={uid:'secret-user',getIdToken:async()=>'test-token'};a.click('review');await tick();
  const member=a.req.at(-1); assert.equal(member.opts.headers.Authorization,'Bearer test-token');assert.equal(member.data.action,'review');
  assert.equal(member.opts.referrerPolicy,'no-referrer');assert.equal(member.opts.credentials,'omit');assert.equal(member.url,'/api/traffic/events');
  assert.deepEqual(Object.keys(member.data).sort(),['version','consent_version','event_id','session_id','source','page','kind','action'].sort());
  a.auth.user=null;a.click('private-id');assert.equal(a.req.at(-1).data.action,'other_button');assert.equal(a.req.at(-1).opts.headers.Authorization,undefined);
  assert.ok(!JSON.stringify(a.req.map(r=>r.data)).match(/secret|private-id|비밀|test-token|https:/));
});
test('unknown or paid acquisition is bucketed and deceptive referrer hosts do not match',async()=>{
  for(const [search,referrer,source] of [['?utm_medium=cpc&utm_source=google','','paid_campaign'],['?utm_source=private','','other_campaign'],
    ['','https://google.com.example.org','other_referral'],['','','direct_or_unknown']]){
    const a=await tab({search,referrer});a.consent(true);assert.equal(a.req[0].data.source,source);
  }
});
test('no tracking for missing capability, tracking refusal, unready auth or admins',async()=>{
  for(const options of [{health:{}},{health:{traffic_collection:true}},{nav:{globalPrivacyControl:true}},{nav:{doNotTrack:'1'}},
    {auth:{ready:false}},{auth:{available:false}},{auth:{profile:{role:'admin'}}}]){
    const a=await tab(options);assert.equal(a.label.hidden,true);assert.equal(a.req.length,0);
  }
});
test('token failure and withdrawal during token lookup never send authenticated events as guest',async()=>{
  const a=await tab();a.consent(true);
  a.auth.user={getIdToken:async()=>{throw Error('expired')}};a.click('review');await tick();assert.equal(a.req.length,2);
  let resolve;a.auth.user={getIdToken:()=>new Promise(r=>{resolve=r})};a.click('copy');a.consent(false);resolve('late');await tick();assert.equal(a.req.length,2);
});
test('clicks and review milestones stay separate, duplicate milestones are suppressed',async()=>{
  const a=await tab();a.consent(true);a.click('review');
  for(const state of ['reviewed','reviewed','confirmed'])a.win['hwt-insights']({detail:{state}});
  assert.deepEqual(a.req.slice(2).map(r=>[r.data.kind,r.data.action]),[['click','review'],['milestone','reviewed'],['milestone','confirmed']]);
});
