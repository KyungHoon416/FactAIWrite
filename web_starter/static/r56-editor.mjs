// Loaded only when the local development server advertises the R56 contract.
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

// Intent is supplied by the author. Only a single inflected auxiliary can
// be selected, and its span must be clear in both review modes.
function authorChoices({choices=[],analysis,original},edits,required=[]) {
  if(!Array.isArray(choices))throw Error();
  if(!choices.length)return [];
  const offsets=[0];
  for(const char of original)offsets.push(offsets.at(-1)+char.length);
  let cursor=0;
  return choices.map(c=>{
    const {n,sentence,original:from,replacement:to}=c;
    const start=offsets[c.start],end=offsets[c.end];
    if(!Number.isInteger(c.start)||!Number.isInteger(c.end)||start==null||end==null||
       start<cursor || end<=start || !Number.isInteger(n) || n<1 || n>analysis.rows.length ||
       !analysis.notes.some(item=>item.kind==='polarity' && item.n===n) ||
       original.slice(start,end)!==from || !/^안았(?:다|습니다)$/u.test(from) || to!=='않'+from.slice(1) ||
       typeof sentence!=='string' || !sentence.includes(from) || !original.slice(0,start).endsWith('지 ') ||
       sentence.lastIndexOf(from)>start || !original.startsWith(sentence,start-sentence.lastIndexOf(from)) ||
       edits.some(e=>e.start<end && e.end>start))throw Error();
    for(const term of required) {
      if(!term)throw Error();
      for(let i=original.indexOf(term);i>=0;i=original.indexOf(term,i+1))
        if(i<end && i+term.length>start)throw Error();
    }
    cursor=end;
    return {n,last:n,start,end,from,to,category:'맞춤법',kind:'직접 선택한 부정 표현',
      sources:[n+'번 문장 · 사용자 확인'],on:false};
  });
}

function intentPanel(root,data,basic,alternative,select) {
  const choices=authorChoices(data,alternative||basic);
  if(!choices.length)return {select};
  let current=alternative||basic;
  function show(rows,message){
    current=rows;
    select([...rows,...choices.filter(e=>e.on)].sort((a,b)=>a.start-b.start),message);
  }
  const controls=choices.map((choice,i)=>{
    const box=el('section',null,'r56-intent');
    const heading=el('strong',choice.n+'번 문장 · 뜻을 확인해 주세요');
    const source=el('p',data.choices[i].sentence);
    const help=el('p','부정하는 뜻일 때만 바꿔 주세요. 직접 선택하기 전까지 원문을 유지합니다.');
    const button=el('button');
    button.type='button';
    button.addEventListener('click',()=>{
      if(button.disabled || !box.isConnected)return;
      choice.on=!choice.on;
      show(current,choice.n+'번 문장에 '+(choice.on?'선택한 부정 표현을 반영했어요.':'원문을 복원했어요.'));
    });
    box.append(heading,source,help,button);
    root.append(box);
    return applied=>{
      button.disabled=applied;
      button.setAttribute('aria-pressed',String(choice.on));
      button.textContent=choice.on?(applied?'‘'+choice.to+'’ 반영 완료':'‘'+choice.to+'’ 반영 중 · 원문으로 되돌리기'):
        applied?'원문 유지':'‘'+choice.to+'’로 교정';
    };
  });
  return {select:show,update:applied=>controls.forEach(sync=>sync(applied))};
}

