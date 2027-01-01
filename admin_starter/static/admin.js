/* FactAIwrite admin console. The admin claim is checked by the server on every
 * call; hiding UI here is convenience only. Temporary passwords are shown once
 * and never stored in the page beyond the open dialog. */
(() => {
  'use strict';
  const SDK = '/__/firebase/12.6.0/';
  const ID_DOMAIN = 'id.factaiwrite.web.app';
  const ID_PATTERN = /^[a-z][a-z0-9_]{3,19}$/;
  const $ = id => document.getElementById(id);
  let auth = null, target = null, session = 0, query = 0;
  const ops = window.createOperations(api);
  ops.setMemberDialogs?.({openHistory,openPrices:account=>openPrices(account,true)});

  const authMessages = {
    'auth/invalid-credential': '아이디 또는 비밀번호가 올바르지 않습니다.',
    'auth/invalid-login-credentials': '아이디 또는 비밀번호가 올바르지 않습니다.',
    'auth/too-many-requests': '시도가 많아 잠시 제한되었습니다. 잠시 후 다시 시도해 주세요.',
    'auth/network-request-failed': '네트워크 연결을 확인해 주세요.',
    'auth/user-disabled': '이용이 제한된 계정입니다.',
  };

  function status(text) { $('admin-status').textContent = text; }
  function show(view) {
    $('login-view').hidden = view !== 'login';
    $('welcome').hidden = view === 'console';
    $('operations').hidden = view !== 'console';
    if (view === 'console') ops.start(); else ops.clear();
    const signedIn = view === 'console';
    $('admin-logout').hidden = !signedIn && !auth?.currentUser;
    $('admin-who').hidden = !auth?.currentUser;
  }
  function load(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src; script.onload = resolve; script.onerror = reject;
      document.head.append(script);
    });
  }
  async function api(path, options = {}) {
    const token = await auth.currentUser.getIdToken();
    const response = await fetch(path, {...options, headers: {'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + token, ...(options.headers || {})}});
    let data = null;
    try { data = await response.json(); } catch (_) { data = null; }
    if (!response.ok) throw {status: response.status, detail: data?.detail || '요청을 처리하지 못했습니다.'};
    return data;
  }
  const planNames = new Map([['free','없음'],['plus','Plus'],['team','Team']]);
  const payments = new Map([['paid','결제 완료'],['unpaid','미결제'],['refunded','환불 완료'],['partial_refund','부분 환불']]);
  let grantTarget = null;
  function cell(text, className) {
    const td = document.createElement('td');
    if (className) { const span = document.createElement('span'); span.className = className; span.textContent = text; td.append(span); }
    else td.textContent = text;
    return td;
  }

  const kstDay=ms=>new Date(ms+9*3600000).toISOString().slice(0,10);
  const lastDay=iso=>iso?kstDay(Date.parse(iso)-1):'';
  const paidTime=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  function subline(td,text){
    const line=document.createElement('small');line.textContent=text;td.append(line);
  }
  function showPeriod(){
    const enabled=$('grant-plan').value!=='free';
    $('grant-period').hidden=!enabled;
    $('grant-end').disabled=!enabled;
    $('grant-end').required=enabled;
    $('grant-end').min=kstDay(Date.now());
  }
  $('grant-plan').onchange=showPeriod;
  function paymentCells(row,a){
    const pack=a.paid_plan==='review20';
    const product=pack?'20회 횟수권':planNames.get(a.paid_plan);
    const cycle={monthly:'1개월',yearly:'1년'}[a.paid_cycle]||'';
    const paid=cell(product?(a.paid_test?'테스트 · ':'')+product+' '+cycle:'—');
    if(a.paid_at)subline(paid,kstDay(Date.parse(a.paid_at))+' '+paidTime.format(new Date(a.paid_at)));
    if(pack)subline(paid,'횟수 소진 또는 탈퇴 시 종료');
    const end=a.subscription_end;
    const term=cell(end?(planNames.get(a.subscription_plan)||'유료 이용권')+' · '+
      (a.subscription_state==='expired'?'만료':a.subscription_state!=='active'?'종료':a.renewing?'자동 갱신':'이용 중'):'—');
    if(end)subline(term,lastDay(end)+'까지');
    row.append(paid,term);
  }
  let expiryTimer, listing={prefix:'',cursors:[],next:null};
  const prevPage=$('members-prev'), nextPage=$('members-next');
  prevPage.onclick=()=>search(listing.prefix,listing.cursors.slice(0,-1));
  nextPage.onclick=()=>search(listing.prefix,[...listing.cursors,listing.next]);
  const refreshList=()=>search(listing.prefix,listing.cursors);
  async function search(prefix,cursors=[]) {
    clearTimeout(expiryTimer);
    prevPage.disabled=nextPage.disabled=true;
    $('search-error').textContent = '';
    const body = $('accounts-body'), ticket = ++query, epoch = session;
    try {
      const after=cursors.length?'&after='+encodeURIComponent(cursors.at(-1)):'';
      const data = await api('/api/admin/accounts?q=' + encodeURIComponent(prefix)+after, {method: 'GET'});
      if (ticket !== query || epoch !== session) return;
      if(!data.accounts.length && cursors.length)return search(prefix,cursors.slice(0,-1));
      listing={prefix,cursors,next:data.next_cursor};
      const offset=cursors.length*20;
      $('members-page').textContent=data.accounts.length?
        (cursors.length+1)+'페이지 · '+(offset+1)+'–'+(offset+data.accounts.length)+'번째 · 페이지당 20명':'0명';
      body.replaceChildren();
      const headings = Array.from($('accounts-table').tHead.rows[0].cells, th => th.textContent);
      for (const account of data.accounts) {
        const row = document.createElement('tr');
        const state = account.status !== 'active' ? '이용 제한' : account.must_change_password ? '변경 대기' : '이용 중';
        row.append(cell(account.username || account.email || '—'), cell(account.display_name || '—'),
          cell(account.created_at?kstDay(Date.parse(account.created_at)):'미확인'),
          cell(state, 'pill' + (state === '이용 중' ? '' : ' warn')), cell(payments.get(account.payment_status) || '미확인'));
        const historyButton=document.createElement('button');
        historyButton.type='button';historyButton.className='history-link';
        historyButton.textContent=row.cells[0].textContent;
        historyButton.setAttribute('aria-label',(account.username||account.email||account.display_name||account.uid)+' 전체 결제 내역');
        historyButton.setAttribute('aria-haspopup','dialog');
        row.cells[0].replaceChildren(historyButton);
        row.onclick=e=>{
          if(e.target.closest('button')!==historyButton && (e.target.closest('button')||window.getSelection()?.toString()))return;
          openHistory(account);
        };
        paymentCells(row,account);
        const grant = cell(planNames.get(account.plan_code) || '미확인');
        const change = document.createElement('button'); change.type='button'; change.className='quiet grant-change';
        change.textContent='변경'; change.setAttribute('aria-label',(account.username || '회원')+' 이용권 변경');
        change.disabled=!planNames.has(account.plan_code);
        change.onclick=()=>{
          grantTarget=account;
          $('grant-account').textContent=(account.username || account.uid)+' · 현재 관리자 이용권 '+planNames.get(account.plan_code);
          $('grant-plan').value=account.plan_code; $('grant-error').textContent=''; $('grant-reason').value=''; $('grant-save').disabled=false;
          $('grant-end').value=account.plan_code==='free'?'':lastDay(account.grant_expires_at);
          showPeriod();
          $('grant-dialog').showModal();
        };
        grant.append(change);
        if(account.grant_expires_at)subline(grant,lastDay(account.grant_expires_at)+(account.plan_code==='free'?' 만료':'까지'));
        else if(account.plan_code && account.plan_code!=='free')subline(grant,'만료일 미지정');
        const count=account.total_review_count;
        row.append(grant,cell(Number.isSafeInteger(count)&&count>=0 ? count.toLocaleString('ko-KR')+'회' : '미집계'));
        const actionCell = document.createElement('td');
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'quiet'; button.textContent = '비밀번호 재설정';
        button.setAttribute('aria-label', (account.username || '회원') + ' 비밀번호 재설정');
        button.disabled = account.uid === auth.currentUser.uid;
        if (button.disabled) button.title = '본인 비밀번호는 사용자 사이트의 내 계정에서 변경합니다.';
        button.addEventListener('click', () => openReset(account));
        const price=document.createElement('button');
        price.type='button';price.className='quiet';price.textContent='상품 금액';
        price.setAttribute('aria-label',(account.username || account.display_name || '회원')+' 상품 금액');
        price.onclick=()=>openPrices(account);
        const controls = document.createElement('div');
        controls.className = 'member-actions';
        controls.append(price,button);
        actionCell.append(controls);
        if(account.role!=='admin'&&account.uid!==auth.currentUser.uid){
          const remove=document.createElement('button');
          remove.type='button';remove.className='remove-account';remove.textContent='삭제';
          remove.setAttribute('aria-label',(account.username||account.display_name||account.uid)+' 계정 삭제');
          remove.onclick=()=>openDelete(account);controls.append(remove);
        }
        row.append(actionCell);
        Array.from(row.cells).forEach((td,index)=>{ td.dataset.label = headings[index]; });
        body.append(row);
      }
      $('accounts-table').hidden = !data.accounts.length;
      const now=Date.now();
      const next=Math.min(...data.accounts.flatMap(a=>[a.subscription_end,a.grant_expires_at])
        .map(v=>Date.parse(v)).filter(t=>t>now));
      if(next-now<2147480000)expiryTimer=setTimeout(()=>{
        if(epoch===session&&ticket===query&&!$('accounts-table').hidden)refreshList();
      },next-now+1000);
      $('accounts-empty').hidden = !!data.accounts.length;
    } catch (error) {
      if (ticket !== query || epoch !== session) return;
      $('search-error').textContent = error.detail || '회원 정보를 불러오지 못했습니다.';
    } finally {
      if(ticket===query&&epoch===session){
        prevPage.disabled=!listing.cursors.length;nextPage.disabled=!listing.next;
      }
    }
  }

  const deletion=$('delete-member'),deleteForm=$('delete-member-form'),deleteSubmit=$('delete-submit');
  let deleteTarget=null;
  function openDelete(account){
    deleteTarget={uid:account.uid,key:account.username||account.uid,epoch:session};
    deleteForm.reset();deleteSubmit.disabled=true;$('delete-cancel').disabled=false;
    $('delete-who').textContent=(account.display_name||'이름 없음')+' · '+(account.username||'아이디 없음');
    $('delete-key').textContent=deleteTarget.key;$('delete-error').textContent='';
    deletion.showModal();
  }
  deleteForm.oninput=()=>{
    deleteSubmit.disabled=!deleteTarget||deleteTarget.busy||$('delete-check').value!==deleteTarget.key||!$('delete-reason').value.trim();
  };
  $('delete-cancel').onclick=()=>deletion.close();
  deletion.oncancel=e=>{if(deleteTarget?.busy)e.preventDefault();};
  deletion.onclose=()=>{if(!deletion.open){deleteTarget=null;deleteForm.reset();$('delete-who').textContent=$('delete-key').textContent='';}};
  deleteForm.onsubmit=async e=>{
    e.preventDefault();
    const item=deleteTarget;
    if(!item||item.busy||deleteSubmit.disabled||item.epoch!==session)return;
    const payload={confirm:$('delete-check').value,reason:$('delete-reason').value.trim()};
    if(payload.confirm!==item.key||!payload.reason)return;
    item.busy=deleteSubmit.disabled=$('delete-cancel').disabled=true;
    $('delete-error').textContent='삭제 처리 중입니다.';
    try{
      const result=await api('/api/admin/accounts/'+encodeURIComponent(item.uid),{method:'DELETE',body:JSON.stringify(payload)});
      if(item!==deleteTarget||item.epoch!==session)return;
      if(!result?.deleted)throw Error();
      deletion.close();status('회원 계정을 삭제했습니다.');refreshList();
    }catch(err){
      if(item!==deleteTarget||item.epoch!==session)return;
      item.busy=$('delete-cancel').disabled=false;
      $('delete-check').value='';
      $('delete-error').textContent=err.status===503?'삭제 완료를 확인하지 못했습니다. 2분 후 회원 목록을 확인해 주세요.':
        typeof err.detail==='string'?err.detail:'삭제 상태를 확인해 주세요.';
    }
  };

  const historyDialog=$('history-dialog'), historyBody=$('history-body'), more=$('history-more');
  let historyTarget=null;
  function historyRow(p){
    const pack=p.plan_code==='review20'||p.kind==='review_pack';
    const row=document.createElement('tr');
    const product=cell(p.name||planNames.get(p.plan_code)||(pack?'20회 횟수권':p.plan_code||'상품 미확인'));
    const cycle={monthly:'1개월',yearly:'1년',once:'1회 결제'}[p.cycle];
    const kind={renewal:'자동 갱신',billing_setup:'첫 정기결제',pass:'단건 결제'}[p.kind];
    subline(product,[cycle,kind].filter(Boolean).join(' · '));
    const money=n=>Number.isSafeInteger(n)?n.toLocaleString('ko-KR')+(p.currency==='KRW'?'원':' '+p.currency):'미확인';
    const amountCell=cell(money(p.amount));
    if(p.refunded>0)subline(amountCell,'환불 '+money(p.refunded));
    const paid=cell(p.paid_at?kstDay(Date.parse(p.paid_at)):'미확인');
    if(p.paid_at)subline(paid,paidTime.format(new Date(p.paid_at)));
    const expiry=cell(pack?'기한 없음':lastDay(p.expires_at)||'미확인');
    if(pack)subline(expiry,'소진 또는 탈퇴 시 종료');
    else if(p.expires_at&&Date.parse(p.expires_at)<=Date.now())subline(expiry,'기간 만료');
    const state=cell(payments.get(p.status)||'미확인',p.status==='paid'?'pill':'pill warn');
    if(p.test)subline(state,'테스트 결제');
    row.append(product,amountCell,paid,expiry,state);
    return row;
  }
  function openHistory(account){
    historyTarget={uid:account.uid,epoch:session,cursor:null};
    $('history-user').textContent=[account.username||account.uid,account.display_name].filter(Boolean).join(' · ');
    historyBody.replaceChildren();$('history-scroll').hidden=true;
    historyDialog.showModal();
    loadHistory();
  }
  async function loadHistory(){
    const target=historyTarget;
    if(!target||target.busy)return;
    const message=$('history-status');
    more.hidden=true;target.busy=true;message.textContent='결제 내역을 불러오는 중입니다.';
    const current=()=>target===historyTarget&&target.epoch===session&&historyDialog.open;
    try{
      const suffix=target.cursor?'?after='+encodeURIComponent(target.cursor):'';
      const result=await api('/api/admin/accounts/'+encodeURIComponent(target.uid)+'/payments'+suffix);
      if(!current())return;
      const first=historyBody.rows.length;
      historyBody.append(...result.payments.map(historyRow));
      target.cursor=result.next_cursor;
      const count=historyBody.rows.length;
      $('history-scroll').hidden=!count;
      if(first&&count>first)historyBody.rows[first].scrollIntoView({block:'nearest'});
      message.textContent=count?(target.cursor?count+'건 표시 중':'전체 '+count+'건'):'결제 내역이 없습니다.';
      more.textContent='이전 결제 더 보기';more.hidden=!target.cursor;
    }catch(err){
      if(!current())return;
      message.textContent=typeof err.detail==='string'?err.detail:'결제 내역을 불러오지 못했습니다.';
      more.textContent='다시 조회';more.hidden=false;
    }finally{target.busy=false;}
  }
  more.onclick=loadHistory;
  $('history-close').onclick=()=>historyDialog.close();
  historyDialog.onclose=()=>{
    if(historyDialog.open)return; // A previous close event may arrive after reopening.
    historyTarget=null;historyBody.replaceChildren();$('history-user').textContent='';$('history-status').textContent='';
  };

  const priceDialog=$('price-dialog'), products=$('price-product'), amount=$('price-amount');
  let pricing=null;
  $('price-close').onclick=()=>priceDialog.close();
  priceDialog.onclose=()=>{pricing=null;$('price-form').reset();products.replaceChildren();};
  function showPrice(){
    const item=pricing.items.get(products.value);
    $('price-base').textContent='기본 판매가 '+item.base.toLocaleString('ko-KR')+'원';
    amount.disabled=$('price-default').checked;
    amount.value=amount.disabled?item.base:item.current;
    $('price-result').textContent='';
  }
  products.onchange=()=>{$('price-default').checked=false;showPrice();};
  $('price-default').onchange=showPrice;
  async function openPrices(account,readOnly=false){
    amount.readOnly=$('price-reason').readOnly=readOnly;
    const target=pricing={path:'/api/admin/accounts/'+encodeURIComponent(account.uid)+'/prices',items:new Map()};
    $('price-user').textContent=(account.username || account.uid)+' · '+(account.display_name || '이름 없음');
    $('price-result').textContent='상품을 불러오는 중입니다.';
    $('price-base').textContent='';$('price-save').disabled=true;products.disabled=$('price-default').disabled=true;
    priceDialog.showModal();
    try{
      const data=await api(target.path);
      if(pricing!==target)return;
      target.version=data.version;
      for(const plan of data.plans){
        const cycles={plus:['monthly','yearly'],team:['monthly','yearly'],review20:['once']}[plan.code] || [];
        for(const cycle of cycles){
          const base=plan.prices?.[cycle], key=plan.code+'_'+cycle;
          if(!Number.isSafeInteger(base)||base<=0)continue;
          const current=data.prices[key]??base;
          const label=plan.name+' '+({monthly:'1개월',yearly:'1년',once:'1회 결제'})[cycle];
          target.items.set(key,{base,current,label});
          products.add(new Option(label+' · '+current.toLocaleString('ko-KR')+'원'+(key in data.prices?' (회원가)':''),key));
        }
      }
      if(!target.items.size)throw Error();
      products.disabled=false;$('price-default').disabled=$('price-save').disabled=readOnly;showPrice();
    }catch(e){if(pricing===target)$('price-result').textContent=e.detail||'상품을 불러오지 못했습니다.';}
  }
  $('price-form').onsubmit=async e=>{
    e.preventDefault();
    const target=pricing, product=products.value, reason=$('price-reason').value.trim();
    if(!target || $('price-save').disabled)return;
    if(!reason){$('price-result').textContent='변경 사유를 입력해 주세요.';return;}
    const item=target.items.get(product), value=amount.disabled?null:amount.valueAsNumber;
    const display=(value??item.base).toLocaleString('ko-KR')+'원';
    if(!confirm($('price-user').textContent+' · '+item.label+' 금액을 '+display+'으로 적용할까요?'))return;
    $('price-save').disabled=products.disabled=$('price-default').disabled=amount.disabled=true;
    try{
      const result=await api(target.path,{method:'PUT',body:JSON.stringify({version:target.version,product,amount:value,reason})});
      if(target!==pricing)return;
      target.version=result.version;item.current=value??item.base;
      products.selectedOptions[0].textContent=item.label+' · '+display+(value===null?'':' (회원가)');
      $('price-default').checked=false;$('price-reason').value='';
      $('price-result').textContent=item.label+' · '+display+' 저장 완료';
    }catch(err){if(target===pricing)$('price-result').textContent=typeof err.detail==='string'?err.detail:'금액을 저장하지 못했습니다.';}
    finally{if(target===pricing){$('price-save').disabled=products.disabled=$('price-default').disabled=false;amount.disabled=$('price-default').checked;}}
  };

  function openReset(account) {
    target = account;
    $('reset-target').textContent = `대상: ${account.username || account.uid} · ${account.display_name || '이름 없음'}`;
    $('reset-reason').value = ''; $('reset-error').textContent = '';
    $('reset-form').hidden = false; $('reset-result').hidden = true;
    $('reset-submit').disabled = false;
    $('reset-dialog').showModal(); $('reset-reason').focus();
  }
  function closeReset() {
    $('reset-password').textContent = '';
    target = null; $('reset-dialog').close();
  }

  async function refreshAdmin(user) {
    document.querySelectorAll('dialog.member-detail').forEach(dialog=>dialog.close());
    if(deletion.open)deletion.close();
    listing={prefix:'',cursors:[],next:null};
    if(historyDialog.open)historyDialog.close();
    clearTimeout(expiryTimer);
    const epoch = ++session;
    if(priceDialog.open)priceDialog.close();
    if ($('grant-dialog').open) $('grant-dialog').close();
    show('checking'); $('accounts-body').replaceChildren(); $('accounts-table').hidden = true; $('accounts-empty').hidden = true;
    $('search-id').value = ''; $('search-error').textContent = ''; if ($('reset-dialog').open) closeReset();
    if (!user) { $('admin-who').textContent = ''; show('login'); status('관리자 아이디로 로그인하세요.'); return; }
    const local = (user.email || '').endsWith('@' + ID_DOMAIN) ? user.email.split('@')[0] : (user.email || '');
    $('admin-who').textContent = local + ' 로그인';
    const token = await user.getIdTokenResult(true);
    if (session !== epoch || auth.currentUser !== user) return;
    if (token.claims.role !== 'admin') {
      show('login'); $('admin-logout').hidden = false;
      status('이 계정에는 관리자 권한이 없습니다. 다른 아이디로 로그인하세요.');
      return;
    }
    show('console'); status('관리자 권한을 확인했습니다.');
    search('');
  }

  async function init() {
    try {
      const config = await fetch('/__/firebase/init.json').then(r => r.ok ? r.json() : null);
      if (!config?.apiKey) throw new Error('config');
      await load(SDK + 'firebase-app-compat.js');
      await load(SDK + 'firebase-auth-compat.js');
      window.firebase.initializeApp(config);
      auth = window.firebase.auth();
      // Require explicit sign-in on each new page load, including legacy tab sessions.
      await auth.setPersistence(window.firebase.auth.Auth.Persistence.NONE);
      await auth.signOut();
      auth.onAuthStateChanged(user => { refreshAdmin(user).catch(() => status('권한을 확인하지 못했습니다. 새로고침해 주세요.')); });
    } catch (_) {
      status('관리자 로그인을 불러오지 못했습니다.');
    }
  }

  $('login-form').addEventListener('submit', async event => {
    event.preventDefault();
    const id = $('login-id').value.trim().toLowerCase();
    const password = $('login-password').value;
    $('login-error').textContent = '';
    if (!ID_PATTERN.test(id) || !password) { $('login-error').textContent = '아이디와 비밀번호를 확인해 주세요.'; return; }
    $('login-submit').disabled = true;
    try {
      if (auth.currentUser) await auth.signOut();
      await auth.signInWithEmailAndPassword(id + '@' + ID_DOMAIN, password);
    } catch (error) {
      $('login-error').textContent = authMessages[error.code] || '로그인하지 못했습니다.';
    } finally {
      $('login-password').value = ''; $('login-submit').disabled = false;
    }
  });
  $('admin-logout').addEventListener('click', () => auth?.signOut());
  $('search-form').addEventListener('submit', event => {
    event.preventDefault();
    const prefix = $('search-id').value.trim().toLowerCase();
    if (prefix && !/^[a-z0-9_]{1,20}$/.test(prefix)) { $('search-error').textContent = '아이디는 영문 소문자·숫자·밑줄로 검색해 주세요.'; return; }
    search(prefix);
  });
  $('grant-cancel').onclick=()=>$('grant-dialog').close();
  $('grant-dialog').addEventListener('close',()=>{grantTarget=null;$('grant-reason').value='';});
  $('grant-form').onsubmit=async event=>{
    event.preventDefault();
    const epoch=session, target=grantTarget, plan=$('grant-plan').value, reason=$('grant-reason').value.trim();
    if(!target || $('grant-save').disabled)return;
    const expires_on=plan==='free'?null:$('grant-end').value;
    if((plan===target.plan_code && (plan==='free'||expires_on===lastDay(target.grant_expires_at))) || !reason){
      $('grant-error').textContent='이용권 또는 만료일을 변경하고 사유를 입력하세요.';return;
    }
    if(plan!=='free'&&(!expires_on||expires_on<kstDay(Date.now()))){$('grant-error').textContent='만료일은 오늘부터 선택할 수 있습니다.';return;}
    $('grant-save').disabled=true;
    try{
      await api('/api/admin/accounts/'+encodeURIComponent(target.uid)+'/plan',{method:'POST',body:JSON.stringify({plan_code:plan,reason,expires_on})});
      if(epoch!==session)return;
      if(grantTarget===target && $('grant-dialog').open)$('grant-dialog').close();
      status('관리자 이용권 변경을 저장했습니다.');refreshList();
    }catch(e){if(epoch===session && target===grantTarget){$('grant-error').textContent=e.detail||'변경하지 못했습니다.';$('grant-save').disabled=false;}}
  };
  $('reset-cancel').addEventListener('click', closeReset);
  $('reset-done').addEventListener('click', () => { closeReset(); refreshList(); });
  $('reset-dialog').addEventListener('close', () => { $('reset-password').textContent = ''; });
  $('reset-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('reset-password').textContent); $('reset-copy').textContent = '복사됨'; }
    catch (_) { $('reset-copy').textContent = '직접 선택해 복사하세요'; }
  });
  $('reset-form').addEventListener('submit', async event => {
    event.preventDefault();
    const reason = $('reset-reason').value.trim();
    if (!reason) { $('reset-error').textContent = '사유를 입력해 주세요.'; $('reset-reason').focus(); return; }
    if (!target) return;
    const epoch = session, account = target;
    $('reset-submit').disabled = true;
    try {
      const data = await api(`/api/admin/accounts/${encodeURIComponent(target.uid)}/password-reset`,
        {method: 'POST', body: JSON.stringify({reason})});
      if (epoch !== session || target !== account || !$('reset-dialog').open) return;
      $('reset-password').textContent = data.temporary_password;
      $('reset-copy').textContent = '복사';
      $('reset-form').hidden = true; $('reset-result').hidden = false; $('reset-done').focus();
    } catch (error) {
      $('reset-error').textContent = error.detail || '재설정하지 못했습니다.';
      $('reset-submit').disabled = false;
    }
  });

  init();
})();
