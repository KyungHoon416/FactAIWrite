// Same-origin member gateway. The local entry point stays loopback-only.
// Account, payment, preference and static requests keep their original routes.
// A review body is never forwarded to the legacy service or to Firebase.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from './r56-parallel.mjs';
import { runMemberReview } from './r56-service.mjs';
import { openMemberPool } from './r56-pool.mjs';
import { reserveUsage } from './r56-usage.mjs';

const host = '127.0.0.1';
const path = '/api/rank56';
const origins = new Set(['https://factai.co.kr','https://www.factai.co.kr',
  'https://factaiwrite.web.app','https://factaiwrite.firebaseapp.com']);
const limit = 256 * 1024;
const secure = {
  'content-type':'application/json; charset=utf-8', 'cache-control':'no-store',
  'x-content-type-options':'nosniff', 'referrer-policy':'no-referrer',
  'x-frame-options':'DENY', 'permissions-policy':'camera=(), microphone=(), geolocation=()',
  'content-security-policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
};
const messages = {
  400:'요청 형식을 확인해 주세요.', 401:'로그인이 필요합니다.',
  403:'인증 또는 이번 교정에 대한 동의를 확인해 주세요.', 408:'요청 수신 시간이 초과되었습니다.',
  409:'이미 처리한 요청이거나 회원 상태를 확인해야 합니다.',
  410:'사용할 수 없는 교정 경로입니다. 페이지를 새로고침해 주세요.',
  413:'요청 크기가 허용 한도를 초과했습니다.', 415:'JSON 요청만 허용합니다.',
  422:'문서와 보호어를 확인해 주세요.', 429:'요청 한도를 확인해 주세요.',
  503:'교정을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.'
};
function fail(status) { return Object.assign(new Error('Member request rejected'), {status}); }
function reply(res,status,body) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status,{...secure,'content-length':Buffer.byteLength(body),
    ...(status>=400 ? {connection:'close'} : {})});
  res.end(body);
}

// Use a fixed local destination, never a request-supplied hostname. Forward
// the original Host and Origin together so the upstream CSRF check still runs.
function proxy(req,res,port) {
  const headers={...req.headers,connection:'close'};
  for (const key of ['proxy-authorization','forwarded','x-forwarded-host','x-forwarded-for',
    'x-forwarded-proto','upgrade','proxy-connection','keep-alive','expect','te','trailer']) delete headers[key];
  const remote=request({host,port,path:req.url,method:req.method,headers},upstream=>{
    if (res.destroyed) return upstream.destroy();
    res.writeHead(upstream.statusCode,upstream.headers);
    upstream.on('error',()=>res.destroy());
    upstream.pipe(res);
  });
  remote.setTimeout(45000,()=>remote.destroy());
  remote.on('error',()=>{
    if (res.headersSent) res.destroy();
    else reply(res,503,JSON.stringify({detail:messages[503]}));
  });
  res.once('close',()=>{if (!res.writableFinished) remote.destroy();});
  req.pipe(remote);
}

// Supply Firebase Hosting's reserved SDK URLs locally. The auth SDK talks
// only to the same loopback origin. No browser interception is needed.
function localHosting({authHost,projectId}) {
  if (!/^demo-[a-z0-9-]+$/.test(projectId) || !/^127\.0\.0\.1:\d+$/.test(authHost))
    throw Error('Local Firebase emulators are required.');
  const port=Number(authHost.split(':')[1]);
  const require=createRequire(import.meta.url);
  const sdk=dirname(require.resolve('firebase/package.json'));
  const config=JSON.stringify({apiKey:'demo-local',projectId});
  const init='\n;firebase.initializeApp('+config+');firebase.auth().useEmulator(location.origin,{disableWarnings:true});';
  const files=new Map([['/__/firebase/init.json',config]]);
  for (const name of ['app','auth']) {
    const file='firebase-'+name+'-compat.js';
    files.set('/__/firebase/12.6.0/'+file,readFileSync(join(sdk,file),'utf8')+(name==='auth'?init:''));
  }
  return (req,res)=>{
    const pathname=req.url.split('?')[0];
    // The emulator serves the SPA at /. Hosting's generated editor page
    // is absent locally. Keep old editor bookmarks on the member gateway.
    if ((pathname==='/pages/editor/' || pathname==='/pages/editor') &&
        (req.method==='GET' || req.method==='HEAD')) {
      res.writeHead(302,{...secure,location:'/#editor','content-length':0});
      res.end();
      return true;
    }
    if (files.has(pathname) && req.method==='GET') {
      const data=files.get(pathname);
      res.writeHead(200,{...secure,'content-type':pathname.endsWith('.js')?'text/javascript; charset=utf-8':secure['content-type'],
        'content-length':Buffer.byteLength(data)});
      res.end(data);
      return true;
    }
    if (/^\/(identitytoolkit|securetoken)\.googleapis\.com\//.test(pathname)) {
      if (req.headers.origin && req.headers.origin!=='http://'+req.headers.host) throw fail(403);
      proxy(req,res,port);
      return true;
    }
    return false;
  };
}

