// See r56-member-README.md for options and offline prerequisites.
// Uses the actual app, Firebase client SDK, Firebase Admin, Auth + Firestore
// emulators and R56. No project credentials, deployments, PG calls or user data.
// Prerequisites: firebase-tools 16.0.1, firebase 12.6.0, playwright, Java 25,
// R56_FIRESTORE_JAR (the matching firebase-tools Firestore emulator), and
// R56_PYTHON (3.12+) with the service packages. Supply R56_ZIP as usual.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { cases } from './r56-member-cases.mjs';
import { createMemberGateway } from '../scripts/r56-member.mjs';
import { openMemberPool } from '../scripts/r56-pool.mjs';
import { runMemberReview } from '../scripts/r56-service.mjs';
import { reserveUsage } from '../scripts/r56-usage.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createApp } = require('firebase-tools/lib/emulator/auth/server');
const { SingleProjectMode } = require('firebase-tools/lib/emulator/auth');
const { firestore } = require('firebase-tools/lib/emulator/downloadableEmulatorInfo.json');
const root = fileURLToPath(new URL('../', import.meta.url));
const host = '127.0.0.1';
const projectId = 'demo-r56-' + randomBytes(5).toString('hex');
const children = new Set();
const authOnly = process.argv.includes('--auth-only');
const parallel = process.argv.includes('--parallel');
const isolation = process.argv.includes('--isolation');
const examples = process.argv.includes('--examples');
const texts = process.argv.includes('--texts');
const split = process.argv.includes('--split');
if(split)assert.ok(texts||process.argv.includes('--compare'));
const latency = process.argv.includes('--latency');
const hour = process.argv.includes('--hour');
const selection = process.argv.includes('--selection');
const compare = process.argv.includes('--compare');
const serve = process.argv.includes('--serve');
const idle = process.argv.includes('--idle');
const session = idle || process.argv.includes('--session');
assert.ok([authOnly, parallel, isolation, examples, texts, session, serve, latency, selection, hour, compare].filter(Boolean).length <= 1);
let passages;
if(texts){
  // Optional local QA corpus. Avoid putting prose in process arguments or
  // error messages, and keep it out of the fixture's Firestore collections.
  try {
    passages=JSON.parse(readFileSync(0,'utf8').replace(/^\uFEFF/,'')).map(entry=>
      typeof entry==='string'?{text:entry,genre:'general'}:{text:entry.text,genre:entry.genre});
    assert.ok(passages.length>0 && passages.every(({text,genre})=>
      typeof text==='string' && text.trim() && [...text].length<=1000 && text.isWellFormed() &&
      ['general','resume','academic','business'].includes(genre)));
  } catch { throw Error('Expected a UTF-8 JSON array of short test passages on stdin.'); }
}
const credits = idle ? 1 : hour ? 60 : session ? 40 : examples ? 32 : texts ? passages.length-1 :
  isolation ? 6 : selection ? 8 : 7;
const reviewPath = '/api/rank56';
let stage = 'setup';

// No inherited Firebase, Google, payment, proxy or application credentials.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|systemroot|windir|userprofile|home|temp|tmp|tmpdir|R56_PYTHON|R56_ZIP|R56_NODE)$/i.test(key)));
function start(exe, args, extra = {}) {
  const child = spawn(exe, args, { cwd: root, windowsHide: true, stdio: 'pipe', env: {...env, ...extra} });
  children.add(child);
  child.once('close', () => children.delete(child));
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  child.stderr.resume(); // Never forward credentials or content, even on assertion failures.
  return child;
}
process.once('exit', () => { for (const child of children) child.kill(); });
async function freePort() {
  const probe = createServer().listen(0, host);
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}
async function waitForLocalServer(processHandle,port,path) {
  for (let i=0; i<120 && processHandle.exitCode === null; i++) {
    try {
      const response = await fetch('http://' + host + ':' + port + path, { redirect:'error', signal:AbortSignal.timeout(1000) });
      await response.body?.cancel();
      if (response.ok) return host+':'+port;
    } catch { /* local process is still starting */ }
    await delay(150);
  }
  throw Error('local process unavailable');
}
async function startFirestore() {
  const jar = process.env.R56_FIRESTORE_JAR;
  const hash = createHash('sha256');
  for await (const part of createReadStream(jar)) hash.update(part);
  assert.equal(hash.digest('hex'), firestore.expectedChecksumSHA256);
  const port=await freePort();
  const processHandle = start(process.env.JAVA || 'java', ['-jar',jar,'--host',host,'--port',String(port),
    '--project_id',projectId,'--single_project_mode', 'true']);
  processHandle.stdout.resume();
  return waitForLocalServer(processHandle,port,'/');
}

// Start the existing account app unchanged. Only the emulator credential
// and a read-only counter for the old Python review functions are installed.
const launchBackend = String.raw`
import os, sys, uvicorn, firebase_admin
from firebase_admin import credentials
from google.auth.credentials import AnonymousCredentials
sys.path.insert(0, os.getcwd())
class Local(credentials.Base):
    def get_credential(self): return AnonymousCredentials()
firebase_admin.initialize_app(Local(), {"projectId": os.environ["GCLOUD_PROJECT"]})
from web_starter import app as service
m = sys.monitoring
m.use_tool_id(3, "old engine probe")
m.register_callback(3, m.events.PY_START, lambda *_: os.write(1, b"LEGACY\n"))
for fn in (service.review, service.rule_review):
    m.set_local_events(3, fn.__code__, m.events.PY_START)
uvicorn.run(service.app, host="127.0.0.1", port=int(sys.argv[1]), access_log=False, log_level="warning")
`;

