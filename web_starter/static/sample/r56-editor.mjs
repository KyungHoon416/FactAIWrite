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

// A proposal can be a whole sentence with only one changed word. Keep the
// shared words outside the mark and preserve all original whitespace for copy.
function markDifference(root,text,other,tag,cls){
  const words=text.split(/(\s+)/u), prior=other.split(/(\s+)/u);
  let start=0, end=words.length, tail=prior.length;
  while(start<end && words[start]===prior[start])start++;
  while(start<end && start<tail && words[end-1]===prior[tail-1]){end--;tail--;}
  if(!words.slice(start,end).join('').trim()){start=0;end=words.length;}
  root.append(words.slice(0,start).join(''),el(tag,words.slice(start,end).join(''),cls),words.slice(end).join(''));
}

function intentPanel(root,data,choices,refresh) {
  const controls=choices.map((choice,i)=>{
    const box=el('section',null,'r56-intent');
    const {sentence}=data.choices[i];
    const number=choice.n===choice.last?choice.n:choice.n+'–'+choice.last;
    const heading=el('strong');
    const source=el('p'), target=el('p',null,'r56-proposal');
    const index=sentence.lastIndexOf(choice.from);
    const prefix=sentence.slice(0,index), suffix=sentence.slice(index+choice.from.length);
    source.append(el('b','원문 '),prefix);
    markDifference(source,choice.from,choice.to,'mark');
    source.append(suffix);
    target.append(el('b','제안 '),prefix);
    markDifference(target,choice.to,choice.from,'mark');
    target.append(suffix);
    const guidance=choice.category==='문체'?
      '원래 뜻과 같다면 제안한 표현으로 바꿔 주세요.':'부정하는 뜻이라면 ‘'+choice.to+'’로 바꿔 주세요.';
    const help=el('p',guidance+' 직접 선택하면 최종 수정 건수와 점수에 반영돼요.','r56-choice-help');
    help.id='r56-choice-help-'+i;
    const button=el('button');
    button.type='button';
    button.addEventListener('click',()=>{
      if(button.disabled || !box.isConnected)return;
      choice.on=!choice.on;
      refresh(choice.on?'선택한 표현을 반영했어요.':'원문으로 되돌렸어요.');
    });
    box.append(heading,help,source,target,button);
    root.append(box);
    return applied=>{
      heading.textContent=choice.on?(applied?'반영 완료':'선택한 표현'):applied?'원문 유지':'뜻 확인 필요';
      help.hidden=applied || choice.on;
      if(help.hidden)button.removeAttribute('aria-describedby');
      else button.setAttribute('aria-describedby',help.id);
      button.disabled=applied;
      button.setAttribute('aria-pressed',String(choice.on));
      button.textContent=applied?(choice.on?'반영 완료':'원문 유지'):choice.on?'원문으로 되돌리기':'이 표현 쓰기';
      button.setAttribute('aria-label',number+'번 문장 · '+button.textContent);
    };
  });
  return applied=>controls.forEach(sync=>sync(applied));
}

// Visibility is independent of the selected edits, including after applying.
function paragraphDisclosure(root,cards,controls){
  if(controls.length<2)return;
  const rest=controls.slice(1);
  const more=el('button',null,'r56-more');
  more.type='button';
  more.setAttribute('aria-controls',cards.id);
  const show=expanded=>{
    for(const {card} of rest)card.hidden=!expanded;
    cards.classList.toggle('is-expanded',expanded);
    if(expanded)cards.tabIndex=0;
    else cards.removeAttribute('tabindex');
    more.setAttribute('aria-expanded',String(expanded));
    more.textContent=expanded?'접기':'더보기';
  };
  show(false);
  more.addEventListener('click',event=>{
    const expand=more.getAttribute('aria-expanded')!=='true';
    show(expand);
    const target=expand?rest[0].card:more;
    if(expand && event.detail===0){
      target.tabIndex=-1;
      target.focus({preventScroll:true});
    }
    target.scrollIntoView({block:'nearest',behavior:'instant'});
  });
  root.append(more);
}