// Read the member server's own plan decisions. No browser-supplied limits,
// plan names, user identifiers, or payment modes are accepted.
function memberInfo(port,route,authorization,signal) {
  return new Promise((resolve,reject)=>{
    const upstream=request({host,port,path:route,signal,method:'GET',
      headers:authorization?{authorization}:{}},res=>{
      const parts=[];
      let size=0;
      res.on('error',()=>reject(fail(503)));
      res.on('data',part=>{
        if ((size+=part.length)>limit) { reject(fail(503)); res.destroy(); }
        else parts.push(part);
      });
      res.on('end',()=>{
        if (res.statusCode!==200) return reject(fail(res.statusCode));
        try { resolve(JSON.parse(Buffer.concat(parts))); } catch { reject(fail(503)); }
      });
    });
    upstream.setTimeout(10000,()=>upstream.destroy());
    upstream.once('error',()=>reject(fail(503)));
    upstream.end();
  });
}

function reviewHeaders(req,hosted) {
  const h=req.headersDistinct;
  const single=name=>h[name]?.length===1 ? h[name][0] : undefined;
  if (req.url!==path || req.method!=='POST' || single('x-ai-consent')!=='review-once-v1') throw fail(403);
  const authorization=single('authorization');
  if (!/^Bearer [^\s,]{1,4096}$/i.test(authorization||'')) throw fail(401);
  if (hosted ? !origins.has(single('origin')) : h.origin && single('origin')!=='http://'+req.headers.host) throw fail(403);
  if (h['sec-fetch-site'] && !['same-origin','none'].includes(single('sec-fetch-site'))) throw fail(403);
  if (h['content-type']?.length>1 || h['idempotency-key']?.length>1) throw fail(400);
  if (single('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json') throw fail(415);
  if (Number(single('content-length'))>limit) throw fail(413);
  const key=single('idempotency-key')??(hosted?'':randomUUID());
  if (!/^(?:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15})$/.test(key)) throw fail(422);
  return {authorization,key:key.replaceAll('-','')};
}

async function document(req) {
  const parts=[];
  let size=0,timer;
  try {
    await new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(fail(408)),10000);
      req.once('aborted',()=>reject(fail(400)));
      req.once('end',resolve);
      req.on('data',part=>{
        if ((size+=part.length)>limit) { req.pause(); reject(fail(413)); }
        else parts.push(part);
      });
    });
  } finally { clearTimeout(timer); }
  try {
    const raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)));
    if (Object.keys(raw).some(k=>!['text','genre','required'].includes(k))) throw fail(422);
    const [text,required,genre]=validate(raw);
    return {text,genre,required};
  } catch { throw fail(422); }
}

function statusFor(error) {
  return Object.hasOwn(messages,error?.status) ? Number(error.status) : 503;
}