async function startService(authHost, firestoreHost) {
  assert.ok(projectId.startsWith('demo-r56-'));
  assert.ok([authHost,firestoreHost].every(addr=>/^127\.0\.0\.1:\d+$/.test(addr)));
  const emulatorEnv = {
    GCLOUD_PROJECT:projectId, GOOGLE_CLOUD_PROJECT:projectId,
    FIREBASE_AUTH_EMULATOR_HOST:authHost, FIRESTORE_EMULATOR_HOST:firestoreHost
  };
  Object.assign(process.env, emulatorEnv);
  delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
  delete process.env.FIREBASE_CONFIG;
  const { initializeApp, deleteApp } = require('firebase-admin/app');
  const { getAuth } = require('firebase-admin/auth');
  const { getFirestore, FieldValue } = require('firebase-admin/firestore');
  const admin = initializeApp({projectId});
  const auth = getAuth(admin), db = getFirestore(admin);
  const stats = {runs:0, legacy:0, injected:0, active:0, peak:0, cancelled:0};
  const errors = [], markers = new Set(['private_failure_marker', '가'.repeat(24)]);
  const mark = text => {
    if(text){
      markers.add(text.slice(0,24));
      markers.add(text.slice(-24));
    }
  };
  let serverLog='', inject=false, timeout=30000, child, front, pool;
  const observe=(event,data)=>{
    if(event==='legacy')stats.legacy++;
    if(event==='rejected')errors.push(data.body);
  };
  async function review(payload, signal) {
    mark(payload.text);
    if(inject){
      inject=false;
      stats.injected++;
      throw Error('private_failure_marker');
    }
    stats.runs++;
    stats.active++;
    stats.peak=Math.max(stats.peak,stats.active);
    try {
      const result=await runMemberReview(payload,signal,pool);
      mark(result.preview);
      mark(result.rewrite?.preview);
      for(const choice of result.choices)mark(choice.sentence);
      return result;
    } finally {
      if(signal.aborted)stats.cancelled++;
      stats.active--;
    }
  }

  async function audit() {
    const docs=[], statuses=[];
    async function scan(parent) {
      for(const collection of await parent.listCollections()){
        const snapshot=await collection.get();
        for(const doc of snapshot.docs){
          const value=doc.data();
          assert.ok(!['text','original','preview','edits','rewrite','choices','audit56'].some(k=>Object.hasOwn(value,k)));
          docs.push(value);
          if(collection.id==='usageReservations')statuses.push(value.status);
          await scan(doc.ref);
        }
      }
    }
    await scan(db);
    const serialized=JSON.stringify(docs)+serverLog+errors.join('');
    assert.ok(docs.length && ![...markers].some(value=>serialized.includes(value)));
    return {...stats,succeeded:statuses.filter(x=>x==='succeeded').length,
      released:statuses.filter(x=>x==='released').length,reservations:statuses.length,
      documentsChecked:docs.length,errorsChecked:errors.length};
  }
  async function send(command, details) {
    if(command==='seed'||command==='refill'){
      const {docs}=await db.collection('users').get();
      assert.equal(docs.length,1);
      assert.equal(docs[0].get('status'),'active');
      await docs[0].ref.update({reviewCredits:command==='refill'?4:credits});
    } else if(command==='abandon'){
      // Simulate a process stop after an actual Firestore reserve. Only the
      // timestamp of this disposable emulator reservation is advanced in age.
      const {uid,usage}=details, key=randomUUID().replaceAll('-','');
      const params={db,FieldValue,uid,key,usage,chars:72};
      const lateFinish=await reserveUsage(params);
      await assert.rejects(reserveUsage({...params,key:randomUUID().replaceAll('-','')}),{status:429});
      const ref=db.collection('usageReservations').doc(uid+'_'+key);
      await ref.update({createdAt:new Date(Date.now()-660000)});
      return async ()=>{
        assert.equal(await lateFinish(true),false);
        const doc=await ref.get();
        assert.equal(doc.get('status'),'released');
        assert.equal(doc.get('errorCategory'),'hold_expired');
      };
    } else if(command==='fail')inject=true;
    // A prewarmed 500-character review can finish within 650 ms. Force an
    // early abort in this fixture only, while the real worker is still busy.
    else if(command==='timeout')timeout=25;
    else if(command==='restore')timeout=30000;
    else if(command==='state')return {...stats};
    else if(command==='audit')return audit();
    else throw Error('unknown fixture command');
  }
  async function close() {
    if(front?.listening){
      front.close();
      front.closeAllConnections();
    }
    if(child && child.exitCode===null){
      child.kill();
      await Promise.race([once(child,'close'), delay(3000,undefined,{ref:false})]);
    }
    await pool?.close();
    await db.terminate();
    await deleteApp(admin);
  }
  try {
    await db.collection('plans').doc('free').set({active:true,limits:{
      monthlyReviews:(serve||latency)?20:1, monthlyChars:(serve||latency)?20000:1000, maxCharsPerReview:1000
    }});
    const backendPort=await freePort();
    child=start(process.env.R56_PYTHON||'python', ['-I','-B','-X','utf8','-c',launchBackend,String(backendPort)],{
      ...emulatorEnv,HWT_ACCOUNTS:'firebase',HWT_DEPLOYMENT:'local',HWT_PAYMENTS:'off'
    });
    child.stderr.setEncoding('utf8').on('data',chunk=>{serverLog+=chunk;});
    createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',line=>{
      if(line==='LEGACY')stats.legacy++;
      else serverLog+=line;
    });
    await waitForLocalServer(child,backendPort,'/api/health');
    if (!authOnly) pool=await openMemberPool();
    front=createMemberGateway({backendPort,db,auth,FieldValue,emulator:{authHost,projectId},
      ...(serve?{review:(payload,signal)=>runMemberReview(payload,signal,pool)}:{observe,timeoutMs:()=>timeout,review})});
    if(split){
      // Exercise Hosting's two independent backends on loopback. Real SDK,
      // real HTTP, real emulator reservations. No hosted user or browser data.
      const account=front;
      const accountReader=async(path,authorization,signal)=>{
        assert.ok(['/api/health','/api/usage'].includes(path));
        const result=await fetch('http://'+host+':'+backendPort+path,{signal,redirect:'error',
          headers:authorization?{authorization}:{}});
        assert.ok(result.ok);
        return result.json();
      };
      const engine=createMemberGateway({db,auth,FieldValue,observe,review,accountReader});
      front=createHttpServer(async(req,res)=>{
        if(req.url==='/api/health'){
          const info=await accountReader('/api/health');
          res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
          return res.end(JSON.stringify({...info,mode:'hosted_demo'}));
        }
        if(!req.url.startsWith('/api/rank56'))return account.emit('request',req,res);
        if(req.method==='POST'){
          assert.equal(req.headers.origin,'http://'+host+':'+front.address().port);
          req.headersDistinct.origin=['https://factaiwrite.web.app'];
        }
        engine.emit('request',req,res);
      });
    }
    if (!serve) front.prependListener('request',req=>{
      const token=req.headers.authorization?.split(' ')[1];
      if(token)markers.add(token);
    });
    front.listen(Number(process.env.R56_PORT || 0),host);
    await once(front,'listening');
    if(!serve)console.log('Local test editor  http://'+host+':'+front.address().port+'/#editor');
    return {origin:'http://'+host+':'+front.address().port,send,close};
  } catch(error) {
    await close();
    throw error;
  }
}

