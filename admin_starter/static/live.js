// The authenticated viewer shares the dashboard renderer, not demo data or storage.
(() => {
  'use strict';
  const get = id => document.getElementById(id);
  const data = {m:[],plans:[],docs:[],asks:[],ref:[],cp:[],ed:[],logs:[],pay:[],
    visits:[],templates:[],couponHistoryLoaded:true};
  let auth, idle, ready=false, paymentState='idle', supportError=false;
  const note = text => {get('message').textContent=text;};
  const readOnly=()=>toast('이 항목은 조회만 가능합니다.');
  const count=v=>Number.isSafeInteger(v)?v.toLocaleString('ko-KR'):'—';
  function kst(v){
    const t=Date.parse(v);
    return Number.isFinite(t)?new Date(t+32400000).toISOString().slice(0,16).replace('T',' '):'—';
  }
  const request=async (path,method="GET",body)=>{
    const token=await auth.currentUser.getIdToken();
    const result=await fetch(path,{cache:'no-store',credentials:'omit',redirect:'error',
      method,body:body===undefined?undefined:JSON.stringify(body),
      headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json','X-FactAI-Content':'editor-v1'})}});
    if(!result.ok){
      const error=new Error(String(result.status));
      if(path.startsWith('/api/admin/plans')||path.startsWith('/api/admin/faqs')){
        const body=await result.json().catch(()=>null);
        if(typeof body?.detail==='string')error.detail=body.detail;
      }
      throw error;
    }
    return result.json();
  };
  async function pagesOf(path,key){
    const seen=new Set(), rows=[];
    let cursor='';
    do{
      const suffix=cursor?(path.includes('?')?'&':'?')+'after='+encodeURIComponent(cursor):'';
      const body=await request(path+suffix);
      if(!Array.isArray(body[key]))throw Error('format');
      rows.push(...body[key]);
      cursor=body.next_cursor;
      if(cursor && seen.has(cursor))throw Error('cursor');
      seen.add(cursor);
    }while(cursor);
    return rows;
  }
  function account(a,i){
    const profile=a.member_profile;
    const provider={'google.com':'구글','apple.com':'애플',naver:'네이버',kakao:'카카오'};
    const paid=a.subscription_state==='active';
    const granted=!paid && a.plan_code && a.plan_code!=='free';
    const code=paid?a.subscription_plan:granted?a.plan_code:a.payment_status?'free':null;
    const name=data.plans.find(p=>p.code===code)?.name || ({free:'Free',plus:'Plus',team:'Team'})[code] || '확인 불가';
    const end=Date.parse(paid?a.subscription_end:a.grant_expires_at);
    return {id:i+1,uid:a.uid,account:a.username||a.uid,name:a.display_name||'—',
      email:profile?profile.registered_email:a.email,at:kst(a.created_at),last:kst(a.last_login_at),
      status:a.status==='deleted'?'탈퇴':a.status==='active'?'정상':'이용 제한',
      signupMethod:a.username?'아이디':provider[profile?.login_provider]||'확인 불가',
      ad:profile?.preferences?.email,reviews:a.total_review_count, payment:a.payment_status,
      passes:[], benefits:[{name,code,type:paid?'유료':granted?'관리자 무상':code?'무료':'확인 불가',
        left:'—',end:Number.isFinite(end)&&(paid||granted)?kst(new Date(end-1).toISOString()).slice(0,10):'—'}]};
  }
  const faqSections={help:'이용 안내 · 처음부터, 차근차근',home:'홈페이지'};
  const faqPath='/api/admin/faqs';
  let faqVersion;
  function setFaqs(result){
    data.docs=result.items.map(x=>({...x,kind:'FAQ',cat:faqSections[x.section],at:kst(x.updatedAt)}));
    faqVersion=result.version;
    data.faqUnavailable=false;
  }
  async function reloadFaq(){
    try{setFaqs(await request(faqPath));}
    catch{data.faqUnavailable=true;}
    if(page===10)render();
  }
  function editFaq(index,toggle=false){
    const existing=data.docs[index];
    if(!existing && index!==-1)return;
    const item=existing||{section:'help',title:'',body:'',live:false};
    const version=faqVersion;
    const operation=toggle?(item.live?'비공개 전환':'게시하기'):(existing?'수정':'등록');
    const options=Object.entries(faqSections).map(([key,name])=>'<option value="'+key+'" '+(item.section===key?'selected':'')+'>'+name+'</option>').join('');
    const fields=toggle?'<h3>'+esc(item.title)+'</h3><p>'+esc(item.cat)+'에서 '+(item.live?'숨길까요?':'게시할까요?')+'</p>':
      '<label>표시 위치<select name="section" '+(existing?'disabled':'')+'>'+options+'</select></label>'+
      '<label>질문<input name="question" required maxlength="200" value="'+esc(item.title)+'"></label>'+
      '<label>답변<textarea name="answer" rows="8" required maxlength="3000">'+esc(item.body)+'</textarea></label>'+
      '<label class="flex"><input name="published" type="checkbox" '+(item.live?'checked':'')+'>사용자 화면에 게시</label>';
    modal('FAQ '+operation,'<form class="plan-form faq-form">'+fields+
      '<div class="notice">이용 안내의 질문은 마이페이지 고객센터에도 함께 반영됩니다.</div>'+
      '<p role="alert"></p><div class="tool">'+btn('취소','closeBox()')+
      '<button type="submit" class="primary">'+(toggle?operation:'저장')+'</button></div></form>');
    const dialog=get('modal'), form=dialog.querySelector('form'), input=form.elements;
    dialog.className='plan-dialog';
    if(!toggle)input.question.focus();
    form.onsubmit=async e=>{
      e.preventDefault();
      const error=form.querySelector('[role=alert]');
      const payload=toggle?{version,section:item.section,title:item.title,body:item.body,live:!item.live}:
        {version,section:input.section.value,title:input.question.value.trim(),body:input.answer.value.trim(),live:input.published.checked};
      if(!payload.title||!payload.body){error.textContent='질문과 답변을 입력해 주세요.';return;}
      const controls=[...dialog.querySelectorAll('input,textarea,select,button')].filter(el=>!el.disabled);
      const stop=ev=>ev.preventDefault();
      dialog.addEventListener('cancel',stop);
      controls.forEach(el=>el.disabled=true);
      try{
        const result=await request(existing?faqPath+'/'+encodeURIComponent(item.id):faqPath,existing?'PUT':'POST',payload);
        setFaqs(result);
        periods.delete(10);
        go(10);
        toast(payload.live?'FAQ를 게시했습니다.':'FAQ를 비공개로 저장했습니다.');
      }catch(err){
        error.textContent=err.detail||'FAQ 저장에 실패했습니다. 다시 시도해 주세요.';
        if(err.message==='409')await reloadFaq();
      }finally{
        controls.forEach(el=>el.disabled=false);
        dialog.removeEventListener('cancel',stop);
      }
    };
  }
  const policies=[['개인정보 처리방침','privacy-policy.html'],['서비스 이용약관','terms.html'],
    ['청약철회·해지·환불 정책','payment-refund.html'],['회원가입 개인정보 수집·이용 안내','notices/signup.html'],
    ['마케팅 목적 개인정보 이용 동의서','notices/marketing.html'],['광고성 정보 수신 동의서','notices/advertising.html']];
  let editor,planEditor;
  async function loadData(){
    const [members,products,tickets,docs]=await Promise.all([
      pagesOf('/api/admin/accounts?include_profile=true','accounts'),request('/api/admin/plans').catch(()=>{
        data.plansUnavailable=true;
        return request('/api/plans');
      }),
      pagesOf('/api/admin/support/tickets','tickets').catch(()=>null),request(faqPath).catch(()=>null)]);
    if(new Set(members.map(m=>m.uid)).size!==members.length)throw Error('cursor');
    data.plans=products.plans.map(p=>({...p,live:p.active!==false,at:kst(p.updatedAt)}));
    data.m=members.map(account).sort((a,b)=>a.at.localeCompare(b.at));
    supportError=!tickets;
    data.asks=(tickets||[]).map(t=>({...t,at:kst(t.created_at),answer:t.status==='closed'||t.status==='answered'}));
    if(docs)setFaqs(docs);else data.faqUnavailable=true;
  }
  async function payments(){
    paymentState='loading';
    const out=[];
    try{
      for(const m of data.m){
        if(page!==3){paymentState='idle';return;}
        if(m.payment==='unpaid')continue;
        const rows=await pagesOf('/api/admin/accounts/'+encodeURIComponent(m.uid)+'/payments','payments');
        for(const p of rows)if(!p.test)out.push({...p,id:m.id,at:kst(p.paid_at)});
      }
      data.pay=out.sort((a,b)=>b.at.localeCompare(a.at));
      paymentState='done';
    }catch{paymentState='error';}
    if(page===3)draw();
  }
  function dashboard(){
    const members=data.m.filter(m=>m.at!=='—'&&m.at.slice(0,10)<=periodEnd&&m.status!=='탈퇴');
    const trend=series(members,range), allKnown=data.m.every(m=>Number.isSafeInteger(m.reviews));
    const requests=allKnown?sum(data.m.map(m=>m.reviews)):'—';
    const cards=kpi('종료일 기준 회원',members.length,0,'<strong>+'+sum(trend)+'명</strong>　기간 내 가입·현재 잔존',trend)
      +kpi('AI 교정 요청',requests,1,allKnown?'현재 회원 누적 · 기간별 미집계':'미집계',[])
      +kpi('초대 링크 가입','—',2,'미집계',[])+kpi('쿠폰 지급','—',3,'미집계',[]);
    const recent=[...data.m].reverse().filter(m=>m.at!=='—').slice(0,6);
    return title('대시보드')+dates()+'<div class=grid>'+cards+'</div>'+
      '<div class="card stats"><div class=row><h2>회원 가입 추이</h2>'+btn('회원 보기','go(1)','link')+
      '</div>'+signupPanel()+'</div><div class=split>'+campaign()+'</div>'+usagePanel()+
      table('최근 가입 회원',btn('전체 보기','go(1)','link'),['회원 번호','닉네임','회원 상태','현재 이용 요금제','이메일','가입일시'],
        recent.map(m=>[esc(m.account),nick(m.id),mrow(m)[5],planBadge(m),esc(m.email||'—'),m.at]),recent.map(m=>'detail('+m.id+')'));
  }
  function campaign(){
    return '<section class=card><div class=row><h2>친구 초대 성과</h2>'+btn('초대 이력','go(4,2)','link')+
      '</div><p>초대 경로별 실적은 현재 운영 API에서 제공하지 않습니다.</p><div class=flowRow>'+
      ['링크 유입','초대 링크 가입','가입 후 첫 결제'].map(s=>'<div><small>'+s+'</small><b>—</b><span class=meter></span><small>미집계</small></div>').join('')+
      '</div></section><div class=card><div class=row><h2>친구 초대 이벤트</h2>'+pill('미연동')+'</div>'+
      ticket().replace('1개월 무료 쿠폰','—')+row('이벤트 기간','—')+row('회원별 지급 한도','—')+row('누적 지급','—')+btn('이벤트 설정','go(4,1)','full blue')+'</div>';
  }
  function promotion(){
    return title('친구 초대',btn('초대 링크 테스트','live.readOnly()','primary'))+
      tabs(['이벤트 현황','이벤트 설정','초대 이력'])+(tab?'<div class=card>운영 서버에서 초대 데이터를 제공하지 않습니다.</div>':'<div class=split>'+campaign()+'</div>');
  }
  function stat(i){
    const {s,e}=spanBins()[i];
    const list=data.m.filter(m=>m.at.slice(0,10)>=s&&m.at.slice(0,10)<=e);
    box('신규 가입 · '+list.length+'명',table('회원 내역','',['회원','가입 경로','가입일','첫 결제일','상품'],
      list.map(m=>[nick(m.id)+' #'+esc(m.account),'—',m.at,'—','—']),list.map(m=>'detail('+m.id+')')));
    get('modal').className='dateModal';
  }
  function detail(m){
    const consent=m.ad===true?'동의':m.ad===false?'미동의':'—';
    const profile='<section class=profile><div class=row><span class=avatar>'+esc([...m.name][0])+'</span>'+
      pill(m.status,m.status==='정상'?'green':'red')+'</div><h2>'+nick(m.id)+'</h2><p>'+esc(m.email||'—')+'</p>'+
      row('가입 경로','—')+row('가입 방식',esc(m.signupMethod))+row('가입일시',m.at)+row('탈퇴일시','—')+
      row('이메일 수신 동의',consent)+row('교정 완료',count(m.reviews))+row('초대 성공','—')+row('사용 가능 쿠폰','—')+
      row('전체 발급 쿠폰','—')+row('무료 쿠폰 종료일','—')+'</section>';
    const right='<section class=passList><div class=row><h2>현재 요금제</h2><div class=tool>'+
      btn('쿠폰 지급','live.readOnly()','blue')+btn('+ 이용권 지급','live.readOnly()','primary')+'</div></div>'+
      '<div class=card>'+planBadge(m)+row('이용 종료일',m.benefits[0].end)+row('최근 로그인',m.last)+
      row('결제 상태',paymentLabel(m.payment))+'</div></section>';
    modal('회원 상세 · #'+esc(m.account)+' · '+nick(m.id),'<div class=memberLayout>'+profile+right+'</div>');
    get('modal').className='memberBox';
  }
  const paymentLabel=v=>({paid:'결제 완료',unpaid:'미결제',refunded:'환불 완료',partial_refund:'부분 환불'})[v]||'—';
  function list(p,add){
    if(p===2){
      for(const m of [...data.m].reverse())add(['—',esc(m.account),nick(m.id),'—',pill('누적 '+count(m.reviews))],'detail('+m.id+')');
      return {cols:['교정일시','회원 번호','닉네임','글자 수','처리 결과']};
    }
    if(p===3){
      for(const r of data.pay.filter(inPeriod))add([r.at,nick(r.id),esc(r.name||r.plan_code),count(r.amount)+'원',pill(paymentLabel(r.status)),'—']);
      return {cols:['결제일시','회원','상품','금액','상태','처리'],idx:4};
    }
    if(p===6){
      data.asks.forEach((x,i)=>{
        if(inPeriod(x))add([x.at,esc(x.withdrawn?'탈퇴 회원':x.guest?'비회원':x.username||'회원'),esc(x.subject),
          pill(x.answer?'처리 완료':'처리 대기',x.answer?'green':'red'),btn('답변 보기','live.ticket('+i+')')]);
      });
      return {cols:['접수일','회원','문의 내용','답변 상태','관리'],idx:3};
    }
    if(p===7)return editor.list(add);
    return {cols:[]};
  }
  function message(p){
    if(p===2&&periodActive())return '운영 서버는 회원별 누적 교정 횟수만 제공합니다.';
    if(p===3&&paymentState!=='done')return paymentState==='error'?'결제 내역을 가져오지 못했습니다.':'결제 내역을 조회하는 중입니다.';
    if(p===6&&supportError)return '문의 내역을 불러오지 못했습니다.';
    if(p===8||p===5)return '현재 운영 API에서 제공하지 않는 항목입니다.';
    return '';
  }
  function showTicket(i){
    const t=data.asks[i];
    modal(esc(t.subject),'<p class=answer>'+esc(t.message||'—')+'</p>'+
      (t.replies||[]).map(r=>'<div class=divider>'+esc(r.message)+'</div>').join(''));
  }
  function afterRender(){
    if(page===7)editor.load();
    if(page===3 && paymentState==='idle')payments();
    const badge=get('head').querySelector('.pill');
    badge.title='운영 환경 · 요금제, FAQ, 콘텐츠 및 약관 편집 가능';
    get('side').querySelector('.foot button').title='로그아웃 및 운영 환경 설정';
    if(page===1){
      const source=get('app').querySelector('select[name=source]');
      if(source)source.disabled=true;
    }
    if(page===5&&!tab)get('app').querySelector('.couponGrid').innerHTML='<div class=card>'+message(5)+'</div>';
    for(const b of get('app').querySelectorAll('button[data-action]')){
      if(/^(newCoupon|sendCoupon|toggleItem|testInvite)\(/.test(b.getAttribute('data-action'))){
        b.disabled=true;b.title='읽기 전용';
      }
    }
  }
  function logout(){
    document.body.replaceChildren();
    auth.signOut().finally(()=>location.replace('/'));
  }
  function settings(){
    modal('운영 환경 설정','<p>요금제, FAQ, 콘텐츠와 약관을 수정할 수 있습니다. 그 외 항목은 읽기 전용입니다. 새로고침하면 다시 로그인해야 합니다.</p>'+
      '<p><a href="/operations.html" target="_blank" rel="noopener">회원·결제·문의 운영 도구 열기 ↗</a></p>'+btn('로그아웃','live.logout()','full'));
  }
  function alerts(){
    modal('처리 대기',btn('환불 요청 미집계','go(3)','full')+
      btn('문의 대기 '+(supportError?'—':data.asks.filter(x=>!x.answer).length+'건'),'go(6)','full'));
  }
  async function open(){
    window.liveAdmin={data,editFaq,reloadFaq,readOnly,settings,logout,alerts,dashboard,promotion,stat,detail,list,
      plans:()=>planEditor.view(),afterRender,message,ticket:showTicket};
    for(const file of ['console','stats','filters','content','plan-editor','actions']){
      await new Promise((resolve,reject)=>{
        const s=document.createElement('script');
        s.src='/'+file+'.js';s.onload=resolve;s.onerror=reject;document.head.append(s);
      });
    }
    editor=window.createContentEditor({request,policies,kst});
    window.liveAdmin.editor=editor;
    planEditor=window.createPlanEditor({request,kst,data});
    signupMethods.splice(0,1,'아이디');
    if(location.hash==='#faq')go(10);else if(location.hash==='#content')go(7);else if(location.hash==='#plans')go(9);else render();
    get('gate').remove();get('side').hidden=false;document.querySelector('main').hidden=false;
    const reset=()=>{clearTimeout(idle);idle=setTimeout(logout,15*60*1000);};
    for(const event of ['keydown','pointerdown','scroll'])document.addEventListener(event,reset,{passive:true});
    reset();
  }
  async function init(){
    const config=await (await fetch('/__/firebase/init.json',{cache:'no-store'})).json();
    if(config.projectId!=='factaiwrite')throw Error('config');
    firebase.initializeApp(config);
    auth=firebase.auth();
    await auth.setPersistence(firebase.auth.Auth.Persistence.NONE);
    await auth.signOut();
    get('login').onsubmit=async e=>{
      e.preventDefault();
      const input=get('login-password'),id=get('login-id').value.trim().toLowerCase();
      if(!/^[a-z][a-z0-9_]{3,19}$/.test(id))return note('아이디를 확인해 주세요.');
      get('enter').disabled=true;
      try{
        note('관리자 권한을 확인하고 있습니다.');
        const signIn=auth.signInWithEmailAndPassword(id+'@id.factaiwrite.web.app',input.value);
        input.value='';
        const {user}=await signIn;
        if((await user.getIdTokenResult(true)).claims.role!=='admin')throw Error('403');
        note('운영 데이터를 조회하고 있습니다.');
        await loadData();
        ready=true;
        await open();
      }catch(error){
        input.value='';
        await auth.signOut();
        if(ready){location.reload();return;}
        note(error.message==='403'?'관리자 권한이 필요합니다.':
          ['auth/wrong-password','auth/user-not-found','auth/invalid-credential','auth/invalid-login-credentials'].includes(error.code)?
          '아이디와 비밀번호를 확인해 주세요.':'연결에 실패했습니다. '+(error.code||(/^[0-9]{3}$/.test(error.message)?error.message:'다시 시도해 주세요.')));
        get('enter').disabled=false;
      }
    };
    note('');get('enter').disabled=false;
  }
  window.addEventListener('pagehide',()=>{if(ready)document.body.replaceChildren();});
  window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
  init().catch(()=>note('운영 로그인 서비스를 불러오지 못했습니다. 새로고침해 주세요.'));
})();