// Work in browser offsets only after reviewEdits has validated and converted
// the model's code-point offsets. Each paragraph is a single user decision.
function comparison(root,text,basic,edits,refresh,{choices=[],rewrite}={}) {
  if(!edits?.length)return null;
  const head=el('header');
  const count=el('span');
  head.append(count);
  root.append(head);
  const cards=el('div',null,'r56-blocks');
  cards.id='r56-blocks';
  let confirm,confirmed=edits.some(e=>e.on);
  if(rewrite?.composition_check){
    const notice=el('div','문단을 함께 바꾸면 글의 뜻이 달라질 수 있어요. 누가 언제 무엇을 했는지 원문과 비교해 주세요.','r56-composition-check');
    notice.setAttribute('role','note');
    confirm=el('button','문단 제안 반영');
    confirm.type='button';
    confirm.addEventListener('click',()=>{
      if(!cards.isConnected || confirm.disabled || confirm.hidden)return;
      confirmed=true;
      for(const e of edits)e.on=true;
      confirm.hidden=true;
      refresh('직접 확인한 문단안을 선택했어요.');
    });
    notice.append(confirm);
    root.append(notice);
  }
  const controls=[];
  let index=0;
  for(const match of text.matchAll(/[^\r\n]+/gu)){
    if(!match[0].trim())continue;
    const number=++index;
    const start=match.index,end=start+match[0].length;
    const group=edits.filter(e=>e.start>=start && e.end<=end);
    if(!group.length)continue;
    const manual=choices.filter(e=>e.start>=start && e.end<=end);
    const card=el('article'), title=el('div',null,'r56-block-title');
    const label=el('strong',number+'문단');
    const toggle=el('button');
    toggle.type='button';
    toggle.setAttribute('aria-label',number+'문단 제안 반영');
    title.append(label,toggle);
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
    }
    draw();
    left.append(el('b','원문'),before);
    right.append(el('b','교정 제안'),after);
    pair.append(left,right);
    card.append(title);
    if(rewrite){
      const extra=group.filter(e=>!basic.some(b=>b.start===e.start && b.end===e.end && b.to===e.to));
      const rule=e=>rewrite.edits.find(raw=>raw.n===e.n && raw.original===e.from && raw.replacement===e.to)?.rule;
      const changes=new Set(extra.map(e=>rule(e)==='clause_topic'?'목적어를 주제로 전환':
        rule(e)==='clause_subject'?'주어와 서술어 재구성':e.n!==e.last?'문장 연결':
        e.from.includes('기 위해 ') && e.to.endsWith('위해서였습니다.')?'행동과 목적 분리':
        e.to.includes('. ') && !e.from.includes('. ')?'문장 분리':
        e.from.replaceAll(',','')===e.to.replaceAll(',','')?'쉼표 조정':
        e.from.trim().split(' ').sort().join(' ')===e.to.trim().split(' ').sort().join(' ')?'어순 조정':'표현 다듬기'));
      for(const e of group)if(!extra.includes(e))changes.add(e.category);
      card.append(el('div',[...changes].join(' · '),'r56-change-type'));
      if(rewrite.inflection_check && extra.some(e=>rule(e)==='clause_steps' ||
          (/습니다\. /.test(e.from+e.to) && /(?:고|으며),? /.test(e.from+e.to)))){
        card.append(el('div','과거형 어미가 달라졌어요. 두 행동의 시점과 순서가 원문과 맞는지 확인해 주세요.','r56-tense-check'));
      }
    }else card.append(el('div',[...new Set(group.map(e=>e.category))].join(' · '),'r56-change-type'));
    card.append(pair);
    toggle.addEventListener('click',()=>{
      if(!cards.isConnected || toggle.disabled)return;
      const on=!group[0].on;
      for(const e of group)e.on=on;
      refresh(number+'문단의 제안을 '+(on?'반영했어요.':'해제했어요.'));
    });
    controls.push({card,toggle,group,manual,draw:manual.length?draw:null});
    cards.append(card);
  }
  if(controls.flatMap(c=>c.group).length!==edits.length){
    throw Error('문단 경계를 확인해 주세요.');
  }
  root.append(cards);
  paragraphDisclosure(root,cards,controls);
  root.hidden=false;
  const update=applied=>{
    let selected=0;
    if(confirm){
      confirm.hidden=confirmed;
      confirm.disabled=applied;
      const notice=confirm.parentElement;
      notice.classList.toggle('is-confirmed',confirmed);
      if(confirmed)notice.firstChild.textContent='문단을 함께 바꿔도 뜻이 같은지 확인했어요.';
      else if(applied)notice.firstChild.textContent='뜻을 확인하지 않은 문단은 원문으로 유지했어요.';
    }
    for(const {card,toggle,group,manual,draw} of controls) {
      draw?.();
      const on=group.every(e=>e.on);
      if(on)selected++;
      card.dataset.selected=String(on);
      toggle.disabled=applied || Boolean(confirm && !confirmed);
      toggle.setAttribute('aria-pressed',String(on));
      toggle.textContent=on?(applied?'반영 완료':'✓ 선택됨'):confirm&&!confirmed&&!applied?'확인 필요':
        !applied?'문단 선택':manual.some(e=>e.on)?'직접 선택만 반영':'원문 유지';
    }
    count.textContent=controls.length+'개 문단 중 '+selected+'개 '+(applied?'반영':'선택');
  };
  return {update,get needsConfirmation(){return !!confirm && !confirmed;}};
}

