// Shared response checks and selection controls for both R56 editors.
const byId=id=>document.getElementById(id);
function el(tag,text,cls) {
  const node=document.createElement(tag);
  if (cls) node.className=cls;
  if (text!=null) node.textContent=text;
  return node;
}

export function validate(data,edits,text,required) {
  const analysis=data.analysis;
  if(data.engine!=='rank56' || !Array.isArray(analysis?.rows) || !Array.isArray(analysis.notes) ||
     edits.length!==data.edits.length || data.edits.some(e=>e.state!=='pass') ||
     typeof data.preview!=='string') throw Error();
  let cursor=0,preview='';
  for(const e of edits) {
    if(!Number.isInteger(e.n) || !Number.isInteger(e.last) || e.n<1 || e.last<e.n ||
       e.last>analysis.rows.length || e.start<cursor || e.from===e.to ||
       (e.category==='띄어쓰기' && e.from.replaceAll(' ','')!==e.to.replaceAll(' ',''))) throw Error();
    for (const term of required) {
      for(let i=text.indexOf(term);i>=0;i=text.indexOf(term,i+1))
        if(i<e.end && i+term.length>e.start)throw Error();
    }
    preview+=text.slice(cursor,e.start)+e.to;
    cursor=e.end;
  }
  if(preview+text.slice(cursor)!==data.preview)throw Error();
  authorChoices(data,edits,required);
}

// Limit author-only style choices to reversible frames. Never accept
// an arbitrary replacement just because the response calls it a question.
function styleFrame(rule,from,to){
  if(rule==='frame_nominal'){
    const m=/^([가-힣 ]+)에 대한 (검토|확인|분석|점검|정리|조사)[을를] 실시(합니다|했습니다|하겠습니다)$/u.exec(from);
    return m && to===m[1]+((m[1].at(-1).charCodeAt(0)-44032)%28?'을':'를')+' '+m[2]+m[3];
  }
  if(rule!=='frame_contracted')return false;
  const m=/^([가-힣]+)([가-힣])는 시간을 가졌습니다$/u.exec(from);
  return m && (m[2].charCodeAt(0)-44032)%588===20*28 &&
    to===m[1]+String.fromCharCode(m[2].charCodeAt(0)+(6-20)*28+20)+'습니다';
}

function authorChoices({choices=[],analysis,original},edits,required=[]) {
  if(!Array.isArray(choices))throw Error();
  if(!choices.length)return [];
  const offsets=[0];
  for(const char of original)offsets.push(offsets.at(-1)+char.length);
  let cursor=0;
  return choices.map(c=>{
    const {n,sentence,original:from,replacement:to}=c;
    const style=c.rule!==undefined;
    const native=c.rule==='rank56_review',last=native?c.last:n;
    const start=offsets[c.start],end=offsets[c.end];
    if(!Number.isInteger(c.start)||!Number.isInteger(c.end)||start==null||end==null||
       start<cursor || end<=start || !Number.isInteger(n) || n<1 || n>analysis.rows.length ||
       !Number.isInteger(last) || last<n || last>analysis.rows.length || (!native && c.last!==undefined) ||
       !analysis.notes.some(item=>item.n===n && (native?
         item.kind==='rank56_review' && Number.isSafeInteger(c.id) && c.id>=0 &&
         item.id===c.id && item.last===last && item.text===to:
         item.kind===(style?'style_review':'polarity'))) ||
       original.slice(start,end)!==from || typeof sentence!=='string' || !sentence.includes(from) ||
       (native ? from!==sentence || typeof to!=='string' || !to.trim() || from===to || /[\r\n]/u.test(from+to) :
         style ? !styleFrame(c.rule,from,to) || !sentence.endsWith(from+'.') :
         !/^안았(?:다|습니다)$/u.test(from) || to!=='않'+from.slice(1) || !original.slice(0,start).endsWith('지 ')) ||
       sentence.lastIndexOf(from)>start || !original.startsWith(sentence,start-sentence.lastIndexOf(from)) ||
       edits.some(e=>e.start<end && e.end>start))throw Error();
    for(const term of required) {
      if(!term)throw Error();
      for(let i=original.indexOf(term);i>=0;i=original.indexOf(term,i+1))
        if(i<end && i+term.length>start)throw Error();
    }
    cursor=end;
    return {n,last,start,end,from,to,category:style?'문체':'맞춤법',kind:style?'직접 선택한 문체':'직접 선택한 부정 표현',
      sources:[n+'번 문장 · 사용자 확인'],on:false};
  });
}