async function login(page, origin) {
  const $ = s => page.locator(s);
  const name = 'local' + randomBytes(5).toString('hex'), pass = randomBytes(18).toString('hex');
  stage = 'load editor';
  await page.goto(origin+'/#editor');
  await page.waitForFunction(()=>window.HWTAuth?.ready);
  assert.ok(await page.evaluate(()=>window.HWTAuth.available && !window.HWTAuth.localDemo));
  assert.ok(await $('#source').evaluate(el=>el.readOnly));
  stage = 'sign up';
  await $('#account-link').click();
  await $('#login-dialog a[href="#signup"]').first().click();
  await $('#auth-name').fill('로컬검증');
  await $('#auth-id').fill(name);
  await $('#auth-email').fill(name+'@example.test');
  await $('#auth-password').fill(pass);
  await $('#auth-confirm-password').fill(pass);
  await $('[name=age_15_or_older]').check();
  await $('[name=terms_agreed]').check();
  const session = () => page.waitForResponse(r=>r.url()===origin+'/api/session');
  const signup = session();
  await $('#auth-submit').click();
  const created = await signup;
  assert.equal(created.status(),200);
  assert.equal((await created.json()).created,true);
  await page.waitForFunction(()=>window.HWTPortal.canReview() && location.hash==='#editor');
  stage = 'sign out';
  await $('#account-link').click();
  await $('#account-tab-security').click();
  await $('#logout-session').click();
  await $('#confirm-real-logout').click();
  await page.waitForFunction(()=>!window.HWTAuth.user && location.hash==='#editor');
  stage = 'sign in';
  await $('#account-link').click();
  await $('#auth-id').fill(name);
  await $('#auth-password').fill(pass);
  const signedIn = session();
  await $('#auth-submit').click();
  const verified = await signedIn;
  assert.equal(verified.status(),200);
  assert.equal((await verified.json()).created,false);
  await page.waitForFunction(()=>window.HWTPortal.canReview() && !document.querySelector('#source').readOnly);
  assert.ok(await page.evaluate(()=>!window.HWTAuth.localDemo && window.HWTAuth.profile.role==='member'));
}

const readUsage = page => page.evaluate(()=>window.HWTAuth.api('/api/usage',undefined,'GET'));

// Read only the supplied verification JSON, in memory and only in this QA
// process. The service receives a document, never the expected response.
function readExamples() {
  const read = String.raw`
import hashlib, json, os, zipfile
path=os.environ["R56_ZIP"]
with open(path,"rb") as raw:
    assert hashlib.file_digest(raw,"sha256").hexdigest()=="b777b3be6ee6d70ea10b856355cb2ce0526f1b4ef81969d88b957191f5867d4e"
with zipfile.ZipFile(path) as z:
    print(json.dumps([json.loads(z.read("HWT_WORK_HANDOFF/verification/"+name+".json")) for name in ("samples","results56")],ensure_ascii=False))
`;
  const [inputs,expected]=JSON.parse(execFileSync(process.env.R56_PYTHON||'python',
    ['-I','-B','-X','utf8','-c',read],{env,windowsHide:true,maxBuffer:2*1024*1024}));
  assert.equal(inputs.length,33);
  assert.equal(expected.length,inputs.length);
  return inputs.map(({text,genre},i)=>({text,genre,audit:expected[i]}));
}