function loadStyle(){
  if(document.querySelector('link[href="/sample/r56-editor.css"]'))return;
  const css=el('link');
  css.rel='stylesheet'; css.href='/sample/r56-editor.css';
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
    }else if(rewrite.review_reason!==undefined || rewrite.status!=='pass')throw Error();
    return {rewrite,edits};
  });
}

// Use the same count as the final step. A change spanning multiple sentences
// counts once, and a choice awaiting confirmation has no effect until selected.
const pointsPerEdit=20;
const riskLabels=['낮음','다소 낮음','보통','다소 높음','높음','매우 높음'];
// Protected sentences are kept as written. A completed review still has a
// final edit count, even when every sentence was protected.
const canScore=data=>!data.analysis.limited && data.audit56.rows.length>0;
export function styleRisk(data,selected=initialEdits(data).filter(edit=>edit.state==='pass').length){
  if(!canScore(data))return {score:null,band:null,label:null};
  const band=Math.min(selected,riskLabels.length-1);
  return {score:band*pointsPerEdit,band,label:riskLabels[band]};
}

function riskPanel(data){
  const panel=el('section',null,'r56-risk');
  panel.setAttribute('aria-label','AI 문체 위험도');
  const gauge=el('div',null,'r56-gauge'), value=el('b');
  gauge.setAttribute('aria-hidden','true');
  gauge.append(value);
  const body=el('div'), title=el('h3','AI 문체 위험도');
  body.append(title);
  panel.append(gauge,body);
  if(!canScore(data)){
    value.textContent='—';
    body.append(el('p','분석을 완료하지 못해 점수를 표시하지 않았어요.'));
    return {panel,update(){}};
  }
  const grade=el('span',null,'r56-grade'), reading=el('span',null,'sr');
  title.setAttribute('aria-live','polite');
  title.setAttribute('aria-atomic','true');
  title.append(grade,reading);
  if(!byId('editor-view').classList.contains('is-sample')){
    body.append(el('p','선택한 수정 1건당 20점씩 최대 100점으로 표시해요. AI 작성 확률과는 무관해요.'));
  }
  gauge.append(el('span','점'));
  return {panel,update({score,band,label}){
    if(panel.dataset.band===String(band))return;
    panel.dataset.band=String(band);
    gauge.style.setProperty('--angle',score*1.8+'deg');
    value.textContent=String(score);
    grade.textContent=label;
    reading.textContent=score+'점';
  }};
}