function intentPanel(root,data,choices,refresh) {
  const controls=choices.map((choice,i)=>{
    const box=el('section',null,'r56-intent');
    const raw=data.choices[i],native=raw.rule==='rank56_review';
    const number=choice.n===choice.last?choice.n:choice.n+'–'+choice.last;
    const heading=el('strong',number+'번 문장 · 뜻을 확인해 주세요');
    const source=el('p',raw.sentence);
    const help=el('p',choice.category==='문체'?
      '문체 제안의 의미 판정이 일치하지 않았어요. 뜻이 같을 때만 선택해 주세요.':'부정하는 뜻이라면 ‘'+choice.to+'’로 바꿔 주세요.');
    const button=el('button');
    button.type='button';
    button.addEventListener('click',()=>{
      if(button.disabled || !box.isConnected)return;
      choice.on=!choice.on;
      refresh(choice.n+'번 문장'+(choice.on?'에 선택한 표현을 반영했어요.':'을 원문으로 되돌렸어요.'));
    });
    box.append(heading,source);
    if(native){
      const reason=data.analysis.notes.find(n=>n.kind==='rank56_review' && n.id===raw.id);
      help.textContent=reason.reason;
      source.prepend(el('b','원문 '));
      const target=el('p',null,'r56-proposal');
      target.append(el('b','제안 '),choice.to);
      box.append(target);
    }
    box.append(help,button);
    root.append(box);
    return applied=>{
      button.disabled=applied;
      button.setAttribute('aria-pressed',String(choice.on));
      button.textContent=native?(choice.on?(applied?'반영 완료':'원문으로 되돌리기'):applied?'원문 유지':'뜻을 확인하고 선택'):
        choice.on?(applied?'‘'+choice.to+'’ 반영 완료':'‘'+choice.to+'’ 반영 중 · 원문으로 되돌리기'):
        applied?'원문 유지':'‘'+choice.to+'’로 교정';
      button.setAttribute('aria-label',choice.n+'번 문장 · '+button.textContent);
    };
  });
  return applied=>controls.forEach(sync=>sync(applied));
}

