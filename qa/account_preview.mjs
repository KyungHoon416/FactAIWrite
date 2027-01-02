// Loopback-only signup, masked ID lookup and guest support. No real tickets or email.
// Start with node qa/account_preview.mjs and use synthetic inputs.
import {createServer} from 'node:http';
import {randomBytes, scryptSync, timingSafeEqual} from 'node:crypto';
import {readFile,realpath} from 'node:fs/promises';
import {extname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../web_starter/static/',import.meta.url));
const types = {'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css',
  '.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.woff2':'font/woff2','.json':'application/json'};
const testId = 'sampleuser', testEmail = 'sample@example.test';
const channels = ['email','sms','kakao','app_push'];
const newToken = () => randomBytes(32).toString('hex');
const credential = password => {
  const salt = randomBytes(16);
  return {salt,hash:scryptSync(password,salt,32)};
};

// Exercise the real auth.js and portal.js on the same paths used by Firebase Hosting.
function previewSDK() {
  let notify;
  async function request(action,body) {
    const response = await fetch('/__local/'+action,{method:'POST',
      headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data = await response.json();
    if (!response.ok) throw data;
    return data;
  }
  async function start(action,email,password) {
    const {uid,token} = await request(action,{username:email.split('@')[0],auth_email:email,password});
    const user = {uid,email,async getIdToken(){return token;},async updateProfile(){},
      async delete(){await request('discard',{token});await service.signOut();}};
    service.currentUser = user;
    await notify(user);
    return {user};
  }
  const service = {
    currentUser:null,
    onAuthStateChanged(fn){notify=fn;queueMicrotask(()=>fn(null));},
    createUserWithEmailAndPassword:(email,password)=>start('register',email,password),
    signInWithEmailAndPassword:(email,password)=>start('login',email,password),
    async signOut(){service.currentUser=null;await notify(null);},
    async signInWithPopup(){throw {detail:'로컬에서는 아이디와 비밀번호로 로그인해 주세요.'};}
  };
  function auth(){return service;}
  auth.GoogleAuthProvider=class {};
  auth.OAuthProvider=class {addScope(){} setCustomParameters(){}};
  window.firebase={apps:[{}],initializeApp(){},auth};
}

export function accountPreview({tickets = new Map()} = {}) {
  const accounts=new Map([[testId,{uid:newToken(),name:'테스트 회원',email:testEmail,verified:true,
    auth_email:testEmail,...credential(newToken())}]]);
  const sessions=new Map();
  // This server only accepts loopback requests. Keep lookup and ticket budgets separate.
  const recent = new Map();
  function limited(path, max) {
    const now = Date.now();
    const attempts = (recent.get(path) || []).filter(time => now - time < 60000);
    if (attempts.length >= max) return true;
    recent.set(path,[...attempts,now]);
    return false;
  }
  return createServer(async (req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
    const send=(type,body,status=200)=>{res.writeHead(status,{'Content-Type':type});res.end(body);};
    const json=(body,status)=>send('application/json; charset=utf-8',JSON.stringify(body),status);
    const host='127.0.0.1:'+req.socket.localPort;
    const origin='http://'+host;
    if (req.headers.host!==host || !URL.canParse(req.url,origin)) return json({},403);
    const url=new URL(req.url,origin);
    if (url.origin!==origin) return json({},403);
    const path=url.pathname;
    const entry=/^\/(?:pages\/[a-z]+\/?)?$/.test(path);
    if (req.headers['sec-fetch-site']==='cross-site' && !(entry && req.method==='GET' && req.headers['sec-fetch-mode']==='navigate'))
      return json({},403);
    if (req.method==='GET') {
      if (path==='/api/health') return json({status:'ok',mode:'account_preview',accounts:'firebase',account_recovery:true,payments:'off'});
      if (path==='/__/firebase/init.json') return json({apiKey:'local-preview'});
      if (path==='/__/firebase/12.6.0/firebase-app-compat.js') return send(types['.js'],'('+previewSDK.toString()+')()');
      if (path==='/api/operator-info') return json({operator:'HaeDab',department:'테스트 부서',email:'support@example.test'});
      if (path.startsWith('/api/published-policies/')) return json({version:0, changes:[]});
      if (path.startsWith('/api/')) return json({},404);
      const file = entry ? '/index.html' : path;
      try {
        const abs=await realpath(resolve(root,'.'+file));
        const type=types[extname(abs)];
        if (!type || !abs.startsWith(root) || file.split('/').some(part=>part.startsWith('.'))) return json({},404);
        return send(type,await readFile(abs));
      } catch {return json({},404);}
    }
    const marketingUpdate = path==='/api/account/marketing' && req.method==='PUT';
    if ((!marketingUpdate && req.method!=='POST') || req.headers.origin!==origin || req.headers['content-type']!=='application/json') return json({},403);
    let body;
    try {
      const chunks=[];
      let bytes=0;
      for await (const chunk of req) {
        if ((bytes+=chunk.length)>4096) return json({},413);
        chunks.push(chunk);
      }
      body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!body || typeof body!=='object') return json({},400);
    } catch {return json({},400);}
    let {username,email,password}=body;
    if (marketingUpdate) {
      const user=accounts.get(sessions.get(req.headers.authorization?.replace(/^Bearer /,'')));
      if (!user?.email) return json({},401);
      const flags=['marketing','advertising',...channels];
      if (body.version!=='1.0' || flags.some(key=>typeof body[key]!=='boolean') ||
          (channels.some(key=>body[key]) && !(body.marketing && body.advertising))) return json({},422);
      user.marketing_choices={version:'1.0',...Object.fromEntries(flags.map(key=>[key,body[key]]))};
      return json(user.marketing_choices);
    }
    const validId=typeof username==='string' && /^[a-z][a-z0-9_]{3,19}$/.test(username);
    const validPassword=typeof password==='string' && [...password].length>=8 && password.length<=128;
    const validEmail=value=>typeof value==='string' && value.length<=254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
    const validName=value=>typeof value==='string' && value.trim().length>0 && value.length<=40;
    if (path==='/api/auth/id-availability') {
      if (!validId) return json({},400);
      return json({available:!accounts.has(username)});
    }
    const emailTaken=address=>[...accounts.values()].some(user=>user.email?.toLowerCase()===address.toLowerCase());
    if (path==='/api/auth/email-availability') {
      if (!validEmail(body.contact_email)) return json({},400);
      return json({available:!emailTaken(body.contact_email)});
    }
    if (path==='/__local/discard') {
      const id=sessions.get(body.token);
      if (!id || accounts.get(id)?.email) return json({},403);
      accounts.delete(id);
      sessions.delete(body.token);
      return json({});
    }
    if (path==='/__local/register' || path==='/__local/login') {
      if (!validEmail(body.auth_email) || !validPassword) return json({code:'auth/invalid-credential'},400);
      const alias=body.auth_email.endsWith('@id.factaiwrite.web.app');
      if (!alias) username=[...accounts].find(([,a])=>a.auth_email===body.auth_email)?.[0];
      if (path==='/__local/register') {
        username ||= 'tmp'+newToken().slice(0,12);
        if (accounts.has(username)) return json({code:'auth/email-already-in-use'},409);
        accounts.set(username,{uid:newToken(),auth_email:body.auth_email,verified:false,...credential(password)});
      }
      const user=accounts.get(username);
      if (!user || user.auth_email!==body.auth_email || !timingSafeEqual(scryptSync(password,user.salt,32),user.hash)) return json({code:'auth/invalid-credential'},401);
      const token=newToken();
      sessions.set(token,username);
      return json({uid:user.uid,token});
    }
    if (path==='/api/auth/id-login') {
      const user=accounts.get(username);
      if (!user || !validPassword || !timingSafeEqual(scryptSync(password,user.salt,32),user.hash)) return json({},401);
      return json({address:user.auth_email});
    }
    if (path==='/api/auth/recovery/email-link') {
      const record=accounts.get(username);
      if (!record || record.email!==email) return json({sent:false,retry_after:0});
      const delay=Math.ceil(((record.until || 0)-Date.now())/1000);
      if (delay>0) return json({sent:false,retry_after:delay});
      record.until=Date.now()+180000;
      return json({sent:true,retry_after:180});
    }
    if (path==='/api/session') {
      let id=sessions.get(req.headers.authorization?.replace(/^Bearer /,''));
      const user=accounts.get(id);
      if (!user) return json({},401);
      if (!user.email) {
        const ack=body.signup_acknowledgement;
        if (!ack?.age_15_or_older || !ack.terms_agreed) return json({},428);
        if (ack.version==='2.2' && ack.advertising && ack.marketing!==true) return json({},422);
        if (!validEmail(body.contact_email) || !validName(body.display_name)) return json({},400);
        if (emailTaken(body.contact_email)) {
          res.setHeader('X-Signup-Conflict','contact-email');
          return json({detail:'이미 사용 중인 이메일입니다.'},409);
        }
        if (!validId || body.contact_email!==user.auth_email) return json({},422);
        if (accounts.has(username)) {
          res.setHeader('X-Signup-Conflict','username');
          return json({},409);
        }
        accounts.delete(id);
        id=username;
        accounts.set(id,user);
        sessions.set(req.headers.authorization.replace(/^Bearer /,''),id);
        user.email=body.contact_email;
        user.name=body.display_name.trim().normalize();
        const marketing=ack.marketing===true;
        const advertising=ack.advertising===true;
        const allOn=ack.version==='2.2' && advertising;
        user.marketing_choices={version:'1.0',marketing,advertising,
          ...Object.fromEntries(channels.map(key=>[key,marketing && allOn]))};
      }
      return json({uid:user.uid,username:id,display_name:user.name,email_verified:user.verified,
        sign_in_provider:'password',reset_email_linked:true,has_recovery_email:true,plan_code:'free',role:'member',marketing_choices:user.marketing_choices});
    }
    if (path==='/api/auth/recovery/id') {
      if (limited(path,10)) return json({},429);
      if (!validEmail(email) || !validName(body.display_name)) return json({},400);
      const name=body.display_name.trim().normalize();
      const matches=[...accounts].filter(([,user])=>
        user.name===name && user.email?.toLowerCase()===email.toLowerCase());
      // A name and address are only a hint, never proof of ownership.
      if (matches.length!==1) return json({masked_username:null});
      const id=matches[0][0];
      return json({masked_username:id.slice(0,Math.min(3,id.length-2))+'****'});
    }
    if (path==='/api/support/guest-tickets') {
      if (limited(path,5)) return json({},429);
      const {topic,contact_email,message}=body;
      if (!['password_reset','find_id'].includes(topic) || !validEmail(contact_email) ||
          (username!==undefined && !validId) || typeof message!=='string' || !message.trim() ||
          message.length>1000 || Object.keys(body).some(k=>!['topic','contact_email','message','username'].includes(k)))
        return json({},400);
      // Never look up or modify an account when accepting a guest ticket.
      const ticket_id='TEST-'+randomBytes(4).toString('hex').toUpperCase();
      tickets.set(ticket_id,{category:'account',topic,status:'open',contact_email,
        subject:topic==='password_reset'?'비밀번호 재설정 문의':'아이디 확인 문의',
        username, message:message.trim()});
      return json({ticket_id},201);
    }
    return json({},404);
  });
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const port=Number(process.env.ACCOUNT_PREVIEW_PORT || 8057);
  accountPreview().listen(port,'127.0.0.1',()=>console.log('http://127.0.0.1:'+port+'/#signup'));
}