function reviewProgress(data){
  // Older open tabs can load this module on their first review after a release.
  const template=byId('review-progress-template')?.content || byId('desk-wait');
  const bar=template.querySelector('.review-progress').cloneNode(true);
  bar.hidden=false;
  const [analyzed,detected,check,final]=bar.children;
  analyzed.append(el('b',data.analysis.rows.length+'문장'));
  detected.querySelector('span').textContent='이상 감지';
  detected.append(el('b',data.analysis.detected+'문장'));
  const next=el('button'), result=el('b');
  next.type='button';
  next.addEventListener('click',()=>{
    const root=bar.closest('.edits');
    const target=root.querySelector('.r56-intent button[aria-pressed=false]') ||
      root.querySelector('.r56-composition-check button:not([hidden])');
    target?.focus({preventScroll:true});
    target?.closest('section, .r56-composition-check').scrollIntoView({block:'center'});
  });
  check.append(next);
  final.append(result);
  return {bar,update(selected,waiting,applied,checked){
    const pending=!applied && waiting>0;
    check.querySelector('span').textContent=pending?'뜻 확인 필요':'뜻 확인';
    check.classList.toggle('needs-check',pending);
    next.disabled=!pending;
    next.textContent=pending?waiting+'건':waiting?waiting+'건 유지':checked?'완료':'0건';
    if(pending)next.setAttribute('aria-label','뜻을 확인할 제안 '+waiting+'건 보기');
    else next.removeAttribute('aria-label');
    result.textContent=selected+'건'+(selected?(applied?' 적용':' 선택'):'');
  }};
}

export function reviewMessage(data,risk,{selected,waiting,available,applied}){
  if(!applied && waiting)return ['뜻을 확인할 제안이 '+waiting+'건 있어요.',
    '주황색 점선으로 표시한 부분은 원래 뜻과 같을 때만 선택해 주세요.'];
  if(selected)return [applied?selected+'건을 적용했어요.':selected+'건을 미리보기에 반영했어요.',
    applied?'아래에서 교정 결과를 복사할 수 있어요.':'바뀐 표현은 아래 미리보기에서 파란 밑줄로 확인하세요.'];
  if(available)return ['원문을 유지했어요.',applied?'선택하지 않은 제안은 반영하지 않았어요.':'선택한 제안이 없어요. 원하는 표현을 선택하면 미리보기에 반영돼요.'];
  if(risk.score===0)return ['문장이 자연스럽게 읽혀요.',
    '직접 쓴 글이든 AI가 쓴 글이든, 이대로 사용해도 좋아요.'];
  return ['원문을 유지했어요.','분석을 모두 마치지 못해 수정할 내용을 판단하기 어려워요.'];
}

// Show diagnostics only on the existing model details page. Keep document
// text and per-sentence scores out of that page.
function sentenceReport(data){
  const {rows}=data.analysis;
  const report=el('section',null,'r56-sentences');
  report.append(el('h3','문장별 분석'));
  const list=el('ol');
  for(const row of rows){
    const item=el('li');
    const state=el('strong');
    item.append(state);
    if(row.issues.length)item.append(el('span',row.issues.map(issue=>issue==='문체 의미 확인'?'표현 다듬기':issue).join(' · ')));
    list.append(item);
  }
  report.append(list);
  return {report,update(decisions,applied,needsCheck){
    rows.forEach((row,i)=>{
      const matches=decisions.filter(e=>e.n<=row.n && row.n<=e.last);
      const status=!applied && matches.some(needsCheck)?'뜻 확인 필요':
        matches.some(e=>e.on)?(applied?'반영 완료':'선택됨'):
        data.audit56.rows[i].locked?'인용문·보호 표현 유지':
        !matches.length && row.issues.length && row.held?'뜻이 달라질 수 있어 원문 유지':'원문 유지';
      list.children[i].querySelector('strong').textContent=status;
    });
  }};
}

export function recommendedRewrite(data){
  return data.rewrite?.status==='pass' && !data.rewrite.composition_check;
}

// A rewrite already contains the basic edits. A plan awaiting confirmation
// starts entirely off, including its effect on risk and change counters.
export function initialEdits(data){
  if(!data.rewrite)return data.edits;
  return recommendedRewrite(data)?data.rewrite.edits:[];
}