// Work in browser offsets only after reviewEdits has validated and converted
// the model's code-point offsets. Each paragraph is a single user decision.
function comparison(root,text,basic,alternative,select,{member=false,choices=[],rewrite,startWhole=false}={}) {
  const edits=alternative||basic.map(e=>({...e}));
  if(!edits.length)return null;
  const head=el('header'), tabs=el('div',null,'r56-tabs');
  const normal=el('button','문장 교정'), whole=el('button',alternative?'문단 재작성':'문단별 비교');
  normal.type=whole.type='button';
  whole.id='r56-whole'; normal.id='r56-basic';
  tabs.setAttribute('role','group');
  tabs.setAttribute('aria-label','교정 방식');
  tabs.append(normal,whole);
  const count=el('span');
  head.append(tabs,count);
  const cards=el('div',null,'r56-blocks');
  cards.id='r56-blocks';
  if(rewrite?.extended_search){
    const tip=basic.length?'문장 교정에 문체 제안을 더했어요. 기본 교정만 보려면 ‘문장 교정’을 선택하세요.':
      '문장 교정 없이 흐름만 다듬은 제안이에요. ‘문장 교정’을 선택하면 원문을 볼 수 있어요.';
    cards.append(el('p',tip,'r56-style-note'));
  }
  let confirm,confirmed=edits.some(e=>e.on);
  if(rewrite?.composition_check){
    const notice=el('div',rewrite.review_reason+' 대상과 시점, 행동의 주체를 원문과 비교해 주세요.','r56-composition-check');
    notice.setAttribute('role','note');
    confirm=el('button','뜻을 확인하고 이 안 선택');
    confirm.type='button';
    confirm.addEventListener('click',()=>{
      if(!active || confirm.disabled || confirm.hidden)return;
      confirmed=true;
      for(const e of edits)e.on=true;
      confirm.hidden=true;
      select(edits,'직접 확인한 문단안을 선택했어요.');
    });
    notice.append(confirm);
    cards.append(notice);
  }
  whole.setAttribute('aria-controls',cards.id);
  const controls=[];
  let active=false;
  for(const match of text.matchAll(/[^\r\n]+/gu)){
    if(!match[0].trim())continue;
    const start=match.index,end=start+match[0].length;
    const group=edits.filter(e=>e.start>=start && e.end<=end);
    const manual=choices.filter(e=>e.start>=start && e.end<=end);
    const index=controls.length+1;
    const card=el('article'), title=el('div',null,'r56-block-title');
    const label=el('strong',index+'문단');
    const toggle=el('button');
    toggle.type='button';
    toggle.setAttribute('aria-label',index+'문단 제안 반영');
    const kept=el('span','원문 유지');
    title.append(label,group.length?toggle:kept);
    const pair=el('div',null,'r56-pair');
    const left=el('div'), right=el('div'), before=el('p'), after=el('p');
    // The proposed paragraph is always visible, even if the original is
    // selected. An author's meaning decision is independent of this group.
    function draw(){
      before.replaceChildren();after.replaceChildren();
      let pos=start;
      const changes=[...group,...manual.filter(e=>e.on)].sort((a,b)=>a.start-b.start);
      for(const e of changes){
        before.append(text.slice(pos,e.start),el('mark',e.from));
        after.append(text.slice(pos,e.start),el('mark',e.to));
        pos=e.end;
      }
      before.append(text.slice(pos,end));after.append(text.slice(pos,end));
      if(!group.length)kept.textContent=changes.length?'직접 선택한 표현 반영':'원문 유지';
      right.hidden=!changes.length;
      pair.classList.toggle('r56-single',right.hidden);
    }
    draw();
    left.append(el('b','원문'),before);
    right.append(el('b',!group.length?'직접 선택한 표현':alternative?'재작성 제안':'교정 제안'),after);
    pair.append(left,right);
    card.append(title);
    if(rewrite && group.length){
      const extra=group.filter(e=>!basic.some(b=>b.start===e.start && b.end===e.end && b.to===e.to));
      const rule=e=>rewrite.edits.find(raw=>raw.n===e.n && raw.original===e.from && raw.replacement===e.to)?.rule;
      const changes=new Set(extra.map(e=>rule(e)==='clause_topic'?'목적어를 주제로 전환':
        rule(e)==='clause_subject'?'주어와 서술어 재구성':e.n!==e.last?'문장 연결':
        e.from.includes('기 위해 ') && e.to.endsWith('위해서였습니다.')?'행동과 목적 분리':
        e.to.includes('. ') && !e.from.includes('. ')?'문장 분리':
        e.from.replaceAll(',','')===e.to.replaceAll(',','')?'쉼표 조정':
        e.from.trim().split(' ').sort().join(' ')===e.to.trim().split(' ').sort().join(' ')?'어순 조정':'표현 다듬기'));
      if(group.length>extra.length)changes.add('기본 교정');
      card.append(el('div',[...changes].join(' · '),'r56-change-type'));
      if(rewrite.inflection_check && extra.some(e=>rule(e)==='clause_steps' ||
          (/습니다\. /.test(e.from+e.to) && /(?:고|으며),? /.test(e.from+e.to)))){
        card.append(el('div','과거형 어미가 달라졌어요. 두 행동의 시점과 순서가 원문과 맞는지 확인해 주세요.','r56-tense-check'));
      }
    }
    if(group.length||manual.length)card.append(pair);
    else card.append(before);
    toggle.addEventListener('click',()=>{
      if(!active || toggle.disabled)return;
      const on=!group[0].on;
      for(const e of group)e.on=on;
      select(edits,index+'문단의 제안을 '+(on?'반영했어요.':'해제했어요.'));
    });
    controls.push({card,toggle,group,manual,draw:manual.length?draw:null});
    cards.append(card);
  }
  if(controls.flatMap(c=>c.group).length!==edits.length){
    if(alternative)throw Error('문단 경계를 확인해 주세요.');
    return null;
  }
  root.append(head,cards);
  if(member)byId('editor-view').querySelector('.desk-heading').append(tabs);
  root.hidden=false;
  function mode(value){
    active=value;
    root.closest('.edits').classList.toggle('r56-whole',active);
    normal.setAttribute('aria-pressed',String(!active));
    whole.setAttribute('aria-pressed',String(active));
    cards.hidden=!active;
    count.hidden=!active;
  }
  mode((!member || startWhole) && Boolean(alternative));
  for(const [button,value] of [[normal,false],[whole,true]])button.addEventListener('click',()=>{
    if(active===value || button.disabled)return;
    mode(value);
    select(value?edits:basic,value?'문단마다 원문과 제안을 비교해 선택하세요.':'문장별 교정 제안으로 돌아왔어요.');
  });
  const update=applied=>{
    normal.disabled=whole.disabled=applied;
    if(!active){
      for(const {toggle} of controls)toggle.disabled=true;
      return;
    }
    let selected=0;
    let available=0;
    if(confirm){
      confirm.hidden=confirmed;
      confirm.disabled=applied;
    }
    for(const {card,toggle,group,manual,draw} of controls) {
      draw?.();
      if(!group.length)continue;
      available++;
      const on=group.every(e=>e.on);
      if(on)selected++;
      card.dataset.selected=String(on);
      toggle.disabled=applied || Boolean(confirm && !confirmed);
      toggle.setAttribute('aria-pressed',String(on));
      toggle.textContent=on?(applied?'반영 완료':'✓ 반영 중'):confirm&&!confirmed&&!applied?'확인 필요':
        manual.some(e=>e.on)?'직접 선택만 반영':'원문 유지';
    }
    count.textContent='제안이 있는 문단 '+available+'개 중 '+selected+'개 '+(applied?'반영':'선택');
  };
  return {update,tabs};
}