async function reviews(page, {origin,send}, requests, failures) {
  const $ = s => page.locator(s);
  const keys = new Set();
  let count=0, chars=0, paidChars=0, firstKey;
  const health = await page.evaluate(()=>window.HWTServiceHealth);
  assert.equal(health.accounts,'firebase');
  assert.equal(health.review_engine,split?undefined:'rank56');
  if(split)await page.waitForFunction(()=>window.HWTEditor.usesR56);
  assert.equal(health.payments,'off');
  assert.equal(await $('#rank56-summary').count(),0);
  assert.deepEqual(await $('#genre option').evaluateAll(options=>options.map(o=>[o.value,o.textContent])),
    [['general','일반 문서'],['blog','블로그'],['cv','이력서'],['business','업무 문서'],['academic','논문']]);
  // Observe the text given to the Clipboard API without touching the user's clipboard.
  await page.evaluate(()=>{
    navigator.clipboard.writeText = async value => {
      window.copiedPreview = value===document.querySelector('#preview').textContent;
    };
  });
  async function usage() {
    const u=await readUsage(page);
    assert.ok(u.limits_enforced);
    assert.equal(u.review_count,count);
    assert.equal(u.chars,chars);
    assert.equal(u.credit_chars,paidChars);
    assert.equal(u.credit_reviews,Math.max(0,count-1));
    assert.equal(u.review_credits,credits-Math.max(0,count-1));
    assert.equal(u.reserved_count,0);
    assert.equal(u.reserved_credits,0);
  }
  async function submit(label,text,genre,{required=[],expected,audit,cancel=false,rejection=[],
                                          upload=false,stay=false,compose=false,checkSelection}={}) {
    stage=label+' input';
    const size=[...text].length, before=requests.length;
    if(compose){
      await $('#clear').click();
      await $('#editor-view[data-stage="compose"]').waitFor();
      assert.equal(await $('#source').inputValue(),'');
      await $('#source').fill(text);
      assert.equal(await $('#genre').inputValue(),genre);
    }else{
      if(upload){
        stage='file picker after settings';
        await $('#editor-view[data-stage="input"]').waitFor();
        const [picker]=await Promise.all([page.waitForEvent('filechooser'),$('#pick').click()]);
        page.once('dialog',async dialog=>{
          if(dialog.type()==='confirm' && dialog.message().includes('파일의 본문으로'))await dialog.accept();
          else await dialog.dismiss();
        });
        await picker.setFiles({name:'member.txt',mimeType:'text/plain',
          buffer:Buffer.from(text.replaceAll('\n','\r\n'))});
        stage='file reader';
        await page.waitForFunction(()=>document.querySelector('#file-note').textContent.includes('1,000자 불러옴'));
        assert.ok(await $('#source').inputValue()===text);
      }else await $('#source').fill(text);
      await $('#genre').selectOption(genre==='resume'?'cv':genre);
    }
    const action=compose?$('#accept'):$('#review');
    if(cancel){
      await action.click();
      await $('#confirm-review').waitFor();
      await page.keyboard.press('Escape');
      await $('#portal-dialog').waitFor({state:'hidden'});
      await usage();
      assert.equal(requests.length,before);
    }
    stage=label+' confirm';
    await action.click();
    await $('#confirm-review').waitFor();
    assert.equal(requests.length,before);
    const reply=page.waitForResponse(r=>r.url()===origin+reviewPath,{timeout:48000});
    const start=Date.now();
    await $('#confirm-review').click();
    const response=await reply, req=response.request(), headers=await req.allHeaders();
    stage=label+' request';
    assert.equal(requests.length,before+1);
    assert.equal(req.method(),'POST');
    assert.ok(headers.authorization?.startsWith('Bearer '));
    assert.ok(!headers.cookie);
    assert.equal(headers['x-ai-consent'],'review-once-v1');
    const key=headers['idempotency-key'];
    assert.ok(typeof key==='string' && /^[a-z0-9-]{8,64}$/i.test(key) && !keys.has(key));
    firstKey??=key;
    keys.add(key);
    const body=req.postDataJSON();
    assert.deepEqual(Object.keys(body).sort(),['genre','required','text']);
    assert.ok(body.text===text && body.genre===genre && JSON.stringify(body.required)===JSON.stringify(required));
    assert.equal(response.headers()['cache-control'],'no-store');
    stage=label+' response '+response.status();
    if(rejection.length){
      assert.ok(rejection.includes(response.status()));
      await page.waitForFunction(()=>document.querySelector('#badge').textContent.includes('실패'));
      assert.ok(await $('#source').inputValue()===text);
      assert.equal(await $('#preview u').count(),0);
      await usage();
      return;
    }
    assert.equal(response.status(),200);
    const data=await response.json(), {analysis,audit56:a,edits,preview}=data;
    await $('#editor-view[data-stage="review"]').waitFor();
    const wall=Date.now()-start;
    assert.equal(data.engine,'rank56');
    assert.equal(analysis.rank56Calls,1);
    assert.ok(analysis.models.document>0);
    assert.ok(Array.isArray(a.rows) && a.rows.length===analysis.rows.length);
    assert.ok(typeof a.preview==='string' && typeof a.alternative==='string');
    assert.ok(Number.isInteger(a.generated56));
    for (const field of ['warnings56','previewIds','detected56']) assert.ok(Array.isArray(a[field]));
    if(audit) for (const field of ['rows','preview','alternative','previewIds','warnings56','generated56','detected56']){
      stage=label+' audit.'+field;
      assert.ok(isDeepStrictEqual(a[field],audit[field]));
    }
    stage=label+' displayed response';
    const coverage=await page.evaluate(()=>window.HWTEditor.modelCoverage()?.textContent);
    assert.ok(coverage.includes('분석 문장 '+a.rows.length+'개'));
    assert.ok(coverage.includes('신규 생성 '+a.generated56+'개'));
    assert.ok(data.original===text && (expected===undefined || preview===expected));
    const style=a.rows.some(r=>r.issues.some(k=>['abstract','phrase','opening','주어 반복'].includes(k)));
    const gain=edits.length<5 && data.rewrite?.edits.some(e=>!('id' in e) && e.rule!=='decoder42_pause');
    const recommended=(!edits.length || style || gain) && data.rewrite?.status==='pass' && !data.rewrite.composition_check;
    const initial=recommended?data.rewrite:data;
    assert.equal(await $('#preview').textContent(),initial.preview);
    assert.ok(Array.isArray(edits) && edits.every(edit=>edit.state==='pass'));
    assert.ok(initial.edits.every(edit=>edit.state==='pass'));
    assert.equal(await $('#preview u').count(),initial.edits.length);
    assert.equal(await $('#list [role=checkbox]').count(),recommended?0:edits.length);
    const changed=new Set(initial.edits.flatMap(e=>Array.from({length:e.last-e.n+1},(_,i)=>i+e.n)));
    assert.equal(analysis.changed,changed.size);
    assert.ok(coverage.includes('변경 '+changed.size+'개'));
    assert.equal(await $('.r56-sentences li').count(),a.rows.length);
    assert.equal(await $('.r56-intent button[aria-pressed=false]').count(),data.choices.length);
    if(recommended)assert.equal(await $('#r56-whole').getAttribute('aria-pressed'),'true');
    if(data.rewrite?.extended_search){
      assert.ok(recommended && gain);
      assert.ok(await $('.r56-style-note').isVisible());
      await $('#r56-basic').click();
      assert.equal(await $('#preview').textContent(),preview);
      assert.equal(await $('.r56-style-note').isVisible(),false);
      await $('#r56-whole').click();
      assert.equal(await $('#preview').textContent(),initial.preview);
    }
    if(count===0){
      const widthOk=()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1);
      assert.ok(await widthOk());
      await page.setViewportSize({width:390,height:844});
      assert.ok(await widthOk());
      await page.setViewportSize({width:1280,height:960});
    }
    assert.ok(await page.evaluate(()=>{
      const saved=JSON.stringify([localStorage,sessionStorage]);
      return !['#source','#preview'].some(id=>{
        const el=document.querySelector(id);
        return saved.includes((el.value || el.textContent).slice(0,24));
      });
    }));
    count++;
    chars+=size;
    if(count>1) paidChars+=size;
    await usage();
    stage=label+' choices';
    if(texts || examples){
      const buttons=$('.r56-intent button');
      for(const [i,choice] of data.choices.entries()){
        const button=buttons.nth(i);
        await button.click();
        assert.equal(await button.getAttribute('aria-pressed'),'true');
        const chars=[...text];
        for(const e of [...initial.edits,choice].sort((a,b)=>b.start-a.start)){
          assert.equal(chars.slice(e.start,e.end).join(''),e.original);
          chars.splice(e.start,e.end-e.start,...e.replacement);
        }
        assert.equal(await $('#preview').textContent(),chars.join(''));
        await button.click();
        assert.equal(await $('#preview').textContent(),initial.preview);
      }
      await usage();
    }
    if(checkSelection){
      await checkSelection(data);
      await usage();
    }else if((texts || examples) && (edits.length || data.rewrite)){
      const proposal=data.rewrite?.preview??preview;
      assert.equal(await $('#r56-whole').textContent(),data.rewrite?'문단 재작성':'문단별 비교');
      await $('#r56-whole').click();
      if(data.rewrite){
        const {checkCombinations,confirmPlan}=await import('./r56-member-selection.mjs');
        await confirmPlan(page,text,data.rewrite);
        await checkCombinations(page,text,data);
        console.log('PASS paragraph combinations',data.rewrite.combinations);
      }else assert.equal(await $('#preview').textContent(),proposal);
      await $('#r56-basic').click();
      assert.ok(await $('#preview').textContent()===preview);
      await $('#r56-whole').click();
      await $('#accept').click();
      await $('#editor-view[data-stage="done"]').waitFor();
      assert.ok(await $('#preview').textContent()===proposal);
      await usage();
    }else if(!initial.edits.length && data.choices.length && (texts || examples)){
      const chars=[...text];
      for(const choice of data.choices.toReversed()){
        assert.equal(chars.slice(choice.start,choice.end).join(''),choice.original);
        chars.splice(choice.start,choice.end-choice.start,...choice.replacement);
      }
      for(const button of await $('.r56-intent button').all())await button.click();
      await $('#accept').click();
      await $('#editor-view[data-stage="done"]').waitFor();
      assert.equal(await $('#preview').textContent(),chars.join(''));
      await usage();
    }else if(edits.length){
      if(recommended){
        await $('#r56-basic').click();
        assert.equal(await $('#preview').textContent(),preview);
      }
      const row=$('#list [role=checkbox]').first();
      await row.press('Space');
      assert.ok(await $('#preview').textContent()!==preview);
      await row.press('Enter');
      assert.ok(await $('#preview').textContent()===preview);
      await $('#accept').click();
      await $('#editor-view[data-stage="done"]').waitFor();
      assert.ok(await $('#preview').textContent()===preview);
      assert.equal(await $('#list [role=checkbox]').count(),0);
    }
    stage=label+' copy';
    await page.evaluate(()=>{window.copiedPreview=false;});
    await $('#copy').click();
    assert.ok(await page.evaluate(()=>window.copiedPreview));
    assert.equal(await $('#save-history,.history-save-row,[href="#history"],#confirm-save').count(),0);
    assert.ok(await page.evaluate(()=>typeof window.HWTPortal.saveDocument==='undefined'));
    if(!stay){
      await $('#sample-back').click();
      await $('#editor-view[data-stage="input"]').waitFor();
    }
    assert.equal(requests.length,before+1);
    console.log('PASS',label,JSON.stringify({
      size,genre,posts:1,rank56:analysis.rank56Calls,models:analysis.models,
      sentences:a.rows.length,detected:analysis.detected,candidates:analysis.candidates,held:analysis.held,
      retry:analysis.retry,edits:edits.length,recommended:initial.edits.length,paragraphs:data.rewrite?.changed||0,choices:data.choices.length,
      changedSentences:analysis.changed,generated:a.generated56,
      warnings:a.warnings56.length,nativeMatchesEditor:a.preview===preview,engineMs:analysis.elapsed,wallMs:wall
    }));
    return initial.preview;
  }
  stage='starting usage';
  await usage();
  if(selection || hour || compare){
    const {checkSelections,checkCorpus,checkRoutes}=await import('./r56-member-selection.mjs');
    if(selection){
      stage='member review routing';
      await checkRoutes({page,origin,requests});
      await usage();
    }
    const result=compare?await checkCorpus({page,submit}):await checkSelections({page,submit,hour,failures});
    stage='selection final audit';
    const stats=await send('audit');
    assert.equal(stats.runs,count);
    assert.equal(stats.succeeded,count);
    assert.equal(stats.reservations,count);
    assert.equal(stats.active+stats.legacy+stats.released+stats.errorsChecked,0);
    assert.equal(requests.length,count);
    assert.ok(requests.every(path=>path===reviewPath));
    assert.deepEqual(failures,[]);
    console.log('PASS member selection',JSON.stringify({...stats,...result,chars,paidChars,external:0}));
    return stats;
  }
  if(examples || texts){
    const batch=examples?readExamples():passages;
    let unchanged=0;
    for(const [i,{text,genre,audit}] of batch.entries()){
      const output=await submit((examples?'example-':'text-')+(i+1),text,genre,{audit});
      if(output===text)unchanged++;
      assert.deepEqual(failures,[]);
    }
    const stats=await send('audit');
    assert.equal(stats.runs,batch.length);
    assert.equal(stats.succeeded,batch.length);
    assert.equal(stats.reservations,batch.length);
    assert.equal(stats.active+stats.legacy+stats.released+stats.errorsChecked,0);
    assert.ok(requests.every(path=>path===reviewPath));
    console.log('PASS supplied cases through authenticated editor',JSON.stringify({...stats,chars,paidChars,unchanged,
      ...(examples?{auditFieldsPerCase:7}:{}),external:0}));
    return stats;
  }
  // Exercise normal SDK refresh by keeping a real signed-in tab open across
  // the original emulator token's expiration. No clock or token manipulation.
  if(session){
    const tokenTime=()=>page.evaluate(async()=>{
      const info=await window.HWTAuth.user.getIdTokenResult();
      return {issued:Date.parse(info.issuedAtTime),expires:Date.parse(info.expirationTime)};
    });
    const initial=await tokenTime(), start=Date.now(), samples=Object.entries(cases);
    for(let i=0;i<=credits;i++){
      // The idle tab has no user actions from its first response until two
      // minutes after token expiry. The active tab instead submits every 2 min.
      const next = idle ? initial.expires+120000 : start+i*120000;
      if(i)await delay(Math.max(0,next-Date.now()));
      const [genre,text]=idle && i ? ['academic',cases.academic] : samples[i%samples.length];
      await submit('session-'+(i+1),text,genre,{expected:text.replace('확인햇습니다','확인했습니다')});
      assert.deepEqual(failures,[]);
    }
    stage='session renewal and final audit';
    const now=await tokenTime(), stats=await send('audit');
    assert.ok(Date.now()>initial.expires && now.issued>initial.issued && now.expires>Date.now());
    assert.equal(stats.runs,count);
    assert.equal(stats.succeeded,count);
    assert.equal(stats.reservations,count);
    assert.equal(stats.active+stats.legacy+stats.released+stats.errorsChecked,0);
    assert.ok(requests.every(path=>path===reviewPath));
    console.log('PASS session renewal',JSON.stringify({...stats,chars,paidChars,
      durationMs:Date.now()-start,idle,tokenRenewed:true,external:0}));
    return stats;
  }
  stage='local file and input limits';
  const hint='TXT · DOCX · PDF · 10MB 이하 · 최대 1,000자';
  const draft='이 원문은 그대로 유지됩니다.';
  await $('#source').fill(draft);
  for(const [buffer,message] of [
    [Buffer.from('😀'.repeat(1001)),'최대 1,000자까지 교정할 수 있습니다. 문서를 나누어 다시 열어 주세요.'],
    [Buffer.alloc(10*1024*1024+1),'10MB 이하의 파일을 선택해 주세요.']
  ]){
    assert.equal((await $('#file-note').innerText()).trim(),hint);
    const [alert]=await Promise.all([
      page.waitForEvent('dialog').then(async dialog=>{
        const result=[dialog.type(),dialog.message()];
        await dialog.accept();
        return result;
      }),
      $('#upload').setInputFiles({name:'too-long.txt',mimeType:'text/plain',buffer})
    ]);
    assert.deepEqual(alert,['alert',message]);
    await $('#pick:enabled').waitFor();
    assert.equal(await $('#source').inputValue(),draft);
    assert.equal((await $('#file-note').innerText()).trim(),hint);
  }
  const warnings=[];
  const recordWarning=async dialog=>{
    warnings.push([dialog.type(),dialog.message()]);
    await dialog.dismiss();
  };
  page.on('dialog',recordWarning);
  try{
    await $('#source').fill('가'.repeat(1000));
    assert.ok(await $('#review').isEnabled());
    assert.equal(warnings.length,0);
    await $('#source').press('End');
    await $('#source').press('a');
    const warning=['alert','최대 1,000자까지 교정할 수 있습니다. 문서를 나누어 입력해 주세요.'];
    assert.deepEqual(warnings,[warning]);
    assert.ok(await $('#review').isDisabled());
    await $('#source').press('b');
    assert.equal(warnings.length,1);
    await $('#source').fill('가'.repeat(1000));
    assert.ok(await $('#review').isEnabled());
    await $('#source').fill('가'.repeat(1001));
    assert.deepEqual(warnings,[warning,warning]);
    assert.equal(await $('#source').inputValue(),'가'.repeat(1001));
    assert.ok(await $('#review').isDisabled());
  }finally{
    page.off('dialog',recordWarning);
  }
  assert.equal(requests.length,0);
  const first='업무 자료가 준비되엇습니다. 검토 내역을 확인햇습니다. 작업을 진행할 떄 누락된 항목을 읽어 봅니다. 우리는 함께 성장할수 있는 팀을 만듭니다.';
  await submit('member',first,'resume',{cancel:true,expected:first.replace('되엇','되었').replace('확인햇','확인했')
    .replace('떄','때').replace('성장할수','성장할 수')});
  stage='replay and authorization';
  const rejected=await page.evaluate(async key=>{
    const headers={'Content-Type':'application/json','Idempotency-Key':key,'X-AI-Consent':'review-once-v1',
      Authorization:'Bearer '+await window.HWTAuth.user.getIdToken()};
    const statuses=[];
    for (const missing of ['duplicate','Authorization','X-AI-Consent','oversized']) {
      const copy={...headers};
      delete copy[missing];
      const text=missing==='oversized'?'가'.repeat(1001):document.querySelector('#source').value;
      const r=await fetch('/api/rank56',{method:'POST',headers:copy,body:JSON.stringify({text,genre:'resume',required:[]})});
      statuses.push(r.status);
    }
    return statuses;
  },firstKey);
  assert.deepEqual(rejected,[409,401,403,422]);
  await usage();
  await send('fail');
  await submit('failure',first,'resume',{rejection:[503]});
  console.log('PASS missing auth and consent, replay, 1001 limit, release after failed engine');
  for (const [genre,text] of Object.entries(cases)) {
    assert.equal([...text].length,500);
    await submit(genre,text,genre,{expected:text.replace('확인햇습니다','확인했습니다')});
  }
  const plain='토요일 아침에 우산을 들고 시장에 갔습니다. 시장 입구에서 친구를 만났습니다. 함께 국수를 먹고 집에 돌아왔습니다.';
  await submit('unchanged',plain,'general',{expected:plain,stay:true});
  const next='😀 목차  \n직원은 명단을 사전에 미리 확인했습니다. \n결론   ';
  await submit('compose',next,'general',{compose:true,cancel:true,expected:next.replace('사전에 ','')});
  console.log('PASS in-place review button, cancelled consent and whitespace-preserving preview');
  stage='protected terms';
  const term='사전에 미리';
  await page.evaluate(()=>{location.hash='settings';});
  await $('#pref-terms').fill(term);
  await page.getByRole('button',{name:'이 탭에 적용'}).click();
  const facts='🙂 2026년 5월 17일 한빛정밀과 김서윤은 서울에서 1,250건의 기록을 확인했습니다.';
  const intro=facts+' 직원은 명단을 '+term+' 확인했습니다.\n';
  const limit=[...(intro+cases.business+'\n'+cases.general)].slice(0,999).join('')+'.';
  assert.equal([...limit].length,1000);
  const output=await submit('limit',limit,'general',{required:[term],upload:true});
  assert.ok(output.includes(facts) && output.includes(term));
  console.log('PASS 1001-character input and file blocked locally, 1000-character file reviewed after consent');
  await submit('out of credits',plain,'general',{rejection:[429]});
  stage='final audit';
  const stats=await send('audit');
  assert.equal(stats.runs,count);
  assert.equal(stats.legacy,0);
  assert.equal(stats.injected,1);
  assert.equal(stats.succeeded,count);
  assert.equal(stats.released,1);
  assert.equal(stats.reservations,count+1);
  assert.equal(stats.errorsChecked,6);
  assert.ok(requests.every(path=>path===reviewPath));
  assert.deepEqual(failures,[]);
  console.log('PASS member quota and privacy',JSON.stringify({...stats,chars,paidChars,external:0}));
  return stats;
}

