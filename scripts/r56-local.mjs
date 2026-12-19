// Development server for the real editor. Never expose this local demo on a LAN.
import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeBatch, validate } from './r56-parallel.mjs';

const root=fileURLToPath(new URL('../web_starter/static/',import.meta.url));
const types={
  '.html':'text/html; charset=utf-8','.js':'text/javascript','.mjs':'text/javascript',
  '.css':'text/css','.svg':'image/svg+xml','.webp':'image/webp','.png':'image/png',
  '.woff2':'font/woff2','.jpg':'image/jpeg','.wasm':'application/wasm','.json':'application/json'
};

export function editorResponse(text,{integration,counts,audit56:a,ms}) {
  const {editor:{preview,edits,notes},counts:net}=integration;
  const polarity=new Set(notes.filter(item=>item.kind==='polarity').map(item=>item.n));
  const styleReview=new Set(notes.filter(item=>['style_review','rank56_review'].includes(item.kind))
    .flatMap(item=>Array.from({length:(item.last??item.n)-item.n+1},(_,i)=>item.n+i)));
  const descriptions={opening:'첫 표현 반복',ending:'종결 어미 반복',abstract:'추상적 표현',phrase:'관용적 표현'};
  const rows=a.rows.map((row,i)=>{
    const changes=edits.filter(e=>e.n<=i+1 && e.last>=i+1);
    const issues=new Set(row.issues.map(k=>Object.hasOwn(descriptions,k)?descriptions[k]:k));
    if(polarity.has(i+1))issues.add('부정 표현 확인');
    if(styleReview.has(i+1))issues.add('문체 의미 확인');
    for(const e of changes)issues.add({spelling:'맞춤법',spacing:'띄어쓰기',style:'문체'}[e.edit_type]);
    const state=changes.length?'수정 제안':row.locked?'인용문 또는 보호어 유지':
      polarity.has(i+1)||styleReview.has(i+1)?'의미 확인 필요':
      row.stage==='held'?'문체 후보 검증 보류':row.stage==='protected'?'문장 재구성 제한':'원문 유지';
    const candidates=integration.rows?.[i]?.candidates??[];
    const held=candidates.filter(c=>c.state==='held');
    const reasons=new Set();
    for(const {evidence} of held){
      for(const reason of evidence.reasons){
        if(['facts','rule','행동','대상','주체','protected','scope'].includes(reason))reasons.add('사실·문장 구조 보호');
        if(['model','meaning','joint_check'].includes(reason))reasons.add('의미 보존 미확인');
      }
    }
    if(held.length && !reasons.size)reasons.add('표현·문맥 검증 미통과');
    return {n:i+1,issues:[...issues],state,candidates:candidates.length,held:held.length,reasons:[...reasons]};
  });
  // Author choices are separate from approved edits and never preselected.
  const choices=notes.filter(n=>['polarity','style_review','rank56_review'].includes(n.kind) && n.choice).map(n=>({n:n.n,...n.choice}));
  return {engine:'rank56',original:text,preview,edits,rewrite:integration.editor.rewrite,choices,analysis:{
    rows,notes:notes.map(({choice,...note})=>note),detected:rows.filter(r=>r.issues.length).length,styleSignals:counts.detected,
    held:counts.held,heldCandidates:net.held,retry:counts.retryPassed,candidates:net.candidates,
    generated:a.generated56,limited:a.limited,elapsed:Math.round(ms.total),
    models:{document:net.document,checkOnly:net.checkOnly,skipped:net.skipped}
  }};
}

async function readInput(req) {
  let size=0;
  const chunks=[];
  for await (const chunk of req) {
    size+=chunk.length;
    if (size>512*1024) throw Error();
    chunks.push(chunk);
  }
  const raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  if (Object.keys(raw).some(key=>!['text','required','genre'].includes(key))) throw Error();
  validate(raw);
  return raw;
}

export function localEditor({analyze=analyzeBatch}={}) {
  let busy=false;
  return createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self'; img-src 'self' blob: data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
    function json(status,data={}) {
      if (res.destroyed) return;
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify(data));
    }
    const host='127.0.0.1:'+req.socket.localPort;
    if (req.headers.host!==host) return json(403);
    const origin='http://'+host;
    if (req.url==='/api/rank56' && req.method==='POST') {
      if (req.headers.origin!==origin || req.headers['x-ai-consent']!=='review-once-v1' ||
          !/^application\/json(?:;|$)/i.test(req.headers['content-type']||'') ||
          req.headers.authorization) return json(403);
      let input;
      try { input=await readInput(req); } catch { return json(400); }
      if (busy) return json(429);
      busy=true;
      const controller=new AbortController();
      res.once('close',()=>{if(!res.writableFinished) controller.abort();});
      try {
        const [result]=await analyze([input],{all:true,timeout:40000,signal:controller.signal});
        return json(200,editorResponse(input.text,result));
      } catch {
        return json(503,{code:'r56_unavailable'});
      } finally { busy=false; }
    }
    if (!['GET','HEAD'].includes(req.method)) return json(405);
    if (req.url==='/api/health')
      return json(200,{status:'ok',mode:'local_demo',accounts:'off',payments:'off',review_engine:'rank56'});
    try {
      const path=decodeURIComponent(new URL(req.url,origin).pathname);
      if (path==='/') {
        res.writeHead(302,{Location:'/pages/editor/#editor'});
        return res.end();
      }
      // The pages/ SEO copies are generated and may not exist in a fresh checkout.
      const target=path==='/pages/editor/'?'/index.html':path.endsWith('/')?path+'index.html':path;
      if (!Object.hasOwn(types,extname(target)) || target.split('/').some(s=>s.startsWith('.'))) return json(404);
      const file=await realpath(resolve(root,'.'+target));
      if (!file.startsWith(root) || file.slice(root.length).split(sep).some(part=>part.startsWith('.'))) return json(404);
      const bytes=await readFile(file);
      res.writeHead(200,{'Content-Type':types[extname(target)],'Content-Length':bytes.length});
      res.end(req.method==='HEAD'?undefined:bytes);
    } catch {json(404);}
  });
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const server=localEditor();
  server.listen(Number(process.env.R56_PORT||8056),'127.0.0.1',()=>{
    console.log('R56 local editor • http://127.0.0.1:'+server.address().port+'/pages/editor/#editor');
  });
}