function loadStyle(){
  if(document.querySelector('link[href="/r56-editor.css"]'))return;
  const css=el('link');
  css.rel='stylesheet'; css.href='/r56-editor.css';
  document.head.append(css);
}

// Validate both sets before showing any controls. Only approved, independently
// verified paragraphs can be toggled. Native audit previews are never options.
export function validateRewrite(data,basic,alternative,required){
  const {rewrite,original}=data;
  validate({...data,edits:rewrite.edits,preview:rewrite.preview},alternative,original,required);
  const groups=new Set();
  for(const edit of alternative){
    if(/[\r\n]/u.test(edit.from+edit.to))throw Error();
    groups.add(Math.max(original.lastIndexOf('\n',edit.start),original.lastIndexOf('\r',edit.start)));
  }
  if(rewrite.paragraphs!==original.split(/[\r\n]+/u).filter(line=>line.trim()).length ||
     !groups.size || groups.size>5 || groups.size!==rewrite.changed ||
     rewrite.combinations!==2**groups.size || alternative.length<=basic.length ||
     !basic.every(b=>alternative.some(a=>a.start===b.start && a.end===b.end &&
       a.from===b.from && a.to===b.to && a.category===b.category && a.n===b.n && a.last===b.last)))throw Error();
}

// The member service and browser must agree on every plan. Never expose
// unverified hybrids assembled from two different document proposals.
export function reviewPlans(data,basic,required,normalize){
  if(!data.rewrite)return [];
  const {alternatives=[],...primary}=data.rewrite;
  if(!Array.isArray(alternatives)||alternatives.length>2)throw Error();
  const seen=new Set([data.original,data.preview]);
  return [primary,...alternatives].map(rewrite=>{
    if(!rewrite || 'alternatives' in rewrite || seen.has(rewrite.preview))throw Error();
    seen.add(rewrite.preview);
    const edits=normalize({...data,edits:rewrite.edits,preview:rewrite.preview});
    validateRewrite({...data,rewrite},basic,edits,required);
    if(rewrite.extended_search!==undefined && (rewrite.extended_search!==true || rewrite!==primary ||
       basic.length>=5 || rewrite.status!=='pass' || rewrite.prefer_for_coverage!==true ||
       !rewrite.edits.some(e=>!('id' in e) && e.edit_type==='style' && e.rule!=='decoder42_pause')))throw Error();
    if(rewrite.composition_check!==undefined && rewrite.composition_check!==true)throw Error();
    if(rewrite.composition_check){
      if(rewrite.status!=='review' || typeof rewrite.review_reason!=='string' || !rewrite.review_reason.trim())throw Error();
      for(const e of edits)e.on=false;
    }else if(rewrite.review_reason!==undefined || (rewrite.status!==undefined && rewrite.status!=='pass'))throw Error();
    return {rewrite,edits};
  });
}