// Extra load cases run only after the measured single-document cases. All
// tabs share the same emulator account, so the last credit cannot be spent twice.
async function concurrentReviews(page, {origin,send}, requests, failures, before) {
  const uid=await page.evaluate(()=>window.HWTAuth.user.uid);
  const inputs=[
    {label:'cv',genre:'resume',text:'직원은 명단을 사전에 미리 확인했습니다.'},
    {label:'blog',genre:'general',text:'동료는 명단을 사전에 미리 확인했습니다.'},
    {label:'business',genre:'business',text:'담당자는 명단을 사전에 미리 확인했습니다.'}
  ];
  const waitUntil=async check=>{
    for(let n=0;n<100;n++){
      if(await check())return;
      await delay(80);
    }
    throw Error('condition not met');
  };
  async function restored(tab) {
    await tab.waitForFunction(()=>window.HWTPortal?.canReview());
    assert.ok(await tab.evaluate(id=>window.HWTAuth.profile.uid===id && !window.HWTAuth.localDemo,uid));
    assert.ok(await tab.locator('#source').inputValue()==='');
  }
  async function prepare(tab,index=0) {
    if(await tab.locator('#sample-back').isVisible()) await tab.locator('#sample-back').click();
    await tab.locator('#source').fill(inputs[index].text);
    await tab.locator('#genre').selectOption(inputs[index].label);
    await tab.locator('#review').click();
    await tab.locator('#confirm-review').waitFor();
  }
  async function batch(tabs,sorted) {
    const at=requests.length;
    await Promise.all(tabs.map(prepare));
    const statuses=await Promise.all(tabs.map(async (tab,index)=>{
      const {text,genre}=inputs[index];
      const [response]=await Promise.all([
        tab.waitForResponse(r=>r.url()===origin+reviewPath,{timeout:48000}),
        tab.locator('#confirm-review').click()
      ]);
      const body=response.request().postDataJSON();
      assert.ok(body.text===text && body.genre===genre);
      if(response.ok()){
        assert.equal((await response.json()).analysis.rank56Calls,1);
        await tab.locator('#editor-view[data-stage="review"]').waitFor();
        assert.ok(await tab.locator('#preview').textContent()===text.replace('사전에 ',''));
      } else {
        await tab.waitForFunction(()=>document.querySelector('#badge').textContent.includes('실패'));
        assert.ok(await tab.locator('#source').inputValue()===text);
      }
      return response.status();
    }));
    assert.deepEqual(statuses.sort(),sorted);
    assert.equal(requests.length,at+tabs.length);
  }
  stage='cancel in flight and recover session';
  await send('refill');
  await prepare(page);
  await page.locator('#confirm-review').click();
  await waitUntil(async()=>(await send('state')).active===1);
  assert.equal((await readUsage(page)).reserved_credits,1);
  await page.reload();
  await restored(page);
  await waitUntil(async()=>(await readUsage(page)).reserved_count===0);
  const recovered=await readUsage(page);
  assert.equal(recovered.review_credits,4);
  assert.equal(recovered.review_count,before.succeeded);
  assert.equal((await send('state')).cancelled,1);

  stage='concurrent tabs';
  const tabs=[page,await page.context().newPage(),await page.context().newPage()];
  for(const tab of tabs.slice(1)){
    await tab.goto(origin+'/#editor');
    await restored(tab);
  }
  await batch(tabs,[200,200,503]);
  assert.equal((await readUsage(page)).review_credits,2);
  assert.equal((await send('state')).peak,2);

  stage='same-key race';
  const duplicate=await page.evaluate(async text=>{
    const options={method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID(),
      'X-AI-Consent':'review-once-v1',Authorization:'Bearer '+await window.HWTAuth.user.getIdToken()},
      body:JSON.stringify({text,genre:'general',required:[]})};
    const submit=async()=>{const r=await fetch('/api/rank56',options); return r.status;};
    return Promise.all([submit(),submit()]);
  },inputs[0].text);
  assert.deepEqual(duplicate.sort(),[200,409]);
  assert.equal((await readUsage(page)).review_credits,1);

  stage='last-credit race';
  await batch(tabs.slice(0,2),[200,429]);
  const final=await readUsage(page);
  assert.equal(final.review_credits,0);
  assert.equal(final.reserved_count,0);
  assert.equal(final.review_count,before.succeeded+4);
  const stats=await send('audit');
  assert.equal(stats.active,0);
  assert.equal(stats.legacy,0);
  assert.equal(stats.succeeded-before.succeeded,4);
  assert.equal(stats.released-before.released,2); // cancelled + capacity rejection
  assert.equal(stats.runs-before.runs,5); // four completed and one cancelled
  assert.ok(requests.every(path=>path===reviewPath));
  assert.deepEqual(failures,[]);
  console.log('PASS parallel session restore and quota races',JSON.stringify({
    peak:stats.peak,active:stats.active,cancelled:stats.cancelled,charged:stats.succeeded-before.succeeded,
    released:stats.released-before.released,credits:final.review_credits,legacy:stats.legacy,external:0
  }));
}

