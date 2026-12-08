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
  function dashboard(ticket,note){
    note.textContent='매출과 방문 흐름을 확인하고, 사용자 홈페이지가 어떻게 소개되는지 살펴보세요.';
    const toggle=el('div');toggle.className='period';toggle.setAttribute('aria-label','집계 기간');
    for(const n of [7,30]){const b=button('최근 '+n+'일',()=>{days=n;render();});b.setAttribute('aria-pressed',String(days===n));toggle.append(b);}add(toggle);
    const grid=el('div');grid.className='overview-grid';add(grid);
    function block(code,title,scope){
      const box=el('article');box.className='overview-card';const label=el('small',code);label.className='overline';
      box.append(label,el('h3',title),el('p',scope));const content=el('div','조회 중…');box.append(content);grid.append(box);return content;
    }
    async function load(target,read,draw){
      try{const data=await read();if(seq!==ticket)return;target.replaceChildren();draw(data);}
      catch(e){if(seq!==ticket)return;target.replaceChildren(el('strong',[404,405].includes(e.status)?'연동 대기':e.status===403?'조회 권한 없음':'조회할 수 없음'),el('p','현재 값을 확인할 수 없습니다.'),button('다시 확인',()=>load(target,read,draw)));}
    }
    const money=v=>Number.isSafeInteger(v)?v.toLocaleString('ko-KR')+'원':'—';
    const sales=block('01   /   SALES','매출 현황','최근 '+days+'일 · 원화 결제 승인 및 환불');
    load(sales,()=>api('/api/admin/revenue?days='+days),d=>{
      if(d?.currency!=='KRW')throw Error();
      const total=el('strong',money(d.net));total.className='hero-number';
      sales.append(el('small','순매출'),total,cards([['승인 금액',money(d.approved)],['환불 금액',money(d.refunded)]]),button('매출 상세',()=>render('revenue')));
    });
    const traffic=block('02   /   TRAFFIC','방문과 클릭','최근 '+days+'일 · 통계 제공에 동의한 방문만 집계');
    load(traffic,()=>api('/api/admin/traffic?days='+days),d=>{
      if(!Array.isArray(d?.events))throw Error();
      traffic.append(cards([['방문 세션',number(d.sessions)],['로그인 전 클릭',number(d.guest_clicks)],['로그인 후 클릭',number(d.member_clicks)]]),button('유입·전환 상세',()=>render('traffic')));
    });
    const members=block('03   /   MEMBERS','회원 현황','최근 가입 회원 최대 20명 · 기간 필터 제외');
    load(members,()=>api('/api/admin/accounts?q='),d=>{members.append(cards([['조회된 회원',number(d.accounts.length)],['이용 중',number(d.accounts.filter(a=>a.status==='active').length)],['변경 대기',number(d.accounts.filter(a=>a.must_change_password).length)]]),button('회원 목록 열기',()=>render('accounts')));});
    const meta=block('04   /   METADATA','사용자 홈페이지 메타태그','공개 홈페이지 HTML에서 읽은 검색·공유 설정');
    load(meta,async()=>{
      const r=await fetch('https://factaiwrite.web.app/',{credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer'});
      if(!r.ok)throw Error();
      const html=await r.text();return new DOMParser().parseFromString(html.split(/<\/head\s*>/i)[0]+'</head>','text/html');
    },doc=>{
      const tags=[['페이지 제목',doc.title],['description',doc.querySelector('meta[name=description]')?.content],['canonical',doc.querySelector('link[rel=canonical]')?.getAttribute('href')]];
      for(const key of ['og:title','og:description','og:url','og:type','og:locale','og:site_name','twitter:card'])tags.push([key,doc.querySelector('meta[property="'+key+'"],meta[name="'+key+'"]')?.content]);
      const preview=el('div');preview.className='share-preview';preview.append(el('small','공유 문구 미리보기'),el('strong',tags.find(r=>r[0]==='og:title')[1]||'공유 제목 미설정'),el('p',tags.find(r=>r[0]==='og:description')[1]||'공유 설명 미설정'));
      const detail=el('details');detail.append(el('summary','태그별 실제 값 보기'));const dl=el('dl');for(const [k,v] of tags)dl.append(el('dt',k),el('dd',v||'미설정'));detail.append(dl);meta.append(preview,detail);
    });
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
        dashboard(ticket,note);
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