function sentenceReport(data){
  const {rows}=data.analysis;
  const report=el('details',null,'r56-sentences');
  const count=rows.filter(r=>r.issues.length).length;
  report.append(el('summary','R56 문장 분석 · '+rows.length+'문장 중 '+count+'문장에서 특징 감지'),
    el('p','반복과 추상 표현 등 문체 특징을 분석합니다. AI 작성 여부나 확률을 뜻하지 않습니다.'));
  const list=el('ol');
  for(const row of rows){
    const item=el('li');
    const sentence=data.audit56?.rows[row.n-1]?.text;
    if(sentence)item.append(el('p',sentence));
    const state=el('strong');
    item.append(state);
    if(row.issues.length)item.append(el('span',row.issues.join(' · ')));
    if(row.held)item.append(el('small','후보 '+row.held+'건 보류 · '+row.reasons.join(', ')));
    list.append(item);
  }
  report.append(list);
  return {report,update(decisions,applied){
    rows.forEach((row,i)=>{
      const matches=decisions.filter(e=>e.n<=row.n && row.n<=e.last);
      const status=matches.some(e=>e.on)?(applied?'반영 완료':'선택됨'):
        applied?'원문 유지':matches.length?'선택 대기':row.state;
      list.children[i].querySelector('strong').textContent=status;
    });
  }};
}

export function recommendedRewrite(data){
  if(data.rewrite?.status!=='pass' || data.rewrite.composition_check)return false;
  // Both the service counter and the editor use the same verified plan.
  // The preference never changes a review-only decision into an approval.
  return data.rewrite.prefer_for_coverage===true || !data.edits.length || data.audit56.rows.some(row=>
    row.issues.some(issue=>['abstract','phrase','opening','주어 반복'].includes(issue)));
}

