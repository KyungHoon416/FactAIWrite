// Guest walkthrough restored from Hosting 4b7348f8d7c05632. No member API calls.
(() => {
  'use strict';
  const $ = id => document.getElementById(id), src = $('source'), preview = $('preview');
  const execution=$('execution');
  let localR56=null, memberR56=false, memberReview=null, hostedCheck=null;
  const usesR56=()=>!!localR56||memberR56==='rank56';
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
    box.replaceChildren();box.hidden=!edits.length||!!memberReview||!!localR56;
    if(box.hidden)return;
    for(const [key,n] of [['전체',edits.length],...categoryCounts()]){
      if(!n)continue;
      const b=elem('button',key+' '+n);b.type='button';
      if(key==='전체')b.id='review-all';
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
  function validation(){
    if(memberR56==='starting' && !sampleDraft)return 'R56 교정 서버에 연결하고 있습니다.';
    if(memberR56==='unavailable' && !sampleDraft)
      return '회원 교정 서버에 연결되지 않았어요. 원문을 전송하지 않았습니다. 연결을 확인한 뒤 다시 열어 주세요.';
    if(Array.from(src.value).length>(usesR56()?1000:20000))return usesR56()?
      'R56은 한 번에 1,000자까지 교정할 수 있습니다. 문서를 나눠 주세요.':'한 번에 20,000자까지 교정할 수 있습니다.';
    const p=terms();
    if(p.length>100)return '보호할 표현은 최대 100개까지 입력해 주세요.';
    return '';
  }
  function decisions(){
    const choices=memberReview?.choices;
    return choices?.length?[...edits,...choices].sort((a,b)=>a.start-b.start):edits;
  }
  function buttons(){
    const rows=decisions(),error=validation(),selected=rows.filter(e=>e.on).length;
    $('input-error').textContent=error; src.setAttribute('aria-invalid',String(!!error));
    $('count').textContent=(sampleDraft?'샘플 · ':'')+Array.from(src.value).length.toLocaleString('ko-KR')+(sampleDraft?'자':usesR56()||memberR56?' / 1,000자':' / 20,000자');
    execution.setAttribute('aria-busy',String(!!pending));
    const member=!!window.HWTPortal?.canReview();
    localR56?.update(edits,applied);
    memberReview?.update(applied);
    const locked=!member||!!sampleDraft;
    for(const el of [src,$('pick'),$('review')]){
      if(member||sampleDraft)el.removeAttribute('aria-haspopup');
      else el.setAttribute('aria-haspopup','dialog');
    }
    if(src.readOnly!==locked)src.readOnly=locked;
    if($('upload').disabled!==locked)$('upload').disabled=locked;
    $('review').disabled=!!pending||original!==null||((member||memberR56)&&!!error);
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
    $('preview-heading').textContent=applied?'교정 결과':'교정하기';
    $('clear').disabled=locked||!!pending||src.value.length===0;
    $('copy').disabled=original===null||!!pending;
    $('view-result').hidden=!applied||!!sampleDraft;
    $('total').textContent=String(rows.length);
    $('badge').textContent=pending?'분석 중':original===null?'교정 전':applied?'적용 완료':limited?'일부 완료 · 제안 '+edits.length+'개':edits.length?'교정 완료 · 제안 '+edits.length+'개':'교정 완료 · 제안 없음';
    if(memberReview && !applied){
      $('badge').textContent=selected?selected+'건 선택':'원문 유지';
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
    $('input-hint').querySelector('.underline-key').hidden=false;
    $('input-hint').querySelector('.pending-key').hidden=true;
    $('list').replaceChildren(elem('p','아직 교정 제안이 없습니다.','empty-list'));
    buttons();status(message||'원문을 입력하거나 기기에서 파일을 열어 주세요.');insight('idle');
  }
  function paint(){
    let pos=0;preview.replaceChildren();preview.className='preview';
    for(const e of decisions()){
      if(!e.on && (applied || !memberReview?.needsCheck(e)))continue;
      preview.append(original.slice(pos,e.start));
      if(memberReview)memberReview.appendPreview(preview,e);
      else preview.append(elem('u',e.to));
      pos=e.end;
    }
    preview.append(original.slice(pos));
    $('input-hint').querySelector('.underline-key').hidden=!preview.querySelector('u');
    $('input-hint').querySelector('.pending-key').hidden=!preview.querySelector('.pending-meaning');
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
    // R56 renders one decision per paragraph, including basic-only edits.
    if(memberReview || localR56)return;
    if(!edits.length){
      box.append(elem('p','이번 문서에는 문체·띄어쓰기 제안이 없습니다.','empty-list'));
    }
    for(const [i,e] of edits.entries()){
      if(categoryFilter!=='전체' && categoryFilter!==e.category)continue;
      const row=elem(applied?'article':'div','','edit-card'), meta=elem('div','','choice-meta');
      const num=i+1;
      row.setAttribute('aria-label',num+'번째 교정 제안');
      meta.append(elem('span',String(num).padStart(2,'0'),'choice-index'),elem('span',e.category,'choice-type'));
      const diff=elem('div','','choice-diff');
      const before=elem('span',e.from,'choice-before'), after=elem('strong',e.to||'삭제','choice-after');
      diff.append(before,elem('span','→','choice-arrow'),after);
      const note=elem('p',e.kind,'choice-note');
      const body=elem('div','','choice-text');
      body.append(diff,note);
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
          if((event.key===' '||event.key==='Enter')&&!event.repeat){event.preventDefault();row.click();}
        });
      }
      if(e.sources.length&&!sampleDraft)body.append(elem('p',e.sources.join(' · '),'choice-source'));
      row.append(meta,body);sync();box.append(row);
    }
  }
  // Minimal snapshot of runMemberReview({genre:'general',required:[],text:sample}).
  // Only the explicit guest walkthrough can use it. Pasted text always goes
  // through the ordinary sign-in, consent and review path.
  const sample='저는 매주 고객의 의견을 정리했습니다. 저는 자주 묻는 질문을 검토하여 안내문을 만들었습니다. 저는 누구나 글을 읽을수 있도록 글자 크기를 키웠습니다. 처음 방문한 고객도 쉽게 이해할 수 있도록 설명과 예시를 추가했습니다.';
  function sampleResponse(){
    const sentence=sample.slice(85);
    const replacement='처음 방문한 고객도 쉽게 이해할 수 있게 설명과 예시를 추가했습니다.';
    const rows=[['주어 반복'],['간결화','주어 반복'],['주어 반복'],['간결화']].map((issues,i)=>({n:i+1,issues}));
    return {
      engine:'rank56',original:sample,
      preview:'저는 매주 고객의 의견을 정리했습니다. 저는 자주 묻는 질문을 검토해 안내문을 만들었습니다. 저는 누구나 글을 읽을 수 있도록 글자 크기를 키웠습니다. '+sentence,
      edits:[
        {n:2,last:2,start:35,end:39,original:'검토하여',replacement:'검토해',edit_type:'style',state:'pass',reason:'‘검토하여’를 짧게 줄인 표현이에요.'},
        {n:3,last:3,start:63,end:70,original:'읽을수 있도록',replacement:'읽을 수 있도록',edit_type:'spacing',state:'pass',reason:'의존 명사 ‘수’는 앞말과 띄어 써요.'}
      ],
      choices:[{n:4,last:4,id:1,rule:'rank56_review',start:85,end:124,sentence,original:sentence,replacement}],
      audit56:{rows},analysis:{rows,detected:rows.filter(row=>row.issues.length).length,
        notes:[{n:4,last:4,id:1,kind:'rank56_review',text:replacement}]}
    };
  }
  function finishSample(){
    if(!sampleDraft)return;
    src.value=sampleDraft.text;
    $('genre').value=sampleDraft.genre;
    sampleDraft=null;
    $('editor-view').classList.remove('is-sample');
    reset();
  }
  // Only the precomputed guest demo pauses for two examples. Members never wait for slides.
  function sampleExamples(signal){
    const skip=$('sample-show-result'), interval=Number($('wait-examples')?.dataset.intervalMs);
    if(!skip || !interval)return;
    return new Promise(resolve=>{
      const timer=setTimeout(finish,2*interval);
      function finish(){
        clearTimeout(timer);
        skip.hidden=true;
        skip.removeEventListener('click',finish);
        signal.removeEventListener('abort',finish);
        resolve();
      }
      skip.hidden=false;
      skip.addEventListener('click',finish);
      signal.addEventListener('abort',finish);
    });
  }
  async function reviewSample(){
    if(src.value!==sample){finishSample();return;}
    const controller=new AbortController();
    pending=controller;
    buttons();
    try{
      const [validator]=await Promise.all([import('./r56-editor.mjs'),sampleExamples(controller.signal)]);
      if(pending!==controller || !sampleDraft)return;
      if(src.value!==sample || window.HWTPortal?.canReview()){finishSample();return;}
      const data=sampleResponse();
      const reviewed=reviewEdits(data,sample);
      validator.validate(data,reviewed,sample,[]);
      original=sample;
      memberReview=validator.memberReview(data,reviewed,[],[],selectionHandler(sample,window.HWTAuth?.user));
      edits=memberReview.selectedEdits;
      pending=null;
      filters();list();paint();
      status('샘플은 미리 분석한 예문이에요. 선택한 표현만 미리보기에 반영돼요.');
    }catch{
      if(!sampleDraft || controller.signal.aborted)return;
      reset('샘플 결과를 불러오지 못했어요. 기본 교정을 다시 눌러 주세요.');
      $('badge').textContent='교정 실패';
    }
  }
  function requestReview(){
    if(pending||original!==null)return;
    if(sampleDraft){reviewSample();return;}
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
  function selectionHandler(text,user){
    return (next,message)=>{
      if(applied || pending || original!==text || src.value!==text || user!==window.HWTAuth?.user)return;
      if(edits!==next){
        categoryFilter='전체';
        edits=next;
        filters();list();
      }
      paint();status(message);
    };
  }
  $('accept').addEventListener('click',()=>{
    if(inPlace&&original===null){requestReview();return;}
    const rows=decisions();
    if(original===null||src.value!==original||applied||!rows.length)return;
    categoryFilter='전체';
    filters();
    let pos=0;const parts=[];
    for(const e of rows.filter(e=>e.on)){parts.push(original.slice(pos,e.start),e.to);pos=e.end;}
    output=parts.join('')+original.slice(pos);
    applied=true;
    list();paint();
    if(sampleDraft){
      status('선택한 제안 '+rows.filter(e=>e.on).length+'건을 샘플에 반영했어요.');
      return;
    }
    status('변경 '+rows.filter(e=>e.on).length+'개 · 원본 유지 '+rows.filter(e=>!e.on).length+'개 · 이 브라우저에서 적용했습니다.');insight('confirmed');
  });
  $('copy').addEventListener('click',async()=>{
    if(original===null||pending||src.value!==original)return;
    const current=edits, text=preview.textContent, sampleResult=!!sampleDraft && applied;
    try{
      await navigator.clipboard.writeText(text);
      if(current!==edits)return;
      status('미리보기의 글을 복사했습니다.');
      if(sampleResult)$('copy').dispatchEvent(new Event('sample-copied'));
    }catch{
      if(current!==edits)return;
      status('복사 권한이 없습니다. 미리보기의 문장을 선택해 복사해 주세요.');
      if(sampleResult)$('copy-instruction').textContent='브라우저에서 복사를 허용하고 ‘복사하기’를 다시 눌러 주세요.';
    }
  });
  const fileNote=$('file-note'), initialNote=fileNote?.textContent;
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
    sampleDraft??={text:src.value,genre:$('genre').value};
    $('editor-view').classList.add('is-sample');
    src.value=sample;
    $('sample-length').textContent='샘플 AI 문서 · '+Array.from(sample).length+'자';
    $('genre').value='general';
    reset('샘플을 불러왔습니다. 기본 교정을 실행해 보세요.');
  });

  function leave(){location.replace('/#editor');}
  $('sample-back').addEventListener('click',leave);
  $('sample-cancel').addEventListener('click',leave);
  $('sample-retry').addEventListener('click',()=>{if(applied)$('example').click();});
  $('jump-suggestions').addEventListener('click',()=>$('suggestions-heading').focus());
  memberR56='rank56';
  $('editor-view').classList.add('r56-ready');
  $('editor-view').querySelector('.desk-review-title').textContent='문단별 교정 제안을 확인해 주세요';
  $('example').click();
})();