export function createMemberGateway({backendPort,auth,db,FieldValue,emulator,review=runMemberReview,accountReader,
                                      observe=()=>{},timeoutMs=30000}) {
  // The standalone Cloud Run service never proxies browser requests. Only
  // two fixed, bodyless reads go to the existing account service.
  const hosted=typeof accountReader==='function';
  if (!auth || !db || !FieldValue || (hosted ? emulator || backendPort!==undefined :
    !Number.isInteger(backendPort) || backendPort<1 || backendPort>65535))
    throw Error('Expected one member backend and Firebase Admin.');
  const readAccount=accountReader || ((...args)=>memberInfo(backendPort,...args));
  const accepted=[];
  const hosting=emulator && localHosting(emulator);
  let active=0,reading=0;
  async function handle(req,res,controller) {
    const {signal}=controller;
    const port=req.socket.localPort;
    if (req.headersDistinct.host?.length!==1 ||
        (!hosted && (![host,'::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
        ![host+':'+port,'localhost:'+port].includes(req.headers.host))) ||
        !req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) throw fail(403);
    let route;
    try {
      route=decodeURIComponent(req.url.split('?')[0]).split(';')[0].toLowerCase();
      route='/'+route.split('/').filter(Boolean).join('/');
    } catch { throw fail(400); }
    if (route.startsWith('/api/ai-review') || route.startsWith('/api/review') || route.startsWith('/api/accept')
        || /^\/api\/documents(?:\/|$)/.test(route)) throw fail(410);
    if(hosted && req.url==='/api/rank56/health' && req.method==='GET')
      return reply(res,200,JSON.stringify({status:'ok',review_engine:'rank56',version:'5.0 r56',phase:10}));
    if(hosted && route!==path)throw fail(403);
    if (route==='/api/health' && req.method==='GET') {
      const health=await readAccount('/api/health',null,signal);
      if (health.status!=='ok' || health.accounts!=='firebase') throw fail(503);
      return reply(res,200,JSON.stringify({...health,review_engine:'rank56'}));
    }
    if (hosting?.(req,res)) return;
    if (route!==path) return proxy(req,res,backendPort);
    const {authorization,key}=reviewHeaders(req,hosted);
    const now=Date.now();
    while (accepted.length && accepted[0]<=now-60000) accepted.shift();
    if (accepted.length>=60) throw fail(429);
    if (reading>=4) throw fail(503);
    accepted.push(now);
    let payload;
    reading++;
    try { payload=await document(req); } finally { reading--; }
    signal.throwIfAborted();
    let uid;
    try { ({uid}=await auth.verifyIdToken(authorization.slice(7),true)); }
    catch (e) { throw fail(e?.code?.startsWith('auth/')?401:503); }
    if (!uid) throw fail(401);
    const [usage,health]=await Promise.all([
      readAccount('/api/usage',authorization,signal),
      readAccount('/api/health',null,signal)
    ]);
    if (health.accounts!=='firebase' || health.status!=='ok') throw fail(503);
    signal.throwIfAborted();
    const finish=await reserveUsage({db,FieldValue,uid,key,chars:[...payload.text].length,usage,
      testPayments:health.payments==='test'});
    let output,category='engine_error';
    try {
      signal.throwIfAborted();
      if (active>=2) { category='capacity'; throw fail(503); }
      const timer=setTimeout(()=>{category='timeout'; controller.abort();},
        typeof timeoutMs==='function' ? timeoutMs() : timeoutMs);
      active++;
      try {
        const result=await review(payload,signal);
        signal.throwIfAborted();
        if (result.engine!=='rank56' || result.original!==payload.text || result.analysis?.rank56Calls!==1)
          throw fail(503);
        output=JSON.stringify(result);
        if (Buffer.byteLength(output)>2*1024*1024) throw fail(503);
      } finally {
        clearTimeout(timer);
        active--;
      }
    } catch {
      await finish(false,res.destroyed?'disconnected':category);
      throw fail(503);
    }
    if (!await finish(true)) throw fail(503);
    reply(res,200,output);
  }
  const server=createServer({requestTimeout:15000,headersTimeout:10000},(req,res)=>{
    const controller=new AbortController();
    req.on('error',()=>controller.abort());
    res.once('close',()=>{ if (!res.writableFinished) controller.abort(); });
    handle(req,res,controller).catch(error=>{
      const status=statusFor(error);
      const body=JSON.stringify({detail:messages[status]});
      if (!res.destroyed) observe('rejected',{status,body});
      reply(res,status,body);
    });
  });
  return server;
}

// Standalone local entry point. The two emulators and the original member
// API must refer to the same demo project. Never listen on a public interface.
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const env=process.env;
  const projectId=env.GCLOUD_PROJECT||env.GOOGLE_CLOUD_PROJECT;
  if (!/^demo-[a-z0-9-]+$/.test(projectId||'') ||
      ![env.FIRESTORE_EMULATOR_HOST,env.FIREBASE_AUTH_EMULATOR_HOST].every(v=>/^127\.0\.0\.1:\d+$/.test(v||'')))
    throw Error('Configure the local Auth and Firestore emulators with one demo project.');
  const require=createRequire(import.meta.url);
  const {initializeApp}=require('firebase-admin/app');
  const {getAuth}=require('firebase-admin/auth');
  const {getFirestore,FieldValue}=require('firebase-admin/firestore');
  const app=initializeApp({projectId});
  const pool=await openMemberPool();
  const server=createMemberGateway({review:(payload,signal)=>runMemberReview(payload,signal,pool),
    backendPort:Number(env.R56_BACKEND_PORT||8000),
    emulator:{authHost:env.FIREBASE_AUTH_EMULATOR_HOST,projectId},
    auth:getAuth(app),db:getFirestore(app),FieldValue});
  const stop=()=>{server.close();server.closeAllConnections();};
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
  server.once('close',()=>void pool.close());
  server.once('error',async()=>{await pool.close();process.exitCode=1;});
  server.listen(Number(env.R56_PORT||8056),host,()=>console.log('R56 member gateway http://'+host+':'+server.address().port));
}