// One review response owns both modes. Their checkboxes are independent;
// explicit decisions about meaning stay shared until this document is cleared.
export function memberReview(data,basic,plans,required,select){
  loadStyle();
  const alternative=plans[0]?.edits;
  const choices=authorChoices(data,alternative||basic,required);
  const wrap=el('div',null,'r56-member');
  const intents=el('div'), paragraphs=el('section',null,'r56-paragraphs');
  paragraphs.id='r56-paragraphs';
  paragraphs.setAttribute('aria-label','문단별 원문과 제안 비교');
  paragraphs.hidden=true;
  const analysis=sentenceReport(data);
  wrap.append(analysis.report,paragraphs,intents);
  byId('review-filters').before(wrap);
  const recommended=recommendedRewrite(data);
  let current=recommended?alternative:basic;
  function refresh(message){
    if(wrap.isConnected)select(current,message);
  }
  let compare,picker;
  function clear(){
    wrap.closest('.edits')?.classList.remove('r56-whole');
    compare?.tabs.remove();
    wrap.remove();
  }
  try{
    const updateIntent=intentPanel(intents,data,choices,refresh);
    function show(index){
      compare?.tabs.remove();
      paragraphs.replaceChildren();
      const plan=plans[index];
      compare=comparison(paragraphs,data.original,basic,plan?.edits,(rows,message)=>{
        current=rows;
        refresh(message);
      },{member:true,choices,rewrite:plan?.rewrite,startWhole:plan?.edits===current});
      if(picker)paragraphs.querySelector('header').prepend(picker);
    }
    if(plans.length>1){
      picker=el('select');
      picker.id='r56-variants';
      picker.setAttribute('aria-label','문단 재작성안 선택');
      plans.forEach(({edits,rewrite},i)=>{
        const links=edits.filter(e=>e.n!==e.last).map(e=>e.n+'–'+e.last);
        const split=edits.some(e=>e.from.includes('기 위해 ') && e.to.endsWith('위해서였습니다.'));
        const move=edits.some(e=>e.from.trim().split(' ').sort().join(' ')===e.to.trim().split(' ').sort().join(' '));
        const focus=rewrite.edits.some(e=>e.rule==='clause_topic'||e.rule==='clause_subject');
        const label=focus?'주제와 서술 구조 변경':split?'행동과 목적 분리':links.length?'문장 연결 '+links.join(', '):
          rewrite.edits.some(e=>e.rule==='clause_steps')?'문장 분리':move?'어순 조정':'표현 조정';
        picker.add(new Option((i?'대안 '+i:rewrite.composition_check?'검토안':'추천안')+' · '+label+(rewrite.composition_check?' · 의미 확인 필요':''),String(i)));
      });
      picker.addEventListener('change',()=>{
        if(picker.disabled)return;
        show(picker.selectedIndex);
        byId('r56-whole').click();
        picker.focus({preventScroll:true});
      });
    }
    show(0);
    return {
      choices,clear,
      get selectedEdits(){return current;},
      get comparing(){return current!==basic;},
      get alternativeCount(){return alternative && current===basic?data.rewrite.changed:0;},
      update(applied){
        if(picker)picker.disabled=applied;
        analysis.update([...current,...choices],applied);
        updateIntent(applied);
        compare?.update(applied);
      }
    };
  }catch(error){clear();throw error;}
}