// Two independent browser storage partitions, Firebase UIDs and usage ledgers.
// Keep the same real server and workers, including the failure cases.
async function isolatedMembers(first, second, {origin,send}, requests, failures) {
  const examples = [cases.resume,cases.business];
  const preview = text => text.replace('확인햇습니다','확인했습니다');
  const prepare = async (page,index) => {
    if (await page.locator('#sample-back').isVisible()) await page.locator('#sample-back').click();
    await page.locator('#source').fill(examples[index]);
    await page.locator('#genre').selectOption(index===0?'cv':'business');
    await page.locator('#review').click();
    await page.locator('#confirm-review').waitFor();
  };
  const confirm = async page => {
    const reply=page.waitForResponse(r=>r.url()===origin+reviewPath,{timeout:45000});
    await page.locator('#confirm-review').click();
    return reply;
  };
  const failure = page => page.waitForFunction(()=>document.querySelector('#badge').textContent.includes('실패'));
  stage='validator missing before consent';
  let blocked = 0;
  const asset='**/r56-editor.mjs';
  await second.route(asset,route=>{blocked++;return route.abort();});
  await login(second,origin);
  const pages=[first,second];
  const ids=await Promise.all(pages.map(p=>p.evaluate(()=>window.HWTAuth.profile.uid)));
  assert.ok(ids.every(Boolean) && ids[0]!==ids[1]);
  await prepare(second,1);
  await second.locator('#confirm-review').click();
  await failure(second);
  assert.equal(blocked,1);
  assert.equal(requests.length,0);
  assert.equal((await readUsage(second)).review_count,0);
  await second.unroute(asset);
  await second.reload();
  await second.waitForFunction(()=>window.HWTPortal?.canReview());

  stage='timeout while running the supplied engine';
  await send('timeout');
  await prepare(first,0);
  const timeoutStart=performance.now();
  const timedOut=await confirm(first);
  await send('restore');
  console.log('Timeout probe',JSON.stringify({status:timedOut.status(),wallMs:Math.round(performance.now()-timeoutStart)}));
  assert.equal(timedOut.status(),503);
  await failure(first);
  const usage=await readUsage(first);
  assert.equal(usage.review_count+usage.reserved_count,0);
  assert.equal(usage.review_credits,6);
  assert.equal((await send('state')).cancelled,1);
  assert.ok(await first.locator('#source').inputValue()===examples[0]);
  console.log('PASS missing validator sent no request, real timeout released reservation');

  // The first account has an active included allowance and six credits.
  // Recover a stranded allowance on the next click without spending a credit.
  stage='recover abandoned usage';
  const verifyRecovery=await send('abandon',{uid:ids[0],usage});
  assert.equal((await readUsage(first)).reserved_count,1);
  stage='two independent members';
  await Promise.all(pages.map(prepare));
  const responses=await Promise.all(pages.map(confirm));
  const keys=[];
  for (const [i,r] of responses.entries()){
    assert.equal(r.status(),200);
    const data=await r.json(), headers=await r.request().allHeaders();
    keys.push(headers['idempotency-key']);
    assert.ok(data.original===examples[i] && data.preview===preview(examples[i]));
    assert.ok(!JSON.stringify(data).includes(examples[1-i]));
    assert.equal(data.analysis.rank56Calls,1);
    await pages[i].locator('#editor-view[data-stage="review"]').waitFor();
    assert.ok(await pages[i].locator('#preview').textContent()===preview(examples[i]));
    const u=await readUsage(pages[i]);
    assert.equal(u.review_count,1);
    assert.equal(u.reserved_count,0);
    assert.equal(u.review_credits,i===0?6:0);
  }
  assert.ok(keys[0] && keys[1] && keys[0]!==keys[1]);
  assert.equal((await send('state')).peak,2);
  await verifyRecovery();
  console.log('PASS active included reservation blocked a competing charge, expired reservation recovered on click');
  // Replaying the same key must be rejected for its original member. A key
  // never grants access to another account's result or usage allowance.
  stage='cross-member idempotency';
  const statuses=await Promise.all(pages.map((p,i)=>p.evaluate(async ({key,text})=>{
    const headers={'Idempotency-Key':key,'X-AI-Consent':'review-once-v1','Content-Type':'application/json',
      Authorization:'Bearer '+await window.HWTAuth.user.getIdToken()};
    const r=await fetch('/api/rank56',{method:'POST',headers,body:JSON.stringify({text})});
    if(r.ok){
      const data=await r.json();
      if(data.original!==text || data.analysis.rank56Calls!==1) throw Error();
    }
    return r.status;
  },{key:keys[1],text:examples[i]})));
  assert.deepEqual(statuses,[200,409]);
  await prepare(second,1);
  assert.equal((await confirm(second)).status(),429);
  await failure(second);
  const final=await Promise.all(pages.map(readUsage));
  assert.deepEqual(final.map(u=>[u.review_count,u.reserved_count,u.review_credits]),[[2,0,5],[1,0,0]]);
  const stats=await send('audit');
  assert.equal(stats.active+stats.legacy,0);
  assert.equal(stats.succeeded,3);
  assert.equal(stats.released,2);
  assert.equal(stats.runs,4);
  assert.equal(requests.length,6);
  assert.ok(requests.every(path=>path===reviewPath));
  assert.deepEqual(failures,[]);
  console.log('PASS independent membership, concurrent results, quota and replay isolation',
    JSON.stringify({...stats,members:2,credits:final.map(u=>u.review_credits),external:0}));
}

