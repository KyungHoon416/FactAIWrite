// First-party, opt-in events. Never capture text, form values, document IDs or raw URLs.
(async () => {
  const health=await window.HWTServiceHealth, label=document.getElementById('traffic-consent');
  if(!label || health?.traffic_collection!==true || navigator.globalPrivacyControl===true || navigator.doNotTrack==='1')return;
  const input=label.querySelector('input');let session=null, previous='';
  const routes=new Set('home about help editor analysis source result models login signup account pricing billing usage settings history privacy support'.split(' '));
  const actions=new Set('review accept clear example generation-example pick copy save-history share-stats all none restore-original jump-suggestions'.split(' '));
  const namedButtons=new Map(Object.entries({
    '로그아웃':'sign_out','모든 기기에서 로그아웃':'sign_out_all','제목 수정':'rename_document','이름 변경':'rename_account',
    '삭제':'delete','보기':'view','회원 탈퇴':'close_account','편집문 TXT 다운로드':'download_text','편집기에서 다시 열기':'reopen_editor',
    '검색 조건 초기화':'clear_search','취소':'cancel','새로고침':'refresh','연결 다시 확인':'reconnect','다시 시도':'retry'
  }));
  const channel=new URLSearchParams(location.search).get('utm_source')?.toLowerCase();
  const source=['google','naver','instagram','facebook','newsletter','kakao'].includes(channel)?channel:channel?'other_campaign':document.referrer?'referral':'direct';
  function send(action){
    if(!session)return;
    const raw=window.FactSEO?.entry()||location.hash.slice(1).split('?')[0]||'home';
    fetch('/api/traffic/events',{method:'POST',credentials:'omit',referrerPolicy:'no-referrer',keepalive:true,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({session,action,route:routes.has(raw)?raw:'other',source,stage:window.HWTAuth?.user?'member':'guest'})}).catch(()=>{});
  }
  input.checked=false;label.hidden=false;
  input.addEventListener('change',()=>{session=input.checked?crypto.randomUUID():null;previous='';if(session)send('visit');});
  window.addEventListener('hashchange',()=>send('page_view'));
  document.addEventListener('click',e=>{const b=e.target.closest?.('button,a,input[type=submit]');if(!b||!session||b.disabled)return;
    const hash=b.tagName==='A'?b.getAttribute('href')?.slice(1):null;
    // Distinguish unnamed controls on this screen without sending labels, IDs or link targets.
    const position=()=>Array.from(document.querySelectorAll('button,a,input[type=submit]')).filter(n=>n.getClientRects().length).indexOf(b)+1;
    send(actions.has(b.id)?b.id:routes.has(hash)?'open_'+hash:b.classList.contains('edit-location')?'locate_edit':namedButtons.get(b.textContent.trim())||((b.type==='submit'?'submit_':'control_')+position()));
  },true);
  window.addEventListener('hwt-insights',e=>{const state=e.detail?.state;if(state===previous)return;previous=state;if(state==='reviewed'||state==='confirmed')send(state);});
})();
