// All remote calls use the authenticated admin transport.
window.createOperations = function (api) {
  const $ = id => document.getElementById(id), root = $('ops-content');
  const el = (tag, text) => { const n = document.createElement(tag); if (text != null) n.textContent = text; return n; };
  const button = (label, fn) => { const b = el('button',label); b.type='button'; b.onclick=fn; return b; };
  let seq=0, active=false, page='dashboard', days=7;
  const titles={dashboard:'대시보드', accounts:'회원 목록', support:'1:1 문의', settings:'정책·설정', traffic:'유입·전환', revenue:'매출 현황'};
  const add=(...nodes)=>root.append(...nodes);
  const number=n=>Number.isSafeInteger(n)&&n>=0?n.toLocaleString('ko-KR'):'—';
  function cards(rows){
    const box=el('div');box.className='metrics';
    for(const [label,value] of rows){const item=el('div');item.append(el('small',label),el('strong',value));box.append(item);}
    return box;
  }
  const channelNames={google:'Google',naver:'네이버',daum:'다음',bing:'Bing',instagram:'인스타그램',facebook:'페이스북',youtube:'유튜브',kakao:'카카오',
    newsletter:'뉴스레터',email:'이메일',paid_campaign:'유료 캠페인',other_campaign:'기타 캠페인',other_referral:'기타 외부 사이트',direct_or_unknown:'직접 방문·출처 미확인'};
  const pageNames={home:'홈',editor:'문서 편집실',result:'편집 결과',about:'서비스 소개',help:'이용 안내',models:'신경망 정보',error:'페이지 안내',privacy:'개인정보 및 동의',
    support:'고객 문의',settings:'문체 설정',login:'로그인',signup:'회원가입',account:'내 계정',usage:'사용량',pricing:'요금제',billing:'요금제 관리',history:'문서 이력'};
  const actionNames={review:'문서 분석',accept:'선택한 수정 적용',clear:'원문 지우기',example:'예문으로 시작',pick:'파일 열기',copy:'결과 복사',
    all:'전체 선택',none:'전체 해제','share-stats':'선택 통계 보내기','save-history':'문서 이력에 보관','auth-submit':'인증 양식 제출',
    'generation-example':'신경망 예문','jump-suggestions':'제안으로 이동','restore-original':'원문 복원',locate_term:'원문 표현 위치',locate_edit:'수정 위치',
    'change-password-submit':'비밀번호 변경','confirm-save':'문서 저장 확인','confirm-rename':'제목 저장','confirm-delete':'문서 삭제 확인',
    'confirm-real-logout':'로그아웃 확인','confirm-real-logout-all':'전체 기기 로그아웃 확인','rename-document':'제목 수정','reopen-document':'편집기에서 다시 열기',
    'download-document':'편집문 내려받기',rename_document:'제목 수정',rename_account:'이름 변경',delete:'삭제',view:'보기',close_account:'회원 탈퇴',
    download_text:'편집문 내려받기',reopen_editor:'편집기에서 다시 열기',clear_search:'검색 조건 초기화',cancel:'취소',refresh:'새로고침',reconnect:'재연결',retry:'다시 시도',
    sign_out_all:'모든 기기 로그아웃',more_documents:'문서 더 보기',save_settings:'설정 저장',submit_deletion:'삭제 요청 접수',close_dialog:'대화상자 닫기',
    save_name:'이름 저장',confirm_close_account:'회원 탈퇴 확인',send_feedback:'통계 전송',revoke_consent:'동의 철회 확인',give_consent:'동의하기',manage_consent:'동의 관리',
    open_source:'원문 입력으로 이동',open_analysis:'분석으로 이동',open_guide:'도움말로 이동',other_button:'기타 버튼',other_link:'기타 링크',other_submit:'기타 양식 제출',open_document:'문서 상세 보기',sign_out:'로그아웃',submit_ticket:'문의 접수'};
  Object.assign(actionNames,{
    editor_top:'문서 편집 시작 · 상단',editor_bottom:'문서 편집 시작 · 하단',demo_resume:'자기소개서 예시',demo_blog:'네이버 블로그 예시',
    demo_slides:'PPT 예시',demo_paper:'논문 예시',demo_style:'문체 교정 예시',demo_spacing:'띄어쓰기 예시',motion:'애니메이션 재생·정지',
    find_id:'아이디 찾기',find_password:'비밀번호 찾기',login_google:'Google 로그인',login_apple:'Apple 로그인',login_naver:'네이버 로그인',login_kakao:'카카오 로그인',
    login_submit:'로그인 제출',signup_submit:'회원가입 제출',policy_terms:'이용약관',policy_privacy:'개인정보 처리방침',policy_refund:'환불 정책',
    policy_signup:'회원가입 개인정보 안내',policy_marketing:'마케팅 동의서',policy_advertising:'광고 수신 동의서',
    buy_pack:'횟수권 구매',buy_plan:'구매하기',price_details:'횟수권 상세',check_account:'계정 확인',reset_password:'비밀번호 변경',
    'desk-menu':'편집실 메뉴','sample-back':'샘플 뒤로가기','sample-cancel':'샘플 취소','sample-retry':'샘플 다시 보기',
    'sample-show-result':'샘플 결과 보기','sample-to-choices':'샘플 선택','sample-to-preview':'샘플 미리보기','login-close':'로그인 창 닫기',
    'account-tab-general':'일반','account-tab-plan':'구독','account-tab-billing':'결제','account-tab-marketing':'알림',
    'account-tab-privacy':'개인정보','account-tab-security':'계정','account-tab-support':'고객센터'
  });
  const caption=(names,key)=>Object.hasOwn(names,key)?names[key]:key;
  const actionName=key=>key.startsWith('open_')&&Object.hasOwn(pageNames,key.slice(5))?pageNames[key.slice(5)]+' 열기':caption(actionNames,key);
  const reportKinds=[
    ['sources','유입 경로별 방문 세션',r=>caption(channelNames,r.source)],
    ['pages','페이지별 조회수',r=>caption(pageNames,r.page)],
    ['clicks','화면·버튼별 클릭 수',r=>caption(pageNames,r.page)+' · '+actionName(r.action)]
  ];
  function trafficReport(data) {
    if(data?.version!==1)throw Error('통계 형식');
    const output={};
    for(const [key] of reportKinds){
      const rows=data[key], fields=key==='sources'?['source']:key==='pages'?['page']:['page','action'];
      if(!Array.isArray(rows))throw Error('통계 누락');
      const seen=new Set();let guest=0,member=0;
      for(const row of rows){
        if(!row||fields.some(k=>typeof row[k]!=='string'||!/^[a-z][a-z0-9_-]{0,63}$/.test(row[k]))||
          ![row.guest,row.member].every(n=>Number.isSafeInteger(n)&&n>=0))throw Error('통계 형식');
        const id=fields.map(k=>row[k]).join('/');
        if(seen.has(id))throw Error('중복 집계');seen.add(id);
        guest+=row.guest;member+=row.member;
      }
      if(!Number.isSafeInteger(guest+member))throw Error('통계 범위');
      output[key]={guest,member,rows:[...rows].sort((a,b)=>(b.guest+b.member)-(a.guest+a.member))};
    }
    return output;
  }
  function trafficTable(title,rows) {
    const wrap=el('div');wrap.className='table-wrap traffic-table';
    const table=el('table');table.append(el('caption',title));
    const head=table.createTHead().insertRow();
    for(const label of ['항목','비회원','회원','합계']){const th=el('th',label);th.scope='col';head.append(th);}
    const body=table.createTBody();
    for(const [label,guest,member] of rows){const row=body.insertRow();const th=el('th',label);th.scope='row';row.append(th);
      for(const n of [guest,member,guest+member])row.insertCell().textContent=number(n);}
    wrap.append(table);return wrap;
  }
  function trafficSummary(report) {
    return trafficTable('회원·비회원 이용 통계',[['방문 세션',report.sources.guest,report.sources.member],
      ['페이지 조회',report.pages.guest,report.pages.member],['버튼·링크 클릭',report.clicks.guest,report.clicks.member]]);
  }
  let customPeriod=null;
  const reportQuery=()=>customPeriod?new URLSearchParams(customPeriod).toString():'days='+days;
  function dateFilter(container,banner=false){
    const day=offset=>new Date(Date.now()+9*3600000-offset*86400000).toISOString().slice(0,10);
    const form=el('form'),hint=el('p'),today=day(0);
    form.className='report-dates';form.setAttribute('aria-label','날짜 검색');
    function field(label,value){
      const wrap=el('label',label),input=el('input');
      input.type='date';input.required=true;input.max=today;input.value=value;
      wrap.append(input);form.append(wrap);return input;
    }
    function preset(n){days=n;customPeriod=null;render();}
    if(banner){
      const toggle=el('div');toggle.className='period';toggle.setAttribute('aria-label','집계 기간');
      for(const n of [1,7,30]){
        const b=button(n===1?'오늘':'최근 '+n+'일',()=>preset(n));
        b.setAttribute('aria-pressed',String(!customPeriod&&days===n));toggle.append(b);
      }
      container.append(toggle);
    }else{
      const filter=el('select');filter.setAttribute('aria-label','조회 기간');
      for(const n of [1,7,30])filter.add(new Option(n===1?'오늘':'최근 '+n+'일',n));
      if(customPeriod)filter.add(new Option('직접 지정','custom'));
      filter.value=customPeriod?'custom':days;filter.onchange=()=>preset(Number(filter.value));form.append(filter);
    }
    const start=field('시작일',customPeriod?.start||day(days-1));
    const end=field('종료일',customPeriod?.end||today);
    const submit=el('button','조회');submit.type='submit';form.append(submit);
    hint.className='report-error';hint.setAttribute('role','alert');
    form.oninput=()=>{hint.textContent='';};
    form.onsubmit=e=>{
      e.preventDefault();
      if(start.value>end.value){hint.textContent='종료일은 시작일과 같거나 늦어야 합니다.';end.focus();return;}
      customPeriod={start:start.value,end:end.value};render();
    };
    container.append(form,hint);
    return start.value===end.value?start.value:start.value+' ~ '+end.value;
  }
  function dashboard(ticket,note){
    const banner=el('div');banner.className='dashboard-banner';
    const heading=root.querySelector('h2');
    heading.replaceChildren('운영 ',el('em','대시보드'));
    note.textContent='매출과 방문 흐름, 회원 현황을 한눈에 확인하세요.';
    root.prepend(banner);banner.append(heading,note);
    const period=dateFilter(banner,true), query=reportQuery();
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
    const sales=block('01   /   SALES','매출 현황',period+' · 원화 결제 승인 및 환불');
    load(sales,()=>api('/api/admin/revenue?'+query),d=>{
      if(d?.currency!=='KRW')throw Error();
      const total=el('strong',money(d.net));total.className='hero-number';
      sales.append(el('small','순매출'),total,cards([['승인 금액',money(d.approved)],['환불 금액',money(d.refunded)]]),button('매출 상세',()=>render('revenue')));
    });
    const traffic=block('02   /   TRAFFIC','방문과 클릭',period+' · 한국 시간 · 이용 통계 제공에 동의한 방문만 집계');
    load(traffic,()=>api('/api/admin/traffic?'+query),d=>{
      const report=trafficReport(d);traffic.append(trafficSummary(report));
      const first=report.sources.rows[0];
      traffic.append(el('p',first?'최다 유입 경로 · '+caption(channelNames,first.source)+' ('+number(first.guest+first.member)+'세션)':'기간 내 집계된 방문 세션이 없습니다.'),
        button('유입·조회·클릭 상세',()=>render('traffic')));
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
  const policySources=[
    ['개인정보 처리방침','privacy-policy.html'],
    ['서비스 이용약관','terms.html'],
    ['청약철회·해지·환불 정책','payment-refund.html'],
    ['회원가입 개인정보 수집·이용 안내','notices/signup.html'],
    ['마케팅 목적 개인정보 이용 동의서','notices/marketing.html'],
    ['광고성 정보 수신 동의서','notices/advertising.html'],
    ['이용 통계 제공 안내 (선택)','portal.js']
  ];
  // Render only document text and structural elements. Never execute fetched markup.
  const policyTags=new Set('article aside div h1 h2 h3 h4 p em strong b span time ol ul li table caption thead tbody tr td th br dl dt dd'.split(' '));
  const policyFields=new WeakMap();
  function policyNode(source,info) {
    if(source.nodeType===3)return policyFields.get(source)||document.createTextNode(source.textContent);
    if(source.nodeType!==1 || ['script','style','iframe','object','template','nav'].includes(source.localName))return '';
    const when=source.dataset.whenOperator;
    if(when?!info?.[when]:source.hidden)return '';
    const tag=source.localName;
    const item=el(policyTags.has(tag)?tag:'span');
    if(tag==='td'||tag==='th'){item.colSpan=source.colSpan;item.rowSpan=source.rowSpan;}
    const field=source.dataset.operator;
    if(field && info){
      const value=field==='contact'?[info.department,info.email,info.phone].filter(Boolean).join(' · '):info[field];
      item.textContent=value || source.dataset.empty || '';
    }else for(const child of source.childNodes)item.append(policyNode(child,info));
    return item;
  }
  function trafficPolicy(text,info){
    // Read the public notice's literal strings as data only.
    const raw=text.match(/const TRAFFIC_NOTICE = (\[[\s\S]*?\n\s*\]);/)?.[1];
    const fields=text.match(/const TRAFFIC_OPERATOR = \{name: '([^']+)', contact: '([^']+)', effectiveDate: '([^']+)'/) ;
    const intro=text.match(/card\('이용 통계 \(선택\)', '([^']+)'\)/);
    if(!raw || !fields || !intro)throw Error();
    const groups=JSON.parse(raw.replace(/'([^']*)'/g,(_,v)=>JSON.stringify(v)));
    const body=el('article');body.append(el('p',intro[1]));
    for(const [title,items] of groups){
      const ul=el('ul');for(const line of items)ul.append(el('li',line));
      body.append(el('h2',title),ul);
    }
    const name=el('p','운영 주체 · '+(info?.operator||fields[1]));
    const contact=el('p','문의처 · '+(info?[info.department,info.email,info.phone].filter(Boolean).join(' · '):fields[2]));
    name.dataset.operator=contact.dataset.operator='fixed';
    body.append(el('h2','운영 정보'),name,contact,el('dt','시행일'),el('dd',fields[3]));
    return body;
  }
  function policyEditor(source,info,key,data,detail,copy,state){
    const fields=[], walker=document.createTreeWalker(source,NodeFilter.SHOW_TEXT);
    const saved=new Map(data.changes.map(c=>[c.index,c]));
    while(walker.nextNode()){
      const n=walker.currentNode,p=n.parentElement;
      if(!n.data.trim()||p.closest('script,style,nav,template,[data-operator],[hidden]'))continue;
      if(key==='traffic'?p.closest('dt'):!p.closest('.legal-heading,.legal-copy'))continue;
      const index=fields.length, prior=saved.get(index), span=el('span',prior?.text??n.data);
      if(prior&&prior.source!==n.data)throw Error();
      const field={index,span,source:n.data,value:span.textContent,node:n};
      fields.push(field);
      span.oninput=()=>{field.dirty=true;};
      span.className='editable-copy';
      policyFields.set(n,span);
    }
    if(!fields.length||data.changes.some(c=>!fields[c.index]))throw Error();
    if(key==='traffic')for(const f of fields)f.node.replaceWith(f.span);
    copy.append(key==='traffic'?source:policyNode(source,info));
    const toolbar=el('div'), message=el('p');
    toolbar.className='policy-tools';message.setAttribute('role','status');
    const edit=button('내용 수정',()=>mode(true));
    const cancel=button('취소',()=>mode(false));
    let version=data.version;
    const save=button('저장 및 게시',async()=>{
      const changes=[];
      const values=fields.map(f=>f.dirty?f.span.innerText:f.value);
      for(const {index,source,span} of fields){
        const text=values[index];
        if(!text.trim()||text.length>12000){message.textContent='각 문구는 1~12,000자로 입력해 주세요.';span.focus();return;}
        if(text!==source)changes.push({index,source,text});
      }
      if(fields.every(f=>values[f.index]===f.value)){message.textContent='변경한 문구가 없습니다.';return;}
      if(!confirm(detail.querySelector('summary').firstChild.textContent+' 변경 내용을 factai.co.kr에 바로 게시할까요?'))return;
      save.disabled=cancel.disabled=true;message.textContent='저장 중…';
      for(const f of fields)f.span.contentEditable='false';
      try{
        const result=await api('/api/admin/published-policies/'+key,{method:'PUT',body:JSON.stringify({version,changes})});
        version=result.version;
        for(const f of fields)f.value=values[f.index];
        mode(false);message.textContent='게시 완료 · 사용자 사이트에서 다시 열면 반영됩니다.';
      }catch(e){
        message.textContent=typeof e.detail==='string'?e.detail:'게시하지 못했습니다. 문구와 길이를 확인해 주세요.';
        for(const f of fields)f.span.contentEditable='plaintext-only';
      }finally{save.disabled=cancel.disabled=false;}
    });
    function mode(active){
      edit.hidden=active;save.hidden=cancel.hidden=!active;
      state.textContent=active?'수정 중':version?'게시 버전 '+version:'원문 보기';
      message.textContent=active?'본문을 눌러 문구를 수정하세요. 운영자 정보는 아래에서 별도로 관리합니다.':'';
      for(const f of fields){f.dirty=false;f.span.textContent=f.value;f.span.contentEditable=active?'plaintext-only':'false';}
    }
    toolbar.append(edit,cancel,save,message);detail.insertBefore(toolbar,copy);mode(false);
  }
  function publishedPolicies(ticket,operator) {
    const panel=el('section'), heading=el('h3','공개 중인 정책·동의 안내'), status=el('p','원문을 불러오는 중입니다.');
    panel.className='published';status.className='hint';status.setAttribute('role','status');
    panel.append(heading,status);add(panel);
    let loaded=0,failed=0;
    for(const [title,path] of policySources){
      const detail=el('details'),summary=el('summary',title),state=el('small','조회 중'),copy=el('div');
      const link=el('a','사용자 사이트에서 원문 보기 ↗');
      link.href='https://factai.co.kr/'+(path==='portal.js'?'#privacy':path);
      link.target='_blank';link.rel='noopener noreferrer';copy.className='policy-body';
      summary.append(state);detail.append(summary,link,copy);panel.append(detail);
      (async()=>{
        try{
          const response=await fetch('https://factaiwrite.web.app/'+path,{credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000)});
          if(!response.ok)throw Error();
          const text=await response.text(),info=await operator;
          if(ticket!==seq)return;
          const key=path==='portal.js'?'traffic':path.split('/').pop().replace('.html','');
          const source=key==='traffic'?trafficPolicy(text,info):new DOMParser().parseFromString(text,'text/html').querySelector('main');
          if(key!=='traffic'&&!source?.querySelector('article.legal-copy'))throw Error();
          const data=await api('/api/published-policies/'+key);
          if(ticket!==seq)return;
          policyEditor(source,info,key,data,detail,copy,state);loaded++;
        }catch{
          failed++;state.textContent='원문 연결 확인 필요';
          copy.textContent='문서를 불러오지 못했습니다. 위 링크에서 원문을 확인해 주세요.';
        }
        if(ticket===seq)status.textContent='전체 '+policySources.length+'건 · 불러온 문서 '+loaded+'건'+(failed?' · 조회 실패 '+failed+'건':'')+' · 제목을 눌러 전문을 확인하세요.';
      })();
    }
  }
  async function operatorSettings(ticket, container, operator) {
    const status = el('p','운영 정보를 불러오는 중입니다.'); status.setAttribute('role','status');
    container.append(el('h3','운영자 및 공개 문의 정보'),status);
    try {
      const current = await operator; if(!current)throw Error();
      if(ticket!==seq)return;
      const form=el('form'); form.className='form';
      const fields=[['operator','운영 주체',120],['department','개인정보 담당 부서',120],['email','개인정보 문의 이메일',254],
        ['phone','개인정보 문의 전화번호',40],['representative','대표자',100],['address','사업장 소재지',240],
        ['business_number','사업자등록번호',80],['sales_number','통신판매업 신고번호',80],['support','서비스·결제 문의처',200]];
      for(const [name,label,limit] of fields){
        const wrap=el('label',label), input=el('input');input.name=name;input.maxLength=limit;
        input.type=name==='email'?'email':name==='phone'?'tel':'text';
        input.required=['operator','department','email'].includes(name);
        input.value=current[name] || '';wrap.append(input);form.append(wrap);
      }
      const save=el('button','공개 정보 저장');form.append(save);container.append(form);
      status.textContent='저장하면 사용자 사이트의 정책과 가입 안내에 공개됩니다.';
      form.onsubmit=async event=>{
        event.preventDefault();if(save.disabled || ticket!==seq)return;
        const values=Object.fromEntries(new FormData(form));save.disabled=true;
        try{
          const result=await api('/api/admin/operator-info',{method:'PUT',body:JSON.stringify({...values,version:current.version})});
          current.version=result.version;status.textContent='공개 정보를 저장했습니다. 정책·설정을 다시 열면 원문에 반영됩니다.';
        }catch(error){status.textContent=error.status===409?'다른 관리자가 수정했습니다. 설정을 다시 열어 확인해 주세요.':String(error.detail || error.message || '저장하지 못했습니다.');}
        finally{save.disabled=false;}
      };
    }catch(error){status.textContent='운영 정보를 불러오지 못했습니다.';}
  }

  function supportInbox(epoch,note) {
    const statuses = {open:'미처리',closed:'처리완료'};
    const date = new Intl.DateTimeFormat('ko-KR',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Seoul'});
    const controls = el('div'), filter = el('select'), list = el('div');
    controls.className='ticket-controls';
    filter.setAttribute('aria-label','문의 상태');
    for (const [key,label] of Object.entries({all:'전체 상태',...statuses})) {
      const option=el('option',label); option.value=key; filter.append(option);
    }
    const more=button('더 보기',()=>load(cursor));
    const refresh=button('새로고침',()=>load());
    filter.onchange=()=>load();
    const categories={account:'계정',billing:'결제',bug:'오류',quality:'교정 품질',other:'기타'};
    const box=el('section'), header=el('div'), empty=el('div'), count=el('strong','문의 목록');
    box.className='ticket-list';box.setAttribute('aria-label','문의 목록');
    header.className='ticket-head';header.setAttribute('aria-hidden','true');
    for (const label of ['상태','유형','제목 · 문의 내용','작성자 · 회신 이메일','접수일시']) header.append(el('span',label));
    empty.className='ticket-empty';empty.hidden=true;
    box.append(header,list,empty);
    controls.append(count,filter,refresh);
    more.hidden=true;
    add(controls,box,more);
    note.setAttribute('role','status');
    let cursor=null, generation=0;
    function entry(row,current) {
      const detail=el('details'), summary=el('summary'), body=el('div');
      detail.className='ticket';
      const stamp=new Date(row.created_at);
      const badge=el('span',statuses[row.status==='answered'?'closed':row.status] || '확인 필요');
      badge.className='ticket-state';badge.dataset.status=row.status;
      const detached=row.guest || row.withdrawn;
      const cleared=detached && (row.status==='closed' || row.status==='answered');
      const content=el('span'), sender=el('span');
      content.className='ticket-content';
      sender.className='ticket-sender';
      const kind=row.withdrawn?'탈퇴 회원':row.guest?'비회원':'회원';
      sender.append(el('strong',kind));
      if (!cleared && !row.withdrawn && row.username) {
        sender.append(el('bdi',(row.guest?'입력한 아이디(미확인) · ':'')+row.username));
      }
      if (cleared) {
        content.append(el('strong',row.guest?row.subject:'탈퇴 회원 문의'),el('small','처리 완료 후 내용과 연락처 삭제됨'));
      } else {
        content.append(el('strong',row.subject || '제목 없음'),el('bdi',row.message || '문의 내용 없음'));
        sender.append(el('bdi',row.contact_email || '회신 이메일 없음'));
      }
      summary.append(badge,el('small',categories[row.category] || '기타'),
        content,sender,
        el('time',row.created_at && Number.isFinite(+stamp)?date.format(stamp):'일시 미확인'));
      detail.append(summary,body);
      const field=(key,value)=>{
        const text=el('p');
        text.append(el('strong',key),el('bdi',value || '—'));
        body.append(text);
      };
      field('접수 번호',row.id);
      if (cleared) return detail;
      if (row.guest) {
        const warning=el('p','본인 확인 전입니다. 입력된 정보만으로 비밀번호를 변경하거나 임시 비밀번호를 보내지 마세요. 본인 확인 안내는 별도로 회신해 주세요.');
        warning.className='ticket-warning';
        body.append(warning);
      }
      if (row.withdrawn) {
        body.append(el('p','탈퇴한 회원입니다. 이메일로 회신한 후 처리완료로 변경하면 제목, 내용, 회신 이메일이 삭제됩니다.'));
      }
      for (const reply of row.replies || []) field('답변',reply.message);
      const tools=el('div'), error=el('p');
      tools.className='ticket-controls';
      error.setAttribute('role','alert');
      if (row.contact_email && /^[^@\s]+@[^@\s]+$/.test(row.contact_email)) {
        const mail=el('a','이메일로 회신');
        mail.href='mailto:'+row.contact_email.split('@').map(encodeURIComponent).join('@');
        tools.append(mail);
      }
      const pending=row.status==='open';
      const finish=button(pending?'처리완료로 변경':'미처리로 변경',async()=>{
        if(epoch!==seq || current!==generation || finish.disabled) return;
        if(detached && !confirm('회신을 마쳤나요? 완료하면 문의 내용과 연락 정보가 삭제되며 복구할 수 없습니다.')) return;
        finish.disabled=true;
        try {
          const updated=await api('/api/admin/support/tickets/'+encodeURIComponent(row.id),
            {method:'POST',body:JSON.stringify({status:pending?'closed':'open'})});
          if(epoch!==seq || current!==generation) return;
          if(filter.value!=='all') await load();
          else {
            const replacement=entry(updated,current);
            replacement.open=true;
            detail.replaceWith(replacement);
            replacement.querySelector('summary').focus();
          }
          note.textContent='문의 상태를 '+statuses[updated.status]+'로 변경했습니다.';
        } catch {
          error.textContent='상태를 변경하지 못했습니다. 새로고침 후 다시 확인해 주세요.';
          finish.disabled=false;
        }
      });
      tools.append(finish);
      body.append(el('p','회신은 이메일로 직접 보내 주세요. 상태를 변경해도 이메일은 발송되지 않습니다.'),tools,error);
      return detail;
    }
    async function load(after) {
      const current=after?generation:++generation;
      if (!after) { list.replaceChildren(); cursor=null; count.textContent='문의 목록'; empty.hidden=true; }
      more.hidden=true;
      note.textContent='문의를 불러오고 있습니다.';
      const params=new URLSearchParams();
      if(filter.value!=='all') params.set('status',filter.value);
      if(after) params.set('after',after);
      try {
        const data=await api('/api/admin/support/tickets'+(params.size?'?'+params:''));
        if(epoch!==seq || current!==generation) return;
        list.append(...data.tickets.map(row=>entry(row,current)));
        cursor=data.next_cursor;
        more.hidden=!cursor;
        const n=list.childElementCount;
        count.textContent='문의 목록 '+number(n)+'건'+(cursor?' 이상':'');
        note.textContent='최근 접수 순 · 한국 시간 기준입니다. 문의를 선택하면 회신과 상태 변경 메뉴가 열립니다.';
        empty.hidden=n>0;
        if (!n) {
          const all=filter.value==='all';
          empty.replaceChildren(el('strong',all?'아직 접수된 문의가 없습니다.':'해당하는 문의가 없습니다.'),
            el('p',all?'회원, 비회원, 탈퇴 회원의 문의가 여기에 표시됩니다.':'다른 상태를 선택해 주세요.'));
        }
      } catch (err) {
        if(epoch!==seq || current!==generation) return;
        if (after) more.hidden=false;
        note.textContent=err.status===403?'관리자 권한이 필요합니다.':'문의를 불러오지 못했습니다. 새로고침해 주세요.';
      }
    }
    return load();
  }

  let directory;
  function setMemberDialogs(dialogs){
    if(!window.createMemberDirectory || window.readOnlySource)return;
    const showLegacy=()=>{
      root.replaceChildren();root.hidden=true;$('console-view').hidden=false;
      $('search-id').focus();
    };
    directory=window.createMemberDirectory({api,root,el,button,render,dialogs,showLegacy});
  }
  async function render(next=page){
    if(!active || !Object.hasOwn(titles,next))return;
    page=next;const ticket=++seq;
    for(const b of $('ops-nav').querySelectorAll('button'))b.setAttribute('aria-current',b.dataset.page===page?'page':'false');
    $('console-view').hidden=page!=='accounts';root.hidden=page==='accounts';
    root.replaceChildren(el('h2',titles[page]));
    if(page==='accounts' && directory){
      $('console-view').hidden=true;root.hidden=false;
      return directory.open();
    }
    if(root.hidden)return;
    const note=el('p','데이터를 확인하고 있습니다.'); note.className='hint';add(note);
    try{
      if(page==='dashboard'){
        dashboard(ticket,note);
      }else if(page==='support'){
        await supportInbox(ticket,note);
      }else if(page==='settings'){
        const operator=api('/api/operator-info').catch(()=>null);
        publishedPolicies(ticket,operator);
        const operatorPanel=el('section');add(operatorPanel);operatorSettings(ticket,operatorPanel,operator);
        note.textContent='공개 문서를 펼쳐 내용을 수정한 뒤 저장 및 게시하면 factai.co.kr에 반영됩니다.';
      }else{
        const traffic=page==='traffic';
        const period=dateFilter(root);
        note.textContent=traffic?'한국 시간 기준 · 통계에 동의한 이용만 표시합니다. 유입은 세션 시작 시 로그인 여부, 조회와 클릭은 이벤트 당시 로그인 여부로 구분합니다. 클릭에는 링크가 포함됩니다.':'PG 승인·환불 기준 집계입니다. 결제 수단과 PG 비밀키는 표시하지 않습니다.';
        add(el('h3',period+' · 한국 시간'));
        const data=await api('/api/admin/'+(traffic?'traffic':'revenue')+'?'+reportQuery());if(ticket!==seq)return;
        if(traffic){const report=trafficReport(data);add(trafficSummary(report));
          const ranking=el('div');ranking.className='guest-ranking';add(ranking);
          for(const [key,,label] of reportKinds.slice(1)){
            const group=el('section'), list=el('ol');
            const rows=report[key].rows.filter(r=>r.guest).sort((a,b)=>b.guest-a.guest).slice(0,5);
            group.append(el('h3',key==='pages'?'비회원이 많이 본 화면':'비회원이 많이 클릭한 항목'));
            for(const [i,row] of rows.entries()){
              const li=el('li');li.append(el('span',(i+1)+'. '+label(row)),el('strong',number(row.guest)+'회'));list.append(li);
            }
            group.append(rows.length?list:el('p','이 기간에 동의한 비회원 기록이 없습니다.'));ranking.append(group);
          }
          for(const [key,title,label] of reportKinds){
            const rows=report[key].rows;
            if(rows.length)add(trafficTable(title,rows.map(r=>[key==='clicks'&&r.page==='home'&&r.action==='open_editor'?'홈 · 문서 편집 시작 (메인)':label(r),r.guest,r.member])));
            else add(el('h3',title),el('p','이 기간에 기록이 없습니다.'));
          }
        }else{if(data.currency!=='KRW')throw Error();add(cards([['승인 금액',number(data.approved)+'원'],['환불 금액',number(data.refunded)+'원'],['순매출',Number.isSafeInteger(data.net)?data.net.toLocaleString('ko-KR')+'원':'—']]));}
      }
    }catch(e){if(ticket!==seq)return;note.textContent=[404,405].includes(e.status)?'집계 API 연결 전입니다. 아직 조회할 수 있는 데이터가 없습니다.':e.status===403?'관리자 권한이 필요합니다.':'데이터를 불러오지 못했습니다.';add(button('다시 조회',()=>render()));}
  }
  $('ops-nav').onclick=e=>{const b=e.target.closest('button[data-page]');if(b)render(b.dataset.page);};
  return {setMemberDialogs,start(){active=true;render('dashboard');},clear(){active=false;seq++;days=7;customPeriod=null;root.replaceChildren();$('console-view').hidden=true;}};
};
