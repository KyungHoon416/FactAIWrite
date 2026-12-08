// All remote calls use the authenticated admin transport. Drafts expire at logout.
window.createOperations = function (api) {
  const $ = id => document.getElementById(id), root = $('ops-content');
  const el = (tag, text) => { const n = document.createElement(tag); if (text != null) n.textContent = text; return n; };
  const button = (label, fn) => { const b = el('button',label); b.type='button'; b.onclick=fn; return b; };
  let seq=0, active=false, page='dashboard', drafts=[], days=7;
  const titles={dashboard:'대시보드', accounts:'회원 목록', settings:'정책·설정', traffic:'유입·전환', revenue:'매출 현황'};
  const add=(...nodes)=>root.append(...nodes);
  const number=n=>Number.isSafeInteger(n)&&n>=0?n.toLocaleString('ko-KR'):'—';
  function cards(rows){
    const box=el('div');box.className='metrics';
    for(const [label,value] of rows){const item=el('div');item.append(el('small',label),el('strong',value));box.append(item);}
    return box;
  }
  async function render(next=page){
    if(!active || !Object.hasOwn(titles,next))return;
    page=next;const ticket=++seq;
    for(const b of $('ops-nav').querySelectorAll('button'))b.setAttribute('aria-current',b.dataset.page===page?'page':'false');
    $('console-view').hidden=page!=='accounts';root.hidden=page==='accounts';
    root.replaceChildren(el('h2',titles[page]));
    if(root.hidden)return;
    const note=el('p','데이터를 확인하고 있습니다.'); note.className='hint';add(note);
    try{
      if(page==='dashboard'){
        const data=await api('/api/admin/accounts?q=');if(ticket!==seq)return;
        note.textContent='최근 가입순으로 조회한 최대 20명의 현황입니다.';
        add(cards([['조회된 회원',number(data.accounts.length)],['이용 중',number(data.accounts.filter(a=>a.status==='active').length)],['비밀번호 변경 대기',number(data.accounts.filter(a=>a.must_change_password).length)]]),button('회원 목록 열기',()=>render('accounts')));
      }else if(page==='settings'){
        let rows,local=false;
        try{rows=(await api('/api/admin/policies')).policies;if(!Array.isArray(rows))throw Error();}
        catch(e){if(![404,405].includes(e.status))throw e;local=true;rows=drafts;}
        if(ticket!==seq)return;
        note.textContent=local?'정책 API 연결 전입니다. 이 세션에서 초안을 관리할 수 있으며 로그아웃·새로고침하면 삭제됩니다. 사용자에게 게시되지 않습니다.':'서버에 저장된 정책 문서를 관리합니다.';
        const form=el('form');form.className='form';const kind=el('select'),title=el('input'),body=el('textarea');body.rows=6;title.required=body.required=true;title.maxLength=120;body.maxLength=60000;
        for(const v of ['개인정보방침','이용약관','기타 설정'])kind.append(el('option',v));
        for(const [label,input] of [['문서 유형',kind],['제목',title],['내용',body]]){const l=el('label',label);l.append(input);form.append(l);}
        let editing=null;const save=el('button',local?'세션 초안 저장':'서버 저장');form.append(save,button('새 문서',()=>{editing=null;form.reset();title.focus();}));add(form);
        async function change(method,id,record,btn){
          if(ticket!==seq)return;btn.disabled=true;
          try{if(local){if(method==='DELETE')drafts=drafts.filter(r=>r.id!==id);else if(id)Object.assign(drafts.find(r=>r.id===id),record);else drafts.push({...record,id:crypto.randomUUID()});}
            else await api('/api/admin/policies'+(id?'/'+encodeURIComponent(id):''),{method,...(record?{body:JSON.stringify(record)}:{})});
            if(ticket===seq)render();
          }catch{if(ticket===seq)note.textContent='변경을 저장하지 못했습니다. 입력 내용을 확인하고 다시 시도하세요.';}finally{btn.disabled=false;}
        }
        form.onsubmit=e=>{e.preventDefault();if(title.value.trim()&&body.value.trim())change(editing?'PUT':'POST',editing,{kind:kind.value,title:title.value.trim(),body:body.value.trim()},save);};
        add(el('h3','문서 목록'));if(!rows.length)add(el('p','등록된 문서가 없습니다.'));
        for(const r of rows){const detail=el('details');detail.append(el('summary',r.kind+' · '+r.title),el('pre',r.body),
          button('수정',()=>{editing=r.id;kind.value=r.kind;title.value=r.title;body.value=r.body;title.focus();}),
          button('삭제',e=>{if(confirm('이 문서를 삭제할까요?'))change('DELETE',r.id,null,e.currentTarget);}));add(detail);}
      }else{
        const traffic=page==='traffic';
        const filter=el('select');filter.setAttribute('aria-label','조회 기간');for(const n of [7,30]){const o=el('option','최근 '+n+'일');o.value=n;filter.append(o);}filter.value=days;filter.onchange=()=>{days=Number(filter.value);render();};add(filter);
        note.textContent=traffic?'사용자 홈페이지의 방문 세션과 버튼 클릭을 로그인 전후로 구분합니다.':'PG 승인·환불 기준 집계입니다. 결제 수단과 PG 비밀키는 표시하지 않습니다.';
        const data=await api('/api/admin/'+(traffic?'traffic':'revenue')+'?days='+days);if(ticket!==seq)return;
        if(traffic){if(!Array.isArray(data.events))throw Error();add(cards([['방문 세션',number(data.sessions)],['로그인 전 클릭',number(data.guest_clicks)],['로그인 후 클릭',number(data.member_clicks)]]));
          add(el('h3','유입 경로별 방문 세션'));
          if(Array.isArray(data.sources)&&data.sources.length)for(const r of data.sources)add(el('p',r.source+' · '+number(r.sessions)+'세션'));
          else add(el('p','유입 경로별 집계가 없습니다.'));
          add(el('h3','버튼 및 진행 단계별 이벤트'));
          if(!data.events.length)add(el('p','이 기간에 기록된 이벤트가 없습니다.'));
          for(const r of data.events)add(el('p',r.action+' · 로그인 전 '+number(r.guest)+'회 / 로그인 후 '+number(r.member)+'회'));
        }else{if(data.currency!=='KRW')throw Error();add(cards([['승인 금액',number(data.approved)+'원'],['환불 금액',number(data.refunded)+'원'],['순매출',Number.isSafeInteger(data.net)?data.net.toLocaleString('ko-KR')+'원':'—']]));}
      }
    }catch(e){if(ticket!==seq)return;note.textContent=[404,405].includes(e.status)?'집계 API 연결 전입니다. 아직 조회할 수 있는 데이터가 없습니다.':e.status===403?'관리자 권한이 필요합니다.':'데이터를 불러오지 못했습니다.';add(button('다시 조회',()=>render()));}
  }
  $('ops-nav').onclick=e=>{const b=e.target.closest('button[data-page]');if(b)render(b.dataset.page);};
  return {start(){active=true;render('dashboard');},clear(){active=false;seq++;drafts=[];days=7;root.replaceChildren();$('console-view').hidden=true;}};
};