// Work in browser offsets only after reviewEdits has validated and converted
// the model's code-point offsets. Each paragraph is a single user decision.
function comparison(root,text,basic,alternative,select) {
  const edits=alternative||basic.map(e=>({...e}));
  const head=el('header'), tabs=el('div',null,'r56-tabs');
  const normal=el('button','문장 교정'), whole=el('button',alternative?'문단 재작성':'문단별 비교');
  normal.type=whole.type='button';
  whole.id='r56-whole'; normal.id='r56-basic';
  tabs.append(normal,whole);
  const count=el('span');
  head.append(tabs,count);
  const cards=el('div',null,'r56-blocks');
  const controls=[];
  let active=false;
  for(const match of text.matchAll(/[^\r\n]+/gu)){
    if(!match[0].trim())continue;
    const start=match.index,end=start+match[0].length;
    const group=edits.filter(e=>e.start>=start && e.end<=end);
    const index=controls.length+1;
    const card=el('article'), title=el('div',null,'r56-block-title');
    const label=el('strong',index+'문단');
    const toggle=el('button');
    toggle.type='button';
    toggle.setAttribute('aria-label',index+'문단 제안 반영');
    title.append(label,group.length?toggle:el('span','원문 유지'));
    const pair=el('div',null,'r56-pair');
    const left=el('div'), right=el('div'), before=el('p'), after=el('p');
    let pos=start;
    for(const e of group) {
      before.append(text.slice(pos,e.start),el('mark',e.from));
      after.append(text.slice(pos,e.start),el('mark',e.to));
      pos=e.end;
    }
    before.append(text.slice(pos,end)); after.append(text.slice(pos,end));
    left.append(el('b','원문'),before);
    right.append(el('b',alternative?'재작성 제안':'교정 제안'),after);
    pair.append(left,right);
    card.append(title);
    if(group.length)card.append(pair);
    else card.append(before);
    toggle.addEventListener('click',()=>{
      if(!active || toggle.disabled)return;
      const on=!group[0].on;
      for(const e of group)e.on=on;
      select(edits,index+'문단에 '+(on?'제안을 반영했어요.':'원문을 유지했어요.'));
    });
    controls.push({card,toggle,group});
    cards.append(card);
  }
  if(!edits.length || controls.flatMap(c=>c.group).length!==edits.length){
    if(alternative)throw Error('문단 경계를 확인해 주세요.');
    return null;
  }
  root.append(head,cards);
  root.hidden=false;
  function mode(value){
    active=value;
    root.closest('.edits').classList.toggle('r56-whole',active);
    normal.setAttribute('aria-pressed',String(!active));
    whole.setAttribute('aria-pressed',String(active));
    cards.hidden=!active;
    count.hidden=!active;
  }
  mode(Boolean(alternative));
  for(const [button,value] of [[normal,false],[whole,true]])button.addEventListener('click',()=>{
    if(active===value || button.disabled)return;
    mode(value);
    select(value?edits:basic,value?'문단마다 원문과 제안을 비교해 선택하세요.':'문장별 교정 제안으로 돌아왔어요.');
  });
  return applied=>{
    normal.disabled=whole.disabled=applied;
    if(!active)return;
    let selected=0;
    for(const {card,toggle,group} of controls) {
      if(!group.length)continue;
      const on=group.every(e=>e.on);
      if(on)selected++;
      card.dataset.selected=String(on);
      toggle.disabled=applied;
      toggle.setAttribute('aria-pressed',String(on));
      toggle.textContent=on?(applied?'반영 완료':'✓ 반영 중'):'원문 유지';
    }
    count.textContent=controls.length+'개 문단 중 '+selected+'개 '+(applied?'반영':'선택');
  };
}

export function mount() {
  const css=el('link');
  css.rel='stylesheet'; css.href='/r56-editor.css';
  document.head.append(css);
  const genre=byId('genre');
  const resume=new Option('자기소개서','resume');
  genre.add(resume,1);
  genre.add(new Option('학술 문서','academic'));
  const view=byId('editor-view');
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
    const intent=intentPanel(panel,data,basic,alternative,select);
    syncIntent=intent.update;
    syncParagraphs=comparison(paragraphs,original,basic,alternative,intent.select);
    const questions=a.notes.filter(note=>note.kind==='question');
    const notes=a.notes.filter(note=>note.kind!=='question' &&
      !(note.kind==='polarity' && data.choices?.some(c=>c.n===note.n)));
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
  return {validate,clear,render,update,status};
}