async function main() {
  let browser, auth, service;
  const failures = [];
  try {
    stage = 'firestore';
    const firestoreHost = await startFirestore();
    stage = 'authentication emulator';
    auth = (await createApp(projectId, SingleProjectMode.ERROR)).listen(0, host);
    await once(auth, 'listening');
    const authHost = host + ':' + auth.address().port;
    stage = 'start service';
    service = await startService(authHost, firestoreHost);
    const {origin, send} = service;
    if(serve){
      console.log('Local member editor  '+origin+'/#editor');
      console.log('Use a temporary test account. Emulator data expires on exit. Press Ctrl+C to stop.');
      await new Promise(stop=>{
        process.once('SIGINT',stop);
        process.once('SIGTERM',stop);
        process.stdin.once('end',stop);
        process.stdin.once('data',stop);
        process.stdin.resume();
      });
      process.stdin.pause();
      return;
    }
    stage = 'browser';
    browser = await chromium.launch({headless:true, executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH});
    const requests = [];
    async function localRoute(route) {
      const req = route.request(), url = new URL(req.url());
      if (url.origin!==origin) { failures.push('external'); return route.abort(); }
      const path = url.pathname;
      if (path==='/api/documents'||path.startsWith('/api/documents/')) failures.push('document storage request');
      if ([reviewPath,'/api/ai-review','/api/review','/api/accept'].includes(path)) requests.push(path);
      return route.continue();
    }
    async function newPage(){
      const context=await browser.newContext({viewport:{width:1280,height:960},locale:'ko-KR',serviceWorkers:'block'});
      context.setDefaultTimeout(12000);
      context.on('weberror',()=>failures.push('page error'));
      context.on('response',r=>{if(r.status()>=400 && r.url()!==origin+reviewPath) failures.push('HTTP '+r.status());});
      await context.route('**/*',localRoute);
      return context.newPage();
    }
    const page=await newPage();
    await login(page, origin);
    if (!latency) await send('seed');
    assert.equal(requests.length, 0);
    assert.deepEqual(failures, []);
    console.log('PASS local Firebase sign-up, logout, member sign-in and FastAPI session');
    if (latency) {
      const {measureLatency}=await import('./r56-member-latency.mjs');
      await measureLatency({page,newPage,origin,login,readUsage,requests,failures,send});
    } else if (isolation) {
      await isolatedMembers(page,await newPage(),service,requests,failures);
    } else if (!authOnly) {
      const before=await reviews(page, service, requests, failures);
      if(parallel)await concurrentReviews(page,service,requests,failures,before);
    }
  } catch (err) {
    // Playwright errors can contain inputs. Report only step names and numeric diagnostics.
    const line = err.stack?.match(/r56-member-(?:smoke|latency|selection)\.mjs:(\d+)/)?.[0];
    console.error('FAIL',stage,err.name,'line',line,failures);
    process.exitCode = 1;
  } finally {
    await browser?.close();
    auth?.close();
    auth?.closeAllConnections();
    await service?.close();
    for (const child of children) child.kill();
  }
}
await main();