export function mount() {
  loadStyle();
  const genre=byId('genre');
  const resume=new Option('자기소개서','resume');
  genre.add(resume,1);
  genre.add(new Option('학술 문서','academic'));
  const view=byId('editor-view');
  view.classList.add('r56-demo');
  view.querySelector('.desk-compose-title').textContent='문장 교정 · 문단 재작성';
  view.querySelector('.desk-no-edits').textContent='원문을 유지했어요';
  byId('file-privacy').replaceChildren(byId('before-login'),'동의한 글만 이 기기에서 R56으로 교정합니다.');
  const label=byId('allowance');
  label.textContent='R56 로컬 편집기 · 한 번에 1,000자까지 교정할 수 있어요.';
  label.classList.add('r56-label');
  label.hidden=false;
  const panel=el('section',null,'r56-report');
  panel.id='rank56-summary';
  panel.setAttribute('aria-label','교정 분석 결과');
  const paragraphs=el('section',null,'r56-paragraphs');
  paragraphs.id='r56-paragraphs';
  paragraphs.setAttribute('aria-label','문단별 원문과 제안 비교');
  byId('review-filters').before(paragraphs,panel);
  let changed=null,syncParagraphs=null,showRows=null,syncIntent=null;
  function clear(){
    showRows=null;
    syncParagraphs=null;
    syncIntent=null;
    paragraphs.closest('.edits').classList.remove('r56-whole');
    paragraphs.hidden=true;
    paragraphs.replaceChildren();
    changed=null;
    panel.hidden=true;
    panel.replaceChildren();
  }
  clear();
  function render(data,basic,alternative,select) {
    const {analysis:a,original,rewrite}=data;
    const heading=el('header');
    const models=a.models;
    heading.append(el('strong','R56 교정 분석'),
      el('span','문서 분석에 참여한 신경망 '+models.document+'개'));
    const stats=el('dl');
    for(const [label,value] of [['분석 문장',a.rows.length],['검출 문장',a.detected],
      ['검토한 후보',a.candidates+(rewrite?.reviewed||0)],['문체 보류',a.held],['재교정 통과',a.retry],['변경 문장',0]]) {
      const box=el('div'), number=el('dd',String(value));
      box.append(el('dt',label),number);
      stats.append(box);
      changed=number;
    }
    const details=el('details');
    const info=el('div');
    if(rewrite)info.append(el('p','문단 제안 '+rewrite.changed+'개 · 선택 조합 '+rewrite.combinations+'가지 검증'));
    info.append(el('p','문체 신호가 있는 문장 '+a.styleSignals+'개 · R56 신규 생성 후보 '+a.generated+'개'),
      el('p','문장이나 교정 후보를 평가한 모델 '+models.document+'개 · 예제로만 점검한 모델 '+models.checkOnly+
        '개 · 미실행 '+models.skipped+'개'));
    details.append(el('summary','문장별 검출·수정·보류 사유'),info);
    const list=el('ol');
    showRows=edits=>{
      list.replaceChildren();
      for(const row of a.rows) {
        const changes=edits.filter(e=>e.n<=row.n && row.n<=e.last);
        const active=changes.some(e=>e.on);
        const issues=new Set([...row.issues,...changes.map(e=>e.category)]);
        const state=active?'제안 반영':changes.length || row.state==='수정 제안'?'원문 유지':row.state;
        const li=el('li');
        li.append(el('span',[...issues].join(' · ')||'추가 검출 없음'),el('strong',state));
        list.append(li);
      }
    };
    showRows(alternative||basic);
    details.append(list);
    if(a.limited)details.append(el('p','검사할 수 있는 후보 수에 도달했습니다.'));
    panel.replaceChildren(heading,stats,details);
    const choices=authorChoices(data,alternative||basic);
    let current=alternative||basic;
    const show=message=>select([...current,...choices.filter(e=>e.on)].sort((a,b)=>a.start-b.start),message);
    syncIntent=intentPanel(panel,data,choices,show);
    syncParagraphs=comparison(paragraphs,original,basic,alternative,(rows,message)=>{
      current=rows;
      show(message);
    },{choices,rewrite})?.update;
    const questions=a.notes.filter(note=>note.kind==='question');
    const notes=a.notes.filter(note=>note.kind!=='question' &&
      !(['polarity','style_review','rank56_review'].includes(note.kind) && data.choices?.some(c=>c.n===note.n)));
    if(questions.length) {
      const prompts=el('details');
      prompts.append(el('summary','자기소개서를 구체화할 질문 '+questions.length+'개'));
      for(const q of questions) {
        const item=el('p');
        item.append(el('strong',q.n+'번 문장 · '+q.reason),el('br'),q.text);
        prompts.append(item);
      }
      panel.append(prompts);
    }
    if(notes.length) {
      const extra=el('details');
      extra.open=notes.some(note=>note.kind==='polarity');
      extra.append(el('summary','참고용 제안과 보류 사유 '+notes.length+'건'),
        el('p','아래 항목은 미리보기와 선택 적용에서 제외했어요.'));
      for(const note of notes) {
        extra.append(el('p',note.n+'번 문장 · '+note.reason));
        if(note.text) extra.append(el('p',note.text));
      }
      panel.append(extra);
    }
    panel.hidden=false;
    return info.cloneNode(true);
  }
  function update(edits,applied) {
    syncIntent?.(applied);
    syncParagraphs?.(applied);
    showRows?.(edits);
    if(!changed)return;
    const affected=new Set();
    for(const e of edits)if(e.on)for(let n=e.n;n<=e.last;n++)affected.add(n);
    changed.textContent=String(affected.size);
  }
  function status(edits) {
    if(!edits.length)return 'R56 교정 완료 · 원문을 유지했어요.';
    const counts=['맞춤법','띄어쓰기','문체'].map(k=>[k,edits.filter(e=>e.category===k).length]);
    return counts.filter(([,n])=>n).map(([k,n])=>k+' '+n+'건').join(' · ')+'을 미리보기에 반영했어요.';
  }
  return {validate,validateRewrite,reviewPlans,clear,render,update,status};
}
