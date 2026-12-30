// A signed-in user approves each review. Applying suggestions stays in this tab.
(() => {
  'use strict';
  const $ = id => document.getElementById(id), src = $('source'), preview = $('preview');
  const execution=$('execution');
  const changedKey=$('input-hint')?.querySelector?.('.underline-key');
  const pendingKey=$('input-hint')?.querySelector?.('.pending-key');
  let localR56=null, memberR56=false, memberReview=null, hostedCheck=null;
  const usesR56=()=>!!localR56||memberR56==='rank56';
  const characterLimit=()=>usesR56()||memberR56?1000:20000;
  let pending=null, limited=false, resultSummary=null, coverageDetails=null;
  function cancelReview(){
    pending?.abort();
    pending=null;
  }
  function count(value){
    return Number.isSafeInteger(value)&&value>=0 ? value.toLocaleString('ko-KR') : '정보 없음';
  }
  function showCoverage(stats,details){
    const c=stats.coverage;
    const labels={
      semantic_change:'의미 변경 위험',overlaps_rule_edit:'기존 제안과 겹침',conflicting_span:'다른 후보와 충돌',
      word_boundary:'단어 경계 불확실',engine_unit_checks:'문장 검증 실패',document_checks:'문서 검증 실패',
      span_split:'수정 위치 불확실',candidate_length:'길이 조건 미충족',model_error:'검증 모델 오류'
    };
    const reasons=new Map();
    for(const [key,n] of Object.entries(stats.rejection_counts||{})){
      if(!Number.isSafeInteger(n)||n<=0)continue;
      const label=key.startsWith('verifier:')?'맞춤법·문법 규칙 미충족':Object.hasOwn(labels,key)?labels[key]:'기타 검증';
      reasons.set(label,(reasons.get(label)||0)+n);
    }
    const totals='후보 '+count(c.candidates)+'개 · 중복 '+count(c.duplicates)+'개 · 개별 점검 '+count(c.rejected)+'개 · 검사 통과 '+count(c.accepted)+'개';
    details.append(elem('p','검사한 문장 '+count(c.units)+'개 · 분석 구간 '+count(c.segments)+'개 · 보호 구간 '+count(c.protected_spans)+'개'));
    details.append(elem('p','아래 수치는 엔진이 검사한 전체 후보 기준입니다. 편집실에는 문체와 띄어쓰기 제안만 표시합니다.'));
    if(reasons.size)details.append(elem('p','개별 점검 사유 · '+Array.from(reasons,([k,v])=>k+' '+count(v)+'개').join(' · ')));
    if(c.context_candidates)details.append(elem('p','문맥 규칙에서 낸 후보 '+count(c.context_candidates)+'개가 포함됩니다.'));
    const skipped=(stats.models_not_invoked||[]).filter(m=>m.reason==='no_verified_candidates');
    if(skipped.length)details.append(elem('p','다음 단계로 넘길 후보가 없어 '+skipped.map(m=>m.model_id).join(', ')+' 모델의 호출을 생략했습니다.'));
    details.append(elem('p','추가 검사 · '+totals));
    const unique=c.candidates-c.duplicates;
    if(unique>0)details.append(elem('p','중복을 뺀 추가 검사 후보의 통과율 '+(100*c.accepted/unique).toFixed(1)+'%'));
    if(c.rejected)for(const [k,n] of Object.entries(stats.rejection_counts||{})){
      if(Number.isSafeInteger(n)&&n>0)details.append(elem('p',explain(k)+' '+count(n)+'개'));
    }
  }
  const categories=['문체','띄어쓰기'];
  let categoryFilter='전체';
  function categoryCounts(){
    return categories.map(name=>[name,edits.filter(e=>e.category===name).length]);
  }
  function filters(){
    const box=$('review-filters');if(!box)return;
    box.replaceChildren();box.hidden=!edits.length||!!memberReview;
    if(box.hidden)return;
    for(const [key,n] of [['전체',edits.length],...categoryCounts()]){
      if(!n)continue;
      const b=elem('button',key+' '+n);b.type='button';
      b.setAttribute('aria-pressed',String(categoryFilter===key));
      b.addEventListener('click',()=>{
        categoryFilter=key;
        for(const button of box.children)button.setAttribute('aria-pressed',String(button===b));
        list();
      });
      box.append(b);
    }
  }
  function showExecution(data){
    const stats=data.neural_execution;
    const models=Array.isArray(stats?.models_invoked)?stats.models_invoked:null;
    const version=typeof data.version==='string'? 'HWT '+data.version:'HWT';
    const header=elem('div', '', 'execution-summary');
    header.append(elem('strong',version),elem('span','호출 모델 '+(models?models.length+'개':'정보 없음')),
      elem('span','파라미터 '+count(stats?.parameters_invoked)));
    const details=elem('details','');
    details.append(elem('summary','모델별 실행 내역'));
    const coverage=stats?.coverage;
    // Keep aggregate candidate diagnostics on the model information page.
    coverageDetails=null;
    if(memberR56 && data.engine==='rank56'){
      // Keep document diagnostics in the existing execution details. Never
      // inject unapproved audit previews or alternatives into the editor.
      const a=data.audit56, s=data.analysis;
      coverageDetails=elem('div','');
      coverageDetails.append(
        elem('p','분석 문장 '+count(a.rows.length)+'개 · 검출 '+count(s.detected)+'개 · 변경 '+count(s.changed)+'개'),
        elem('p','문장 후보 '+count(s.candidates)+'개 · '+(s.heldCandidates==null?'보류 문장 '+count(s.held):'보류 후보 '+count(s.heldCandidates))+'개 · 재교정 통과 '+count(s.retry)+'개'),
        elem('p','R56 신규 검출 '+count(a.detected56.length)+'개 · 신규 생성 '+count(a.generated56)+'개 · 선정 후보 '+count(a.previewIds.length)+'개'));
      if(a.warnings56.length)coverageDetails.append(elem('p','확인이 필요한 문장 번호 '+a.warnings56.join(', ')));
    }else if(coverage){
      coverageDetails=elem('div','');
      showCoverage(stats,coverageDetails);
    }
    if(models?.length){
      const rows=elem('ul','');
      for(const model of models){
        const row=elem('li','');
        if(coverageDetails&&['correction_candidates','particle_candidates'].includes(model.role)){
          coverageDetails.append(elem('p',model.model_id+' · 후보 '+count(model.candidates)+'개'));
        }
        row.append(elem('b',model.model_id),elem('span','호출 '+count(model.calls)+'회 · 파라미터 '+count(model.parameters)));
        rows.append(row);
      }
      details.append(rows);
    }else{
      details.append(elem('p',models?'이번 교정에서 호출된 신경망 모델이 없습니다.':'실행 내역을 제공받지 못했습니다.'));
    }
    details.append(elem('p','파라미터는 이번 교정에 참여한 모델의 구성 파라미터 합계입니다. 같은 모델을 여러 번 호출해도 한 번만 계산합니다.'));
    execution.replaceChildren(header);
    resultSummary=elem('p','','execution-coverage');
    resultSummary.setAttribute('aria-live','polite');
    execution.append(resultSummary);
    execution.append(details);
    if(limited)execution.prepend(elem('p','일부 신경망 모델을 불러오지 못했습니다. 실행된 결과만 표시합니다.','execution-warning'));
    execution.hidden=false;
  }
  let original=null, edits=[], applied=false, output='', defaults=[], modified=false, sampleDraft=null;
  // A cleared comparison is still a workspace, even when it has no result to display.
  let inPlace=false;
  function elem(tag, text, cls) {
    const n=document.createElement(tag); n.textContent=text; if(cls)n.className=cls; return n;
  }
  function status(text){$('status').textContent=text;}
  // Keep document-specific terms for restored work, without a separate editor field.
  let restoredTerms=[];
  const currentGenre=()=>$('genre').value;
  function terms(){
    return sampleDraft ? [] : [...new Set([...defaults,...restoredTerms].filter(t=>src.value.includes(t)))];
  }
  const connectingR56=()=>memberR56==='starting'&&!sampleDraft;
  const lengthWarning=()=>'최대 '+count(characterLimit())+'자까지 교정할 수 있습니다. 문서를 나누어 입력해 주세요.';
  let limitAlertShown=false;
  function validation(length=Array.from(src.value).length){
    if(memberR56==='unavailable' && !sampleDraft)
      return '회원 교정 서버에 연결되지 않았어요. 원문을 전송하지 않았습니다. 연결을 확인한 뒤 다시 열어 주세요.';
    if(length>characterLimit())return lengthWarning();
    const p=terms();
    if(p.length>100)return '보호할 표현은 최대 100개까지 입력해 주세요.';
    return '';
  }
  function decisions(){
    const choices=memberReview?.choices;
    return choices?.length?[...edits,...choices].sort((a,b)=>a.start-b.start):edits;
  }
  function buttons(){
    const connecting=connectingR56();
    const length=Array.from(src.value).length;
    if(length<=characterLimit())limitAlertShown=false;
    const rows=decisions(),error=connecting?'':validation(length),selected=rows.filter(e=>e.on).length;
    $('input-error').textContent=error; src.setAttribute('aria-invalid',String(!!error));
    const limit=count(characterLimit());
    $('count').textContent=count(length)+' / '+limit+'자';
    const fileLimit=$('file-char-limit');
    if(fileLimit && fileLimit.textContent!==limit)fileLimit.textContent=limit;
    execution.setAttribute('aria-busy',String(!!pending));
    const member=!!window.HWTPortal?.canReview();
    localR56?.update(edits,applied);
    memberReview?.update(applied);
    const locked=!member||!!sampleDraft;
    if(src.readOnly!==locked)src.readOnly=locked;
    if($('upload').disabled!==locked)$('upload').disabled=locked;
    $('review').disabled=connecting||!!pending||original!==null||((member||memberR56)&&!!error);
    const composing=inPlace&&original===null&&member&&!sampleDraft;
    $('step-input').classList.toggle('in-place',composing);
    $('review').textContent=pending?'분석 중…':composing?'교정하기':'기본 교정 →';
    $('review').setAttribute('aria-label',composing?'교정하기':'기본 교정');
    $('accept').textContent=memberReview?(applied?'적용 완료':'선택 적용'):'교정하기';
    $('accept').disabled=composing ? $('review').disabled :
      original===null||applied||(memberReview?!selected:!edits.length)||(!usesR56()&&inPlace&&selected===edits.length);
    if(resultSummary){
      const counts=categoryCounts();
      if(memberReview?.choices.length)counts.push(['뜻 확인',memberReview.choices.length]);
      resultSummary.textContent=applied
        ?'교정 제안 '+rows.length+'개 · 변경 '+selected+'개 · 원본 유지 '+(rows.length-selected)+'개'
        :['교정 제안 '+rows.length+'개',...counts.filter(([,n])=>n).map(([name,n])=>name+' '+n+'개')].join(' · ');
    }
    $('preview-heading').textContent=applied?'교정 결과':'교정 미리보기';
    $('clear').disabled=locked||!!pending||src.value.length===0;
    $('copy').disabled=original===null||!!sampleDraft||!!pending;
    $('view-result').hidden=!applied||!!sampleDraft;
    $('total').textContent=String(rows.length);
    $('badge').textContent=pending?'분석 중':original===null?'교정 전':sampleDraft?(applied?edits.length+'건 반영':'교정 제안 '+edits.length+'건'):applied?'적용 완료':limited?'일부 완료 · 제안 '+edits.length+'개':edits.length?'교정 완료 · 제안 '+edits.length+'개':'교정 완료 · 제안 없음';
    if(memberReview && !applied){
      if(!selected && memberReview.choices.length)$('badge').textContent='뜻 확인 '+memberReview.choices.length+'개';
      else if(rows.length)$('badge').textContent=selected+' / '+rows.length+'개 반영';
    }
    if(memberReview && coverageDetails){
      const changed=new Set(rows.filter(e=>e.on).flatMap(e=>Array.from({length:e.last-e.n+1},(_,i)=>e.n+i)));
      const header=coverageDetails.firstElementChild;
      header.textContent=header.textContent.replace(/변경 [\d,]+개/u,'변경 '+changed.size+'개');
    }
    for(const name of ['input','review','apply']){
      const current=name===(original===null?'input':applied?'apply':'review'), el=$('step-'+name);
      el.classList.toggle('current',current);
      if(current)el.setAttribute('aria-current','step');else el.removeAttribute('aria-current');
    }
  }
  function insight(state){window.dispatchEvent(new CustomEvent('hwt-insights',{detail:{state}}));}
  function reset(message,keepPanels=false){
    localR56?.clear();
    memberReview?.clear();
    memberReview=null;
    inPlace=keepPanels;
    categoryFilter='전체';
    const filters=$('review-filters');
    if(filters){filters.hidden=true;filters.replaceChildren();}
    cancelReview();
    limited=false;
    resultSummary=null;coverageDetails=null;execution.hidden=true;execution.replaceChildren();
    original=null;edits=[];applied=false;output='';
    preview.className='preview empty';preview.textContent='';
    if(changedKey)changedKey.hidden=false;
    if(pendingKey)pendingKey.hidden=true;
    $('list').replaceChildren(elem('p','아직 교정 제안이 없습니다.','empty-list'));
    buttons();status(message||'원문을 입력하거나 기기에서 파일을 열어 주세요.');insight('idle');
  }
  function paint(){
    let pos=0;preview.replaceChildren();preview.className='preview';
    for(const e of decisions()){
      if(!e.on && (applied || !memberReview?.needsCheck(e)))continue;
      preview.append(document.createTextNode(original.slice(pos,e.start)));
      if(memberReview)memberReview.appendPreview(preview,e);
      else preview.append(elem('u',e.to));
      pos=e.end;
    }
    preview.append(document.createTextNode(original.slice(pos)));
    if(memberReview && pendingKey){
      changedKey.hidden=!preview.querySelector('u');
      pendingKey.hidden=!preview.querySelector('.pending-meaning');
    }
    buttons();
  }
  function explain(reason){
    const labels={
      'verifier:unlicensed_replace':'표현을 바꿀 근거가 충분하지 않습니다.',
      'verifier:unlicensed_delete':'글자를 빼도 되는지 확인할 수 없습니다.',
      'verifier:unlicensed_insert':'글자를 더해도 되는지 확인할 수 없습니다.',
      'verifier:particle_only':'조사 외의 표현까지 바뀝니다.',
      'verifier:length_change':'원문과 길이 차이가 큽니다.',
      'verifier:quoted_text':'인용한 내용은 원문을 유지합니다.',
      semantic_change:'문장의 의미가 달라질 수 있습니다.',model_error:'안전 검사를 마치지 못했습니다.',
      conflicting_span:'다른 제안과 수정 위치가 겹칩니다.',overlaps_rule_edit:'기본 교정과 수정 위치가 겹칩니다.',
      candidate_length:'교정할 수 있는 길이를 벗어납니다.',word_boundary:'단어의 일부만 바뀔 수 있습니다.',
      span_split:'정확한 수정 위치를 구분하기 어렵습니다.',engine_unit_checks:'문장 안의 사실이나 구조가 달라질 수 있습니다.',
      document_checks:'다른 수정과 함께 적용하면 내용이 달라질 수 있습니다.'
    };
    return Object.hasOwn(labels,reason)?labels[reason]:'원문을 유지하는 편이 안전합니다.';
  }
  function list(){
    const box=$('list');box.replaceChildren();
    // A paragraph is one validated decision. Never expose individual edits
    // from that proposal, even while its stylesheet is still loading.
    if(memberReview)return;
    if(!edits.length){
      const message=usesR56()?'검증을 통과한 교정 제안이 없습니다.':'이번 문서에는 문체·띄어쓰기 제안이 없습니다.';
      box.append(elem('p',message,'empty-list'));
    }
    for(const [i,e] of edits.entries()){
      if(categoryFilter!=='전체'&&categoryFilter!==e.category)continue;
      const row=elem(sampleDraft||applied?'article':'div','','edit-card'), meta=elem('div','','choice-meta');
      const num=i+1;
      row.setAttribute('aria-label',num+'번째 교정 제안');
      meta.append(elem('span',String(num).padStart(2,'0'),'choice-index'),elem('span',e.category,'choice-type'));
      const diff=elem('div','','choice-diff');
      const before=elem('span',e.from,'choice-before'), after=elem('strong',e.to||'삭제','choice-after');
      diff.append(before,elem('span','→','choice-arrow'),after);
      const note=elem('p',e.kind,'choice-note');
      const body=elem('div','','choice-text');
      body.append(diff,note);
      if(sampleDraft){
        row.setAttribute('data-decision','change');
        row.append(meta,body);box.append(row);
        continue;
      }
      const sync=()=>{
        row.setAttribute('data-decision',e.on?'change':'keep');
        if(!applied)row.setAttribute('aria-checked',String(e.on));
      };
      if(!applied){
        row.setAttribute('role','checkbox');
        row.tabIndex=0;
        row.setAttribute('aria-label',num+'번째 '+e.category+' 제안, '+e.from+' → '+after.textContent+' · '+e.kind);
        const toggle=()=>{
          if(applied||original===null||!edits.includes(e))return;
          e.on=!e.on;sync();paint();
          status(num+'번째 제안 · '+(e.on?'미리보기에 반영했습니다.':'원본으로 되돌렸습니다.'));
        };
        row.addEventListener('click',toggle);
        row.addEventListener('keydown',event=>{
          if((event.key===' '||event.key==='Enter')&&!event.repeat){event.preventDefault();toggle();}
        });
      }
      if(e.sources.length)body.append(elem('p',e.sources.join(' · '),'choice-source'));
      row.append(meta,body);sync();box.append(row);
    }
  }
  // Only an explicit walkthrough uses these fixed examples. A pasted copy is a normal document.
  const sample='저는 보고서를 작성할때 관련 자료 를 면밀히 검토하며 실무 경험을 축적했습니다.';
  const sampleEdits=[
    ['실무 경험을 축적했습니다','실무 경험을 쌓았습니다','style','경험에 자연스럽게 어울리는 동사로 바꿨어요.'],
    ['작성할때','작성할 때','spacing','시간을 나타내는 ‘때’는 앞말과 띄어 써요.'],
    ['자료 를','자료를','spacing','조사 ‘를’은 앞의 명사에 붙여 써요.'],
    ['면밀히 검토하며','꼼꼼히 살펴보며','style','딱딱한 표현을 일상에서 쓰는 말로 바꿨어요.']
  ].map(([from,replacement,edit_type,reason])=>{
    const start=sample.indexOf(from);
    return {start,end:start+from.length,original:from,replacement,edit_type,reason,proposal_sources:['샘플']};
  });
  function finishSample(){
    if(!sampleDraft)return;
    src.value=sampleDraft.text;
    $('genre').value=sampleDraft.genre;
    sampleDraft=null;
    $('editor-view').classList.remove('is-sample');
    reset();
  }
  function reviewSample(){
    if(src.value!==sample){finishSample();return;}
    const controller=new AbortController();
    pending=controller;
    buttons();
    const timer=setTimeout(()=>{
      if(pending!==controller)return;
      pending=null;
      if(src.value!==sample){finishSample();return;}
      original=sample;
      edits=reviewEdits({original,edits:sampleEdits},original);
      list();paint();
      status(categoryCounts().map(([name,n])=>name+' '+n+'건').join(' · '));
    },1500);
    controller.signal.addEventListener('abort',()=>clearTimeout(timer));
  }
  function requestReview(){
    if(pending||original!==null||connectingR56())return;
    if(sampleDraft){reviewSample();return;}
    if(!window.HWTPortal?.requireReviewLogin()||validation())return;
    if(!src.value.trim()){
      if(inPlace)document.querySelector('[data-view="source"]')?.click();
      $('input-error').textContent=inPlace?'교정할 글을 입력해 주세요.':'교정할 글을 입력하거나 파일을 열어 주세요.';
      src.focus();return;
    }
    const text=src.value, genre=currentGenre(), required=terms(), user=window.HWTAuth?.user;
    window.HWTPortal.confirmReview(()=>{
      if(pending||!window.HWTPortal.canReview()||user!==window.HWTAuth?.user||src.value!==text||
         genre!==currentGenre()||JSON.stringify(terms())!==JSON.stringify(required))return;
      runReview(text,genre,required,user);
    });
  }
  $('review').addEventListener('click',requestReview);
  window.addEventListener('pagehide',()=>{if(pending)reset(undefined,inPlace);});
  window.addEventListener('pageshow',buttons);

  // Earlier HWT style rules supply a rule ID without an edit_type. Keep that
  // vocabulary explicit so an unknown type never becomes a style suggestion.
  const styleRules=new Set([
    'direct_predicate','direct_implementation','conclude','direction','importance','importance_end',
    'collaboration','review_connective','analyze_connective','consider_connective','acquired',
    'accumulated','business_result','requirements','continuous','design_operate','repeat',
    'future_share','deliver','notify','review_sequence','experience','goal','direct_role',
    'cooperation','review_result','experience_based','planning_stage','request_delivery',
    'sharing','keep','reviewing','review_frame','nominal_frame'
  ]);
  function reviewCategory(edit){
    if(usesR56()&&edit.edit_type==='spelling')return '맞춤법';
    if(edit.edit_type==='style')return '문체';
    if(edit.edit_type==='spacing')return '띄어쓰기';
    if(edit.edit_type!=null)return null;
    if(typeof edit.rule==='string'&&edit.rule.startsWith('spacing_'))return '띄어쓰기';
    return styleRules.has(edit.rule)?'문체':null;
  }
  function reviewEdits(data,text){
    if(data.original!==text||!Array.isArray(data.edits)||data.status==='rolled_back')throw Error();
    // Only approved edits can enter the preview, counters, choices and output.
    // Ignore review_candidates even when individual selection was permitted.
    const offsets=[0], occupied=new Uint8Array(text.length);
    for(const char of text)offsets.push(offsets.at(-1)+char.length);
    const rows=[], index=new Map();
    const sourceLabel=s=>s==='context_rule'?'문맥 규칙':s==='style_rule'?'문체 규칙':s;
    for(const e of data.edits){
      const category=reviewCategory(e);
      if(!category)continue;
      if(!Number.isInteger(e.start)||!Number.isInteger(e.end)||e.start<0||
         e.end<=e.start||e.end>=offsets.length||typeof e.replacement!=='string')throw Error();
      const start=offsets[e.start],end=offsets[e.end];
      if(text.slice(start,end)!==e.original)throw Error();
      const sources=e.proposal_sources||e.models||[];
      const names=Array.isArray(sources)?sources.filter(s=>typeof s==='string').map(sourceLabel):[];
      if(usesR56()&&e.n)names.push(e.n+'번 문장 · R56');
      if(!names.length)names.push('기본 교정');
      const k=JSON.stringify([start,end,e.replacement]);
      if(index.has(k)){
        const existing=index.get(k);
        existing.sources=[...new Set([...existing.sources,...names])];continue;
      }
      if(occupied.subarray(start,end).some(Boolean))throw Error();
      occupied.fill(1,start,end);
      const row={start,end,from:e.original,to:e.replacement,kind:e.reason||category+' 제안',
        category,sources:[...new Set(names)],on:true,n:e.n,last:e.last};
      rows.push(row);index.set(k,row);
    }
    return rows.sort((a,b)=>a.start-b.start||a.end-b.end);
  }
  async function runReview(text,genre,required,user){
    // Blog is an editor label. Use the existing general-purpose review profile on the wire.
    const reviewGenre=genre==='blog'?'general':(usesR56()&&genre==='cv'?'resume':genre);
    reset('분석 중입니다. 입력을 변경하면 결과가 취소됩니다.',inPlace);
    preview.textContent='분석 중입니다. 잠시 기다려 주세요.';
    const controller=new AbortController();
    pending=controller;
    buttons();
    const timer=setTimeout(()=>{
      if(pending!==controller)return;
      reset('교정 응답 시간이 초과되었습니다. 입력한 원문은 그대로입니다.',inPlace);
      $('badge').textContent='교정 실패';
    },45000);
    try{
      if(localR56&&(!window.HWTAuth?.localDemo||user))throw Error();
      if(memberR56&&(memberR56!=='rank56'||!user||window.HWTAuth.localDemo))throw Error();
      // Load both modules before a paid request. Only presentation is shared
      // with the sample. Member validation and plan selection stay independent.
      const [validator,renderer]=memberR56?await Promise.all([
        import('./r56-editor.mjs'),import('./sample/r56-editor.mjs')
      ]):[localR56];
      const headers={'Content-Type':'application/json','X-AI-Consent':'review-once-v1'};
      if(user)headers.Authorization='Bearer '+await user.getIdToken();
      if(memberR56)headers['Idempotency-Key']=crypto.randomUUID();
      if(pending!==controller||controller.signal.aborted||user!==window.HWTAuth?.user||src.value!==text)throw Error();
      const response=await fetch(usesR56()?'/api/rank56':'/api/ai-review',{method:'POST',headers,credentials:'omit',redirect:'error',
        cache:'no-store',referrerPolicy:'no-referrer',signal:controller.signal,body:JSON.stringify({text,genre:reviewGenre,required})});
      if(!response.ok)throw Object.assign(Error(),{status:response.status});
      const data=await response.json();
      if(pending!==controller||controller.signal.aborted||src.value!==text||user!==window.HWTAuth?.user)throw Error();
      const reviewed=reviewEdits(data,text);
      validator?.validate(data,reviewed,text,required);
      edits=reviewed;
      original=text;
      limited=data.warnings?.some(w=>String(w).startsWith('neural_stage_unavailable'));
      if(validator){
        const plans=validator.reviewPlans(data,reviewed,required,plan=>reviewEdits(plan,text));
        const paragraphs=plans[0]?.edits;
        const select=(next,message)=>{
          if(applied || pending || original!==text || src.value!==text || user!==window.HWTAuth?.user)return;
          if(edits!==next){
            categoryFilter='전체';
            edits=next;
            filters();list();
          }
          paint();status(message);
        };
        if(localR56){
          if(paragraphs)edits=paragraphs;
          coverageDetails=localR56.render(data,reviewed,paragraphs,select);
          execution.replaceChildren(coverageDetails.cloneNode(true));
          execution.hidden=false;
        }else{
          showExecution(data);
          memberReview=renderer.memberReview(data,reviewed,plans,required,select,
            {preferBasic:!validator.recommendedRewrite(data)});
          coverageDetails.append(memberReview.report);
          edits=memberReview.selectedEdits;
        }
      }else showExecution(data);
      filters();
      pending=null;
      list();paint();
      window.HWTPortal?.recordReview({characters:Array.from(text).length,genre,suggestions:edits.length});
      const summary=edits.length?'교정 제안 '+edits.length+'개를 미리보기에 반영했습니다. 제안을 누르면 해당 부분을 원문으로 되돌릴 수 있어요.':'문체·띄어쓰기 제안이 없습니다.';
      if(memberReview){
        status(edits.length||memberReview.choices.length?'제안을 선택한 뒤 아래에서 교정 미리보기를 확인하세요.':'교정을 마쳤어요. 원문을 유지했어요.');
      }else status(localR56?localR56.status(edits):((limited?'일부 모델만 실행되었습니다. ':'기본 교정 완료 · ')+summary));
      insight('reviewed');
    }catch(error){
      if(pending!==controller)return;
      reset(error.status===429?(localR56?'다른 로컬 교정이 진행 중입니다. 잠시 후 다시 시도해 주세요.':'요청 한도를 확인하고 잠시 후 다시 시도해 주세요.'):
        error.status===401?'로그인 상태를 확인해 주세요.':
        '교정을 완료하지 못했습니다. 원문은 그대로입니다. 잠시 후 다시 시도해 주세요.',inPlace);
      $('badge').textContent='교정 실패';
    }finally{clearTimeout(timer);}
  }
  $('accept').addEventListener('click',()=>{
    if(inPlace&&original===null){requestReview();return;}
    const rows=decisions();
    if(original===null||src.value!==original||applied||!rows.length)return;
    categoryFilter='전체';
    if(!sampleDraft)filters();
    let pos=0;const parts=[];
    for(const e of rows.filter(e=>e.on)){parts.push(original.slice(pos,e.start),e.to);pos=e.end;}
    output=parts.join('')+original.slice(pos);
    applied=true;
    if(sampleDraft){
      preview.textContent=output;
      buttons();
      status('문체와 띄어쓰기 제안 '+edits.length+'건을 모두 반영했어요.');
      return;
    }
    list();paint();
    status('변경 '+rows.filter(e=>e.on).length+'개 · 원본 유지 '+rows.filter(e=>!e.on).length+'개 · 이 브라우저에서 적용했습니다.');insight('confirmed');
  });
  $('copy').addEventListener('click',async()=>{
    if(original===null||pending||sampleDraft||src.value!==original)return;
    const current=edits, text=preview.textContent;
    try{
      await navigator.clipboard.writeText(text);
      if(current===edits)status('미리보기의 글을 복사했습니다.');
    }catch{
      if(current===edits)status('복사 권한이 없습니다. 미리보기의 문장을 선택해 복사해 주세요.');
    }
  });
  const fileNote=$('file-status'), initialNote=fileNote?.textContent;
  function clearDraft(){
    if(sampleDraft){finishSample();return;}
    src.value='';restoredTerms=[];
    if(fileNote)fileNote.textContent=initialNote;
    reset('원문과 교정 결과를 초기화했습니다.',original!==null||inPlace);
    src.focus({preventScroll:true});
  }
  $('clear').addEventListener('click',clearDraft);
  $('example').addEventListener('click',()=>{
    if(pending||$('pick').disabled||window.HWTPortal?.canReview())return;
    location.assign('/sample/');
  });
  function returnToDraft(){
    finishSample();
    requestAnimationFrame(()=>{
      if($('editor-view').hidden||sampleDraft)return;
      src.focus({preventScroll:true});
      src.scrollIntoView?.({block:'nearest'});
    });
  }
  $('sample-cancel').addEventListener('click',returnToDraft);
  $('sample-back').addEventListener('click',()=>{
    if(!sampleDraft){
      if(original===null&&!inPlace)return;
      reset();
      returnToDraft();
      window.scrollTo?.({top:0,behavior:'instant'});
      return;
    }
    if(original!==sample)return;
    if(window.HWTPortal?.canReview()){returnToDraft();return;}
    finishSample();
    $('account-link').focus({preventScroll:true});
    location.hash='login';
  });
  $('jump-suggestions').addEventListener('click',()=>$('suggestions-heading').focus());
  function changed(){
    if(sampleDraft){finishSample();return;}
    modified=true;
    const keepPanels=original!==null||inPlace;
    reset(keepPanels?'입력한 글을 교정할 수 있습니다.':'입력이 바뀌었습니다. 기본 교정을 다시 실행해 주세요.',keepPanels);
  }
  // A dialog restores focus to the editor on close. Only user actions should reopen it.
  function requestInput(event){
    if(sampleDraft||window.HWTPortal?.canReview())return;
    event.preventDefault();
    window.HWTPortal?.requireReviewLogin();
  }
  for(const name of ['click','beforeinput','paste','drop','compositionstart']){
    src.addEventListener(name,requestInput);
  }
  src.addEventListener('keydown',event=>{
    const key=event.key;
    const typing=key.length===1&&!event.ctrlKey&&!event.metaKey&&!event.altKey;
    const paste=((event.ctrlKey||event.metaKey)&&key.toLowerCase()==='v')||(event.shiftKey&&key==='Insert');
    if(typing||paste||key==='Enter'||key==='Process')requestInput(event);
  });
  // Wait for the IME to commit a syllable before interrupting the user.
  function warnIfTooLong(event){
    if(event.isComposing||src.readOnly||limitAlertShown||Array.from(src.value).length<=characterLimit())return;
    limitAlertShown=true;
    window.alert(lengthWarning());
  }
  src.addEventListener('input',changed);
  src.addEventListener('input',warnIfTooLong);
  src.addEventListener('compositionend',warnIfTooLong);
  $('genre').addEventListener('change',changed);
  function selectGenre(value){
    const field=$('genre');
    field.value=memberR56==='rank56'&&value==='resume'?'cv':value||'general';
    if(!field.value)field.value='general';
  }
  window.HWTEditor=Object.freeze({
    get localR56(){return !!localR56;},
    get usesR56(){return usesR56();},
    get characterLimit(){return characterLimit();},
    modelCoverage(){return coverageDetails?.cloneNode(true);},
    refreshAccess(){
      if(sampleDraft){
        if(window.HWTPortal?.canReview())finishSample();
        return;
      }
      if(pending)reset('로그인 상태가 바뀌어 교정을 취소했습니다.');
      else{cancelReview();buttons();}
    },
    preferences(p,apply){if(!apply&&(modified||src.value))return;finishSample();defaults=p.protected_terms||[];selectGenre(p.default_genre);reset();},
    load(doc){finishSample();modified=true;src.value=doc.original;selectGenre(doc.genre);restoredTerms=doc.required||[];reset();location.hash='editor';src.focus();},
    clear(){
      finishSample();modified=false;defaults=[];src.value='';restoredTerms=[];$('genre').value='general';
      if(fileNote)fileNote.textContent=initialNote;
      reset();
    }
  });
  reset();
  function enableRank56(){
    memberR56='rank56';
    if(!$('genre').querySelector('option[value="academic"]'))$('genre').add(new Option('논문','academic'));
    const view=$('editor-view');
    view.classList.add('r56-ready');
    view.querySelector('.desk-compose-title').textContent='문장 교정 · 문단 재작성';
    view.querySelector('.desk-review-title').textContent='문단별 교정 제안을 확인해 주세요';
    view.querySelector('.desk-no-edits').textContent='교정 결과를 확인해 보세요';
    view.querySelector('#guide p').textContent='문단별로 원문과 교정 제안을 비교하고, 뜻이 달라질 수 있는 표현은 직접 선택해 주세요. ‘선택 적용’으로 확정한 뒤 ‘복사하기’로 결과를 복사하세요.';
    if(!categories.includes('맞춤법'))categories.unshift('맞춤법');
    buttons();
  }
  // Account readiness and R56 readiness are independent in Hosting. A cold
  // worker must not delay sign-in or allow a document to reach the old API.
  async function checkHostedReview(){
    memberR56='starting';
    buttons();
    try{
      const res=await fetch('/api/rank56/health',{credentials:'omit',redirect:'error',cache:'no-store',
        referrerPolicy:'no-referrer',signal:AbortSignal.timeout(45000)});
      const data=res.ok&&await res.json();
      if(memberR56!=='starting')return;
      if(data?.status==='ok'&&data.review_engine==='rank56'&&data.phase===10)return enableRank56();
    }catch{ /* Do not send a document to probe a failed service. */ }
    if(memberR56==='starting'){memberR56='unavailable';buttons();}
  }
  // This bodyless health request also initializes sign-in and optional non-document analytics.
  window.readServiceHealth=async()=>{
    let data;
    try{
      const res=await fetch('/api/health',{method:'GET',credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',signal:AbortSignal.timeout(15000)});
      if(res.ok)data=await res.json();
    }catch{ /* Authentication can retry a failed status check. */ }
    if(data?.status!=='ok'){
      if(!localR56){memberR56='unavailable';buttons();}
      return null;
    }
    // A member gateway must explicitly identify its endpoint. A failed R56
    // request never retries against the old engine.
    if(data.accounts==='firebase' && data.mode==='hosted_demo' && data.review_engine===undefined){
      if(!usesR56()&&!hostedCheck)hostedCheck=checkHostedReview().finally(()=>{hostedCheck=null;});
      return data;
    }
    if(data.accounts==='firebase' && data.review_engine!=='rank56'){
      memberR56=data.review_engine==='legacy' && !usesR56()?false:'unavailable';
      buttons();
      return data;
    }
    if(!usesR56() && data.review_engine==='rank56'){
      if(data.accounts==='firebase'){
        enableRank56();
        return data;
      }else if(data.mode==='local_demo' && data.accounts==='off' && location.hostname==='127.0.0.1'){
        const module=await import('./r56-editor.mjs');
        if(usesR56())return data;
        localR56=module.mount();
      }else return null;
      if(!categories.includes('맞춤법'))categories.unshift('맞춤법');
      buttons();
    }
    return data;
  };
  window.HWTServiceHealth=window.readServiceHealth().catch(()=>null);
})();
