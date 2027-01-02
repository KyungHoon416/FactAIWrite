(() => {
'use strict';
function memberView(a){
  const timestamp=value=>value&&Number.isFinite(Date.parse(value))?
    new Date(Date.parse(value)+32400000).toISOString().slice(0,16).replace('T',' '):'—';
  const paid=a.subscription_state==='active';
  const granted=a.plan_code&&a.plan_code!=='free';
  const code=paid?a.subscription_plan:granted?a.plan_code:a.payment_status?'free':null;
  const plan=({free:'Free',plus:'Plus',team:'Team'})[code]||'확인 불가';
  const kind=!code?'확인 불가':paid?'유료':granted?'관리자 무상':'무료';
  const end=paid?a.subscription_end:granted?a.grant_expires_at:null;
  const status=a.status==='active'?(a.must_change_password?'변경 대기':'정상'):'이용 제한';
  const profile=a.member_profile;
  const provider=({'google.com':'구글','apple.com':'애플',naver:'네이버',kakao:'카카오'})[profile?.login_provider];
  const method=a.username?'아이디':provider||(!profile&&a.email?'SNS':'확인 불가');
  const email=(profile?profile.registered_email:a.email)||'—';
  const choices=profile?.preferences||{};
  const agreement=key=>choices[key]===true?'동의':choices[key]===false?'미동의':'—';
  const reviews=Number.isSafeInteger(a.total_review_count)?a.total_review_count.toLocaleString('ko-KR')+'회':'미집계';
  const payment=({paid:'결제 완료',unpaid:'미결제',refunded:'환불 완료',partial_refund:'부분 환불'})[a.payment_status]||'미확인';
  return {account:a,id:a.username||a.uid,name:a.display_name||'—',email,method,status,agreement,
    social:!!provider||method==='SNS',
    code,plan,kind,payment,reviews,joined:timestamp(a.created_at),last:timestamp(a.last_login_at),
    end:end&&Number.isFinite(Date.parse(end))?timestamp(new Date(Date.parse(end)-1)).slice(0,10):'—'};
}
window.createMemberDirectory=function({api,root,el,button,render,dialogs,showLegacy}){
  function box(name,...children){
    const node=el('div');node.className=name;node.append(...children);return node;
  }
  function action(label,fn,primary=false){
    const b=button(label,fn);if(!primary)b.className='quiet';return b;
  }
  async function members(loading,profiles=true){
    const people=new Map();
    let cursor='';
    do {
      if(!loading.isConnected)return [];
      const path='/api/admin/accounts?'+(profiles?'include_profile=true':'q=')+(cursor?'&after='+encodeURIComponent(cursor):'');
      const page=await api(path,{cache:'no-store'});
      for(const row of page.accounts){
        if(!row.uid || (profiles&&!row.member_profile) || people.has(row.uid))throw Error('Invalid account page');
        people.set(row.uid,row);
      }
      cursor=page.next_cursor;
      if(cursor && cursor!==page.accounts.at(-1)?.uid)throw Error('Invalid account cursor');
    }while(cursor);
    return [...people.values()];
  }
  const day=(n=0)=>new Date(Date.now()+32400000-n*86400000).toISOString().slice(0,10);
  const field=(label,control)=>{const wrap=el('label',label);wrap.append(control);return wrap;};
  function selectField(label,options){
    const s=el('select');s.setAttribute('aria-label',label);
    for(const value of options)s.add(new Option(value,value));
    return s;
  }
  const columns=['아이디 / UID','닉네임','회원 상태','가입 경로','가입 방식','현재 요금제','잔여 횟수','이용 종료일','이메일','가입일시','탈퇴일시','누적 분석'];
  const values=m=>[m.id,m.name,m.status,'—',m.method,m.kind+' · '+m.plan,'—',m.end,m.email,m.joined,'—',m.reviews];
  function badge(value){
    const tag=el('span',value);
    tag.className='directory-tag'+(['이용 제한','변경 대기'].includes(value)?' pending':value==='확인 불가'?' inactive':'');
    return tag;
  }
  function detail(m){
    const d=el('dialog');d.className='directory-dialog member-detail';
    const close=action('×',()=>d.close());close.setAttribute('aria-label','닫기');
    const title=el('h2','회원 상세 · #'+m.id+' · '+m.name);title.id='member-heading';d.setAttribute('aria-labelledby',title.id);
    const line=(label,text)=>box('directory-line',el('small',label),el('b',text));
    const blocked=(text,primary=false)=>{
      const b=el('button',text);b.type='button';b.disabled=true;
      if(!primary)b.className='quiet';
      b.title='조회 전용 화면에서는 변경할 수 없습니다.';return b;
    };
    const memo=el('textarea');memo.readOnly=true;memo.placeholder='조회 전용 · 메모 미제공';
    const avatar=box('member-avatar',Array.from(m.name==='—'?m.id:m.name)[0]);
    avatar.setAttribute('aria-hidden','true');
    const left=box('member-profile',box('directory-line',avatar,badge(m.status)),el('h3',m.name),el('p',m.email),
      line('가입 경로','—'),line('가입 방식',m.method),line('가입일시',m.joined),line('탈퇴일시','—'),
      line('이메일 수신 동의',m.agreement('email')),line('교정 완료',m.reviews),line('초대 성공','—'),
      line('사용 가능 쿠폰','—'),line('전체 발급 쿠폰','—'),line('무료 쿠폰 종료일','—'),
      field('관리자 메모',memo),box('directory-actions',blocked('메모 저장'),
        blocked(m.status==='이용 제한'?'제한 해제':'이용 제한'),blocked('초대 테스트')));
    const head=box('directory-line',el('h3','현재 요금제'),box('directory-actions',blocked('쿠폰 지급'),blocked('+ 이용권 지급',true)));
    const state=m.status!=='정상'?m.status:m.plan==='확인 불가'?m.plan:'이용 중';
    const remaining=m.end==='—'?null:Math.round((Date.parse(m.end)-Date.parse(day()))/86400000)+1;
    const duration=remaining===null?'종료일 미제공':remaining>0?'오늘 포함 '+remaining+'일 남음':'기간 만료';
    const quota=box('pass-left',el('small','요금제 기준 조회 중…'));
    const planCard=box('pass-preview',box('directory-line',el('b',m.plan),badge(state)),
      el('small',m.kind+' · R56 기본 교정 1회 최대 1,000자'),quota,
      line('이용 기간',m.end==='—'?'—':m.end+'까지'),
      box('directory-line',el('small',duration),blocked('기간 연장')));
    const history=el('details');
    history.append(el('summary','지급·연장 이력'),el('p','현재 관리자 조회 API에서 지급·연장 이력을 제공하지 않습니다.'));
    const billing=el('details');
    billing.append(el('summary','계정·결제 정보'),line('최근 로그인',m.last),line('결제 상태',m.payment),
      line('관리자 이용권',({plus:'Plus',team:'Team',free:'없음'})[m.account.plan_code]||'미확인'),
      box('directory-actions',action('상품 금액',()=>dialogs.openPrices(m.account)),
        action('전체 결제 내역',()=>dialogs.openHistory(m.account),true)));
    const preferences=el('details');
    preferences.append(el('summary','마케팅·광고 수신 설정'));
    for(const [key,label] of [['marketing','마케팅 목적 개인정보 이용'],['advertising','광고성 정보 수신'],
      ['email','이메일'],['sms','문자(SMS)'],['kakao','카카오톡'],['app_push','앱 푸시']]){
      preferences.append(line(label,m.agreement(key)));
    }
    const right=box('member-passes',head,planCard,history,billing,preferences,
      el('small','— 표시는 조회할 수 없는 정보입니다. 이 화면에서는 회원 정보를 변경할 수 없습니다.'));
    d.append(box('directory-line',title,close),box('member-columns',left,right));
    d.onclose=()=>d.remove();document.body.append(d);d.showModal();
    // Member stats contain lifetime usage, never a monthly or remaining balance.
    api('/api/plans').then(({plans})=>{
      if(!d.open)return;
      const plan=plans.find(p=>p.code===m.code);
      const max=plan?.limits?.monthlyReviews;
      if(!Number.isSafeInteger(max)||max<0){
        quota.replaceChildren(el('small','월 한도 및 잔여 횟수 미제공'));return;
      }
      quota.replaceChildren(el('strong',max.toLocaleString('ko-KR')+'회'),
        el('small',(plan.example?'월 예시 한도':'월 상품 한도')+' · 잔여 횟수 미제공'));
    }).catch(()=>{if(d.open)quota.replaceChildren(el('small','상품 한도를 조회하지 못했습니다.'));});
  }
  function memberTable(rows){
    const t=el('table'),head=t.createTHead().insertRow(),body=t.createTBody();
    t.setAttribute('aria-label','조회한 회원');
    for(const title of [...columns,'관리'])head.append(el('th',title));
    for(const m of rows){
      const row=body.insertRow(),cells=values(m);
      cells[2]=badge(m.status);cells[5]=box('member-plan',badge(m.kind),el('b',m.plan));
      const show=action('상세',()=>detail(m));show.setAttribute('aria-haspopup','dialog');
      cells.push(show);
      for(const v of cells)row.insertCell().append(v);
      row.onclick=e=>{if(!e.target.closest('button')&&!window.getSelection()?.toString())detail(m);};
    }
    if(!rows.length){const td=body.insertRow().insertCell();td.colSpan=head.cells.length;td.textContent='조건에 맞는 회원이 없습니다.';}
    const wrap=box('table-wrap directory-table dash-members member-records',t);
    wrap.tabIndex=0;wrap.setAttribute('aria-label','회원 목록 · 좌우 스크롤');
    return wrap;
  }
  function csv(title,lines){
    const encode=v=>'"'+String(v).replace(/^\s*[=+@\-\t\r]/,"'$&").replaceAll('"','""')+'"';
    const file=new Blob(['\ufeff'+lines.map(row=>row.map(encode).join(',')).join('\r\n')],{type:'text/csv'});
    const link=el('a');link.download=title+'.csv';link.href=URL.createObjectURL(file);link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  }
  function csvButton(download){
    const b=action('CSV 다운로드',download);
    const icon=document.querySelector('#ops-nav [data-page=dashboard] svg').cloneNode(true);
    icon.querySelector('path').setAttribute('d','M12 3v12m-5-5 5 5 5-5M3 16v5h18v-5');
    b.prepend(icon);return b;
  }
  function dates(title,apply){
    const f=el('form'),preset=el('select'),start=el('input'),end=el('input');
    f.className='report-dates';preset.setAttribute('aria-label',title);
    for(const n of [0,7,14,30,90,-1])preset.add(new Option(n===0?'전체 기간':n<0?'직접 선택':'최근 '+n+'일',n));
    f.append(el('strong',title),preset);
    for(const input of [start,end]){
      input.type='date';input.max=day();const label=el('label',input===start?'시작일':'종료일');label.append(input);f.append(label);
      input.oninput=()=>{preset.value=-1;end.min=start.value;};
    }
    preset.onchange=()=>{
      const n=Number(preset.value);if(n<0)return;
      start.value=n?day(n-1):'';end.value=n?day():'';end.min=start.value;
    };
    f.onsubmit=e=>{
      e.preventDefault();
      const from=start.value,to=end.value;
      apply(date=>(!from&&!to)||(date!=='—'&&(!from||date>=from)&&(!to||date<=to)));
    };
    f.append(el('button','조회'),action('기간 초기화',()=>{preset.value=0;preset.onchange();apply(()=>true);}));
    return f;
  }
  const pct=(n,total)=>total?100*n/total:0;
  function link(label,fn){
    const b=button(label,fn);b.className='dash-link';return b;
  }
  function bar(value,color){
    const track=el('progress');track.max=100;track.value=value;
    track.style.setProperty('--fill',color);track.setAttribute('aria-hidden','true');return track;
  }
  const plans=['Free','Plus','Team'],kinds=['무료','유료','관리자 무상'];
  const category=(m,mode)=>mode?m.kind:m.plan;
  function memberPage(people,query=''){
    const title=el('h2','회원 관리'),container=box('member-page');
    const filters=box('member-filters'),states=box('member-states'),chart=box('member-chart');
    const criteria=[
      ['가입 경로',[],()=>true],
      ['가입 방식',['아이디','SNS','네이버','카카오','구글','애플','확인 불가'],(p,v)=>v==='SNS'?p.social:p.method===v],
      ['현재 요금제',[...plans,'확인 불가'],(p,v)=>p.plan===v],
      ['이용 구분',[...kinds,'확인 불가'],(p,v)=>p.kind===v]
    ];
    const selects=criteria.map(([label,options])=>{
      const select=selectField(label,['전체',...options]);filters.append(field(label,select));return select;
    });
    selects[0].disabled=true;selects[0].title='기존 회원 목록은 가입 경로를 제공하지 않습니다.';
    const basis=selectField('조회 기준',['가입일','최근 로그인']);
    const search=el('input');search.type='search';search.placeholder='아이디, 닉네임, 이메일, 요금제명';search.setAttribute('aria-label','목록 검색');
    const summary=el('h3'),searchForm=el('form'),results=box('member-results'),more=action('더 보기',()=>{limit+=15;drawRows();});
    searchForm.className='directory-actions';
    const resetSearch=action('초기화',()=>{search.value='';applySearch();});
    const submit=el('button','검색');submit.type='submit';searchForm.append(search,submit,resetSearch);
    let status='전체',limit=15,shown=[],matchesMember=()=>true,filtered=people;
    const state={mode:0,selected:new Set(),change:()=>{limit=15;drawRows();}};
    search.value=query;
    function applySearch(){query=search.value.trim();limit=15;drawRows();}
    searchForm.onsubmit=e=>{e.preventDefault();applySearch();};
    search.onsearch=applySearch;
    const form=dates('조회 기간',matches=>{
      const chosen=selects.map(s=>s.value),byLogin=basis.value==='최근 로그인';
      matchesMember=p=>matches((byLogin?p.last:p.joined).slice(0,10))
        &&criteria.every(([, ,match],i)=>chosen[i]==='전체'||match(p,chosen[i]));
      status='전체';state.selected.clear();refresh();
    });
    form.firstChild.replaceWith(basis);
    const reset=action('전체 초기화',()=>{
      form.reset();form.querySelector('select[aria-label="조회 기간"]').onchange();
      selects.forEach(s=>s.selectedIndex=0);matchesMember=()=>true;status='전체';state.selected.clear();
      state.mode=0;query=search.value='';refresh();
    });
    form.append(reset);
    const exportButton=csvButton(()=>csv('회원 관리',[columns,...shown.map(values)]));
    container.append(box('directory-line',title,box('directory-actions',action('기존 회원 관리',showLegacy),exportButton)),box('directory-card member-options',filters,form),states,chart,
      box('directory-card member-list',box('directory-line',summary,searchForm),results),more,
      el('small','현재 회원 기준 · 이메일은 등록된 가입 주소와 수집·이용에 동의한 SNS 주소를 표시합니다. 확인할 수 없는 정보는 —로 표시합니다.'));
    root.replaceChildren(container);
    function refresh(){
      filtered=people.filter(matchesMember);
      const active=filtered.filter(p=>p.status==='정상');
      states.replaceChildren();
      for(const name of ['전체','정상','이용 제한','변경 대기']){
        const count=name==='전체'?filtered.length:filtered.filter(p=>p.status===name).length;
        const b=button(name+' '+count,()=>{status=name;state.selected.clear();refresh();});
        b.setAttribute('aria-pressed',name===status);states.append(b);
      }
      chart.hidden=!['전체','정상'].includes(status);
      chart.replaceChildren();
      if(!chart.hidden)chart.append(usageCard(active,state));
      limit=15;drawRows();
    }
    function drawRows(){
      const selected=state.selected;
      shown=filtered.filter(p=>(status==='전체'||p.status===status)
        &&(!selected.size||p.status==='정상'&&selected.has(category(p,state.mode)))
        &&(!query||[p.id,p.name,p.email,p.plan,p.kind].some(value=>value.toLowerCase().includes(query.toLowerCase()))));
      summary.textContent=(selected.size?[...selected].join(', ')+' · ':'')+'총 '+shown.length+'건';
      resetSearch.hidden=!query;more.hidden=shown.length<=limit;
      exportButton.disabled=!shown.length;
      results.replaceChildren(memberTable(shown.slice(0,limit)));
    }
    refresh();
  }
  function usageCard(activeMembers,state){
    const selected=state.selected;
    const title=el('h3'),tabs=box('period'),content=box('plan-content'),footer=box('directory-line plan-foot');
    const card=box('directory-card plan-card',box('directory-line',title,tabs),
      el('p','오늘 · 정상 회원 '+activeMembers.length+'명 기준'),content,footer);
    const colors=['#4361e9','#49ae9b','#8659ec','#f39b42','#dc5785'];
    const total=activeMembers.length;

    const modes=['요금제별','이용 구분별'];
    modes.forEach((label,i)=>tabs.append(button(label,()=>{
      if(state&&state.mode!==i){state.mode=i;selected.clear();state.change();}
      draw(i);
    })));
    function draw(mode){
      [...tabs.children].forEach((b,i)=>b.setAttribute('aria-pressed',i===mode));
      title.textContent=mode?'무료·유료 이용 비중':'요금제별 이용 비중';
      const legend=box('plan-legend'),svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
      svg.setAttribute('viewBox','0 0 220 220');svg.setAttribute('aria-hidden','true');
      const center=box('donut-center',el('span','현재 이용'),box('',el('strong',total),'명'));
      content.replaceChildren(box('plan-donut',svg,center),legend);
      let offset=0;
      const labels=[...(mode?kinds:plans)];
      if(activeMembers.some(p=>category(p,mode)==='확인 불가'))labels.push('확인 불가');
      const choose=label=>{

        if(selected.has(label))selected.delete(label);else selected.add(label);
        draw(mode);state.change();
      };
      labels.forEach((label,i)=>{
        const list=activeMembers.filter(p=>category(p,mode)===label);

        const value=pct(list.length,total),text=value.toFixed(1)+'%',color=colors[i%colors.length];
        const select=()=>choose(label);
        const b=button('',select);b.disabled=!list.length;
        b.setAttribute('aria-pressed',selected.has(label));
        const dot=el('i');dot.style.backgroundColor=color;
        b.append(dot,el('span',label),bar(value,color),el('strong',list.length+'명'),el('span',text));
        legend.append(b);
        if(!list.length)return;
        const arc=document.createElementNS(svg.namespaceURI,'circle');
        const attrs={cx:110,cy:110,r:93,fill:'none',stroke:color,'stroke-width':32,pathLength:100,
          'stroke-dasharray':value===100?100:Math.max(.01,value-.45)+' 100','stroke-dashoffset':-offset,transform:'rotate(-90 110 110)'};
        for(const [key,v] of Object.entries(attrs))arc.setAttribute(key,v);
        const tip=document.createElementNS(svg.namespaceURI,'title');tip.textContent=label+' · '+list.length+'명 · '+text;
        arc.classList.toggle('dimmed',!!selected.size&&!selected.has(label));
        arc.append(tip);arc.onclick=select;svg.append(arc);offset+=value;
        const highlight=on=>{
          b.classList.toggle('highlight',on);arc.classList.toggle('highlight',on);
          center.firstChild.textContent=on?label:'현재 이용';
          center.querySelector('strong').textContent=on?list.length:total;
        };
        for(const node of [arc,b]){node.onmouseenter=()=>highlight(true);node.onmouseleave=()=>highlight(false);}
        b.onfocus=()=>highlight(true);b.onblur=()=>highlight(false);
      });
      footer.replaceChildren(el('span','활성 정기 구독, 관리자 이용권, 기본 Free 순으로 한 명당 하나의 요금제만 집계합니다.'));
      if(selected.size)footer.append(link('선택 해제',()=>{selected.clear();draw(mode);state.change();}));
      if(!total)svg.classList.add('empty-chart');
    }
    draw(state?.mode||0);return card;
  }
  async function open(query=""){

    const loading=el('p','전체 회원 목록을 조회하고 있습니다.');root.append(loading);
    try{
      const rows=await members(loading);
      if(loading.isConnected)memberPage(rows.map(memberView),query);
    }catch{
      if(loading.isConnected)loading.replaceWith(box('directory-line',el('p','회원 목록을 조회하지 못했습니다.'),action('다시 조회',()=>render('accounts')),action('기존 회원 관리',showLegacy)));
    }
  }
  function overview(rows){
    const active=rows.map(memberView).filter(p=>p.status==='정상');
    const state={selected:new Set(),mode:0,change(){
      if(state.selected.size)render('accounts',[...state.selected][0]);
    }};
    return usageCard(active,state);
  }
  return {open,overview,read:members};
};
})();