// Keep one set of paragraph decisions per plan. Explicit meaning choices
// remain shared until the document is cleared.
export function memberReview(data,basic,plans,required,select,{preferBasic=false}={}){
  loadStyle();
  const alternative=plans[0]?.edits;
  const choices=authorChoices(data,alternative||basic,required);
  const wrap=el('div',null,'r56-member');
  const intents=el('div',null,'r56-intents'), paragraphs=el('section',null,'r56-paragraphs');
  paragraphs.id='r56-paragraphs';
  paragraphs.setAttribute('aria-label','문단별 원문과 제안 비교');
  paragraphs.hidden=true;
  const chart=riskPanel(data), analysis=sentenceReport(data), progress=reviewProgress(data);
  const overview=el('div',null,'r56-overview'), summary=el('div',null,'r56-summary');
  const feedback=el('div',null,'r56-feedback'), title=el('strong'), detail=el('p');
  feedback.append(title,detail);
  summary.append(chart.panel,feedback);
  overview.append(progress.bar,summary);
  wrap.append(overview);
  byId('suggestion-options').before(wrap);
  byId('review-filters').before(paragraphs);
  if(choices.length)byId('list').after(intents);
  let current=alternative||basic;
  function refresh(message){
    if(wrap.isConnected)select(current,message);
  }
  let compare,picker;
  const needsCheck=edit=>!edit.on && (choices.includes(edit) || !!compare?.needsConfirmation);
  function clear(){
    paragraphs.remove();
    intents.remove();
    wrap.remove();
  }
  try{
    const updateIntent=intentPanel(intents,data,choices,refresh);
    function show(index){
      paragraphs.replaceChildren();
      const plan=plans[index];
      current=plan?.edits||basic;
      compare=comparison(paragraphs,data.original,basic,current,refresh,{choices,rewrite:plan?.rewrite});
      if(picker)paragraphs.querySelector('header').prepend(picker);
    }
    // Keep basic edits separate from each verified paragraph plan.
    const hasBasic=plans.length>0 && basic.length>0;
    const initial=hasBasic && preferBasic?plans.length:0;
    if(plans.length>1 || hasBasic){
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
        picker.add(new Option((i?'대안 '+i:rewrite.composition_check?'검토안':'추천안')+' · '+label+(rewrite.composition_check?' · 뜻 확인 필요':''),String(i)));
      });
      if(hasBasic)picker.add(new Option('기본 교정만 보기',String(plans.length)));
      picker.selectedIndex=initial;
      picker.addEventListener('change',()=>{
        if(picker.disabled)return;
        show(picker.selectedIndex);
        refresh('문단 제안을 변경했어요.');
        picker.focus({preventScroll:true});
      });
    }
    show(initial);
    return {
      choices,clear,needsCheck,report:analysis.report,
      appendPreview(root,edit){
        if(edit.on)markDifference(root,edit.to,edit.from,'u',edit.to?'':'deletion-mark');
        else markDifference(root,edit.from,edit.to,'span','pending-meaning');
      },
      get selectedEdits(){return current;},
      update(applied){
        if(picker)picker.disabled=applied;
        const decisions=[...current,...choices];
        const selected=decisions.filter(e=>e.on).length;
        const waiting=choices.filter(e=>!e.on).length+Number(!!compare?.needsConfirmation);
        const checked=choices.length || plans.some(plan=>plan.edits===current && plan.rewrite.composition_check);
        progress.update(selected,waiting,applied,checked);
        const risk=styleRisk(data,selected);
        chart.update(risk);
        const message=reviewMessage(data,risk,{selected,waiting,applied,available:decisions.length});
        title.textContent=message[0];
        detail.textContent=message[1];
        feedback.classList.toggle('needs-check',!applied && waiting>0);
        analysis.update(decisions,applied,needsCheck);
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
  view.querySelector('.desk-compose-title').textContent='문단 교정';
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
    const current=alternative||basic;
    const show=message=>select([...current,...choices.filter(e=>e.on)].sort((a,b)=>a.start-b.start),message);
    syncIntent=intentPanel(panel,data,choices,show);
    syncParagraphs=comparison(paragraphs,original,basic,current,show,{choices,rewrite})?.update;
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
