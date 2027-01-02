'use strict';
// Authenticated workspace. Never read demo storage or synthesize metrics.
window.createAdminWorkspace = function ({api, el, button, render}) {
  const $ = id => document.getElementById(id);
  const trigger = $('nav-trigger'), rail = $('ops-rail'), shade = $('nav-shade');
  const search = $('quick-search'), field = search.querySelector('input');
  const box = (name, ...children) => {
    const node = el('div');
    node.className = name;
    node.append(...children);
    return node;
  };
  function menu(open) {
    trigger.setAttribute('aria-expanded', String(open));
    rail.classList.toggle('expanded', open);
    shade.hidden = !open;
    if (open) rail.querySelector('[aria-current=page]')?.focus();
  }
  trigger.onclick = () => menu(shade.hidden);
  shade.onclick = () => menu(false);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !shade.hidden) { menu(false); trigger.focus(); }
  });
  matchMedia('(max-width:1040px)').addEventListener('change', () => menu(false));
  search.onsubmit = e => {
    e.preventDefault();
    render('accounts',field.value.trim());
    field.value='';
  };
  $('notifications').onclick = () => render('support');
  if (['localhost','127.0.0.1','[::1]'].includes(location.hostname)) {
    $('server-mode').textContent = '테스트 환경';
  }

  const n = value => Number.isSafeInteger(value) ? value.toLocaleString('ko-KR') : '—';
  function kst(value) {
    const t=Date.parse(value);
    return Number.isFinite(t) ? new Date(t+32400000).toISOString().slice(0,10) : '';
  }
  function svg(tag,attrs,text) {
    const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
    for (const [k,v] of Object.entries(attrs)) node.setAttribute(k,v);
    if(text!=null) node.textContent=text;
    return node;
  }
  function lineChart(rows,start,end) {
    const chart=box('desk-plot'), switches=box('desk-switch');
    const title=box('desk-row',el('h3','회원 가입 추이'),button('회원 보기',()=>render('accounts')));
    const legend=el('span');
    const card=box('desk-card',title,box('desk-row',legend,switches),chart);
    const day=86400000, first=Date.parse(start), last=Date.parse(end);
    const dates=rows.map(row=>kst(row.created_at)).filter(d=>d>=start&&d<=end);
    legend.textContent='현재 회원 중 기간 내 가입 '+n(dates.length)+'명';
    function draw(mode) {
      [...switches.children].forEach((b,i)=>b.setAttribute('aria-pressed',String(mode===i)));
      const bins=new Map();
      function key(t) {
        const d=new Date(t);
        if(mode===1)d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);
        if(mode===2)d.setUTCDate(1);
        return new Date(Math.max(first,+d)).toISOString().slice(0,10);
      }
      for(let t=first;t<=last;t+=day)bins.set(key(t),0);
      for(const date of dates){const k=key(Date.parse(date));bins.set(k,bins.get(k)+1);}
      const width=Math.max(650,bins.size*64), max=4*Math.ceil(Math.max(1,...bins.values())/4);
      const graph=svg('svg',{viewBox:'0 0 '+width+' 232',width,role:'img','aria-label':'회원 가입 추이 · '+[...bins].map(([d,v])=>d+' '+v+'명').join(', ')});
      const y=v=>195-166*v/max, x=i=>bins.size===1?width/2:56+i*(width-88)/(bins.size-1);
      for(let i=0;i<=4;i++){
        const v=max*i/4;
        graph.append(svg('line',{x1:48,x2:width-12,y1:y(v),y2:y(v),stroke:'#dce4f6','stroke-dasharray':'5 5'}),
          svg('text',{x:40,y:y(v)+5,'text-anchor':'end'},n(v)+'명'));
      }
      graph.append(svg('polyline',{points:[...bins.values()].map((v,i)=>x(i)+','+y(v)).join(' '),fill:'none',stroke:'#3866f6','stroke-width':3}));
      [...bins].forEach(([date,v],i)=>{
        const point=svg('circle',{cx:x(i),cy:y(v),r:5,fill:'white',stroke:'#3866f6','stroke-width':2});
        point.append(svg('title',{},date+' · '+v+'명'));
        graph.append(point,svg('text',{x:x(i),y:222,'text-anchor':'middle'},date.slice(5).replace('-','/')),
          svg('text',{x:x(i),y:y(v)-12,'text-anchor':'middle'},n(v)));
      });
      chart.replaceChildren(graph);
    }
    ['일별','주별','월별'].forEach((label,i)=>switches.append(button(label,()=>draw(i))));
    draw(last-first>30*day?1:0);
    return card;
  }
  function metric(title,value,caption,page) {
    const icon=document.querySelector('#ops-nav [data-page="'+page+'"] svg').cloneNode(true);
    return box('desk-kpi',box('desk-label',icon,el('span',title)),el('strong',n(value)),el('small',caption));
  }
  function table(titles,rows) {
    const t=el('table'), head=t.createTHead().insertRow(), body=t.createTBody();
    titles.forEach(value=>head.append(el('th',value)));
    for(const cells of rows) {
      const tr=body.insertRow();
      cells.forEach(value=>tr.insertCell().append(value));
    }
    return box('table-wrap',t);
  }
  async function summary(target,directory,form) {
    target.textContent='회원 통계를 불러오고 있습니다.';
    try {
      const rows=await directory.read(target,false);
      if(!target.isConnected)return;
      const [start,end]=[...form.querySelectorAll('input')].map(input=>input.defaultValue);
      const joined=rows.filter(r=>{const d=kst(r.created_at);return d>=start&&d<=end;});
      const active=rows.filter(r=>r.status==='active'&&!r.must_change_password);
      const total=rows.every(r=>Number.isSafeInteger(r.total_review_count))?
        rows.reduce((a,r)=>a+r.total_review_count,0):null;
      const recent=[...rows].sort((a,b)=>(b.created_at||'').localeCompare(a.created_at||'')).slice(0,6);
      target.replaceChildren(box('desk-kpis',
        metric('현재 회원',rows.length,'전체 회원 기준','accounts'),
        metric('AI 교정 횟수',total,total===null?'일부 회원 미집계':'현재 회원 누적','reviews'),
        metric('기간 내 가입',joined.length,'현재 회원 기준','traffic'),
        metric('정상 회원',active.length,'변경 대기 및 이용 제한 제외','accounts')),
        lineChart(rows,start,end),directory.overview(rows),
        box('desk-card',box('desk-row',el('h3','최근 가입 회원'),button('전체 보기',()=>render('accounts'))),
          table(['아이디 / UID','닉네임','상태','가입일'],recent.map(r=>[
            button(r.username||r.uid,()=>render('accounts',r.username||r.uid)),r.display_name||'—',
            r.status!=='active'?'이용 제한':r.must_change_password?'변경 대기':'정상',kst(r.created_at)||'—'
          ]))));
    } catch {
      if(target.isConnected)target.replaceChildren(el('p','회원 통계를 불러오지 못했습니다.'),button('다시 시도',()=>summary(target,directory,form)));
    }
  }
  async function section(page,note,directory) {
    if(page==='faq'){
      const r=await fetch('https://factaiwrite.web.app/',{credentials:'omit',referrerPolicy:'no-referrer'});
      if(!r.ok)throw Error();
      const doc=new DOMParser().parseFromString(await r.text(),'text/html');
      const items=[...doc.querySelectorAll('#fa-faq details')];
      note.textContent=items.length?'사용자 홈페이지에 게시된 FAQ입니다. 수정은 홈페이지에서 반영됩니다.':'게시된 FAQ가 없습니다.';
      for(const item of items){
        const details=el('details');
        details.append(el('summary',item.querySelector('summary')?.textContent),el('p',item.querySelector('p')?.textContent));
        note.parentElement?.append(details);
      }
    }else if(page==='plans'){
      const {plans}=await api('/api/plans');
      note.textContent=plans.length?'공개 요금제입니다. 회원별 가격과 이용권은 기존 회원 관리에서 설정할 수 있습니다.':'공개된 요금제가 없습니다.';
      const grid=box('desk-kpis');
      for(const item of plans){
        const card=box('directory-card',el('h3',item.name),el('p',item.description||item.code));
        for(const [period,amount] of Object.entries(item.prices||{})){
          card.append(el('strong',({monthly:'월간',yearly:'연간',once:'일회'})[period]||period),el('span',n(amount)+'원'));
        }
        grid.append(card);
      }
      note.after(grid,button('회원 관리',()=>render('accounts')));
    }else{
      const rows=await directory.read(note,false);
      if(!note.isConnected)return;
      const list=rows.sort((a,b)=>(b.total_review_count??-1)-(a.total_review_count??-1));
      note.textContent='현재 회원의 누적 교정 횟수입니다. 원문과 개별 교정 내용은 표시하지 않습니다.';
      const search=el('input'),results=box('review-results');
      search.type='search';search.placeholder='아이디, 닉네임 검색';search.setAttribute('aria-label',search.placeholder);
      let limit=20;
      const more=button('더 보기',()=>{limit+=20;draw();});
      function draw(){
        const q=search.value.trim().toLowerCase();
        const found=list.filter(r=>[r.username,r.uid,r.display_name].some(v=>v?.toLowerCase().includes(q)));
        more.hidden=found.length<=limit;
        results.replaceChildren(found.length?table(['회원','닉네임','누적 교정 횟수'],found.slice(0,limit).map(r=>[
          button(r.username||r.uid,()=>render('accounts',r.username||r.uid)),r.display_name||'—',n(r.total_review_count)
        ])):el('p','조회된 회원이 없습니다.'));
      }
      search.oninput=()=>{limit=20;draw();};
      note.after(search,results,more);draw();
    }
  }
  return {summary,section,closeMenu:()=>menu(false),clear(){menu(false);field.value='';}};
};
