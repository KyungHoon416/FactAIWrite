// Check rejection and routing before any reservation or engine call.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import test from 'node:test';
import { createMemberGateway } from '../scripts/r56-member.mjs';

const host='127.0.0.1';
const marker='private-review-input';
const valid={text:marker,genre:'general',required:[]};
test('dedicated R56 service isolates account routes and requires site origin and a request key',async t=>{
  let reads=0,checks=0;
  const server=createMemberGateway({
    accountReader(){reads++;throw Error();}, db:{},FieldValue:{},
    auth:{async verifyIdToken(){checks++;throw Object.assign(Error(),{code:'auth/invalid-id-token'});}}
  });
  server.listen(0,host);
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections();});
  const base='http://'+host+':'+server.address().port;
  const health=await fetch(base+'/api/rank56/health');
  assert.equal(health.headers.get('cache-control'),'no-store');
  assert.equal((await health.json()).review_engine,'rank56');
  for(const url of ['/api/usage','/api/health','/api/payments','/','/runtime.zip'])
    assert.equal((await fetch(base+url)).status,403);
  assert.equal((await fetch(base+'/api/ai-review')).status,410);
  const headers={'x-ai-consent':'review-once-v1','content-type':'application/json',authorization:'Bearer test'};
  const post=async h=>(await fetch(base+'/api/rank56',{method:'POST',headers:{...headers,...h},body:JSON.stringify(valid)})).status;
  assert.equal(await post({}),403);
  assert.equal(await post({origin:'https://factai.co.kr.evil.test'}),403);
  assert.equal(await post({origin:'https://factai.co.kr'}),422);
  for(const origin of ['https://factai.co.kr','https://www.factai.co.kr','https://factaiwrite.web.app','https://factaiwrite.firebaseapp.com'])
    assert.equal(await post({origin,'idempotency-key':randomUUID()}),401);
  assert.equal(checks,4);
  assert.equal(reads,0);
});

async function setup(t) {
  const traffic=[];
  let engines=0, authChecks=0, writes=0;
  const backend=createServer((req,res)=>{
    traffic.push([req.method,req.url]);
    assert.equal(req.headers['content-length'],undefined);
    const health=req.url==='/api/health';
    res.writeHead(health?200:403,{'content-type':'application/json'});
    res.end(JSON.stringify(health?{status:'ok',accounts:'firebase',payments:'off'}:{detail:marker}));
  });
  backend.listen(0,host);
  await once(backend,'listening');
  const front=createMemberGateway({
    backendPort:backend.address().port,
    db:{collection(){writes++;throw Error(marker);}}, FieldValue:{},
    auth:{async verifyIdToken(token,revoked){
      authChecks++;
      assert.equal(revoked,true);
      if(token!=='test-user') throw Object.assign(Error(marker),{code:'auth/invalid-id-token'});
      return {uid:'alice1'};
    }},
    review(){engines++;throw Error(marker);}
  });
  front.listen(0,host);
  await once(front,'listening');
  t.after(()=>{
    for(const server of [front,backend]) {server.close();server.closeAllConnections();}
    assert.equal(engines+writes,0);
  });
  const port=front.address().port;
  const headers={
    origin:'http://'+host+':'+port,'content-type':'application/json',
    'x-ai-consent':'review-once-v1',authorization:'Bearer test-user','idempotency-key':randomUUID()
  };
  function call({path='/api/rank56',method='POST',payload=valid,extra={},raw}={}) {
    return new Promise((resolve,reject)=>{
      const h={...headers,...extra};
      for(const k in h) if(h[k]==null)delete h[k];
      const req=request({host,port,path,method,headers:h,agent:false},res=>{
        let body='';
        res.setEncoding('utf8').on('data',part=>{body+=part;});
        res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body}));
      });
      req.on('error',reject);
      req.end(method==='GET'||method==='DELETE'?undefined:raw??JSON.stringify(payload));
    });
  }
  async function reject(status,options) {
    const result=await call(options);
    assert.equal(result.status,status);
    assert.equal(result.headers['cache-control'],'no-store');
    assert.equal(result.headers['x-content-type-options'],'nosniff');
    assert.doesNotMatch(result.body,/private-review-input|test-user|Bearer/);
  }
  return {call,reject,traffic,checks:()=>authChecks};
}

test('advertise the authenticated route and refuse old document paths before proxying',async t=>{
  const {call,reject,traffic,checks}=await setup(t);
  const health=await call({path:'/api/health',method:'GET'});
  assert.equal(JSON.parse(health.body).review_engine,'rank56');
  for(const path of ['/api/ai-review','/api/AI-review/','/api/%61i-review','/api/ai-review?test=1',
                    '/api/review','/api/accept','/api/documents']) await reject(410,{path});
  for (const method of ['GET','POST','PUT','PATCH','DELETE']) {
    await reject(410,{method,path:'/api/documents/test-item'});
    await reject(410,{method,path:'/api/documents?limit=20'});
  }
  assert.deepEqual(traffic,[['GET','/api/health']]);
  assert.equal(checks(),0);
});

test('reject ambiguous headers, cross-site calls and unconfirmed submissions',async t=>{
  const {reject,traffic,checks}=await setup(t);
  for(const [status,extra] of [
    [403,{host:'other.test'}],[403,{origin:'https://other.test'}],[403,{'sec-fetch-site':'cross-site'}],
    [403,{'x-ai-consent':null}],[403,{'x-ai-consent':['review-once-v1','review-once-v1']}],
    [401,{authorization:null}],[401,{authorization:['Bearer a','Bearer b']}],
    [400,{'idempotency-key':[randomUUID(),randomUUID()]}],[422,{'idempotency-key':marker}],
    [415,{'content-type':'text/plain'}],[400,{'content-type':['application/json','application/json']}]
  ]) await reject(status,{extra});
  await reject(403,{method:'GET'});
  await reject(403,{path:'/api/rank56/'});
  await reject(403,{path:'/api/rank56?text='+marker});
  assert.equal(checks()+traffic.length,0);
});

test('reject invalid document fields, UTF-8 and oversize input before authentication',async t=>{
  const {reject,traffic,checks}=await setup(t);
  for(const payload of [null,{},[],{text:' '},{text:2},{text:'\ud800'},{text:'😀'.repeat(1001)},
      {...valid,genre:'other'},{...valid,uid:'other'},{...valid,required:[' ']},
      {...valid,required:['not-found']},{...valid,required:Array(101).fill('private')},
      {...valid,neural_mode:'off'},{...valid,limits:{monthlyReviews:1000}}])
    await reject(422,{payload});
  await reject(422,{raw:Buffer.from([0xc0,0x80])});
  await reject(413,{extra:{'content-length':262145},raw:'x'});
  assert.equal(traffic.length+checks(),0);
});

test('never forward a document or disclose an upstream error when account access fails',async t=>{
  const {reject,traffic,checks}=await setup(t);
  await reject(401,{extra:{authorization:'Bearer invalid'}});
  assert.deepEqual(traffic,[]);
  await reject(403,{payload:{text:'😀'.repeat(1000)}});
  assert.equal(checks(),2);
  assert.deepEqual(traffic.map(([,path])=>path).sort(),['/api/health','/api/usage']);
});

test('bound repeated document posts within the local one-minute window',async t=>{
  const {reject,traffic,checks}=await setup(t);
  for(let i=0;i<60;i++) await reject(422,{payload:{}});
  await reject(429,{});
  assert.equal(traffic.length+checks(),0);
});
