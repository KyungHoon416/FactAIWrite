// A signed-in user approves each review. Applying suggestions stays in this tab.
(() => {
  'use strict';
  const $ = id => document.getElementById(id), src = $('source'), preview = $('preview');
  const execution=$('execution');
  let pending=null, limited=false, resultSummary=null;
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
    const totals='후보 '+count(c.candidates)+'개 · 중복 '+count(c.duplicates)+'개 · 개별 점검 '+count(c.rejected)+'개 · 일반 선택 '+count(c.accepted)+'개';
    details.append(elem('p','검사한 문장 '+count(c.units)+'개 · 분석 구간 '+count(c.segments)+'개 · 보호 구간 '+count(c.protected_spans)+'개'));
    details.append(elem('p','추가 검사에서 두 교정 모델과 문맥 규칙이 낸 후보를 함께 검증합니다. 기존 엔진의 제안은 별도로 유지합니다.'));
    if(reasons.size)details.append(elem('p','개별 점검 사유 · '+Array.from(reasons,([k,v])=>k+' '+count(v)+'개').join(' · ')));
    if(c.context_candidates)details.append(elem('p','문맥 규칙에서 낸 후보 '+count(c.context_candidates)+'개가 포함됩니다.'));
    const skipped=(stats.models_not_invoked||[]).filter(m=>m.reason==='no_verified_candidates');
    if(skipped.length)details.append(elem('p','다음 단계로 넘길 후보가 없어 '+skipped.map(m=>m.model_id).join(', ')+' 모델의 호출을 생략했습니다.'));
    details.append(elem('p','추가 검사 · '+totals));
    const unique=c.candidates-c.duplicates;
    if(unique>0)details.append(elem('p','중복을 뺀 추가 검사 후보의 일반 선택 통과율 '+(100*c.accepted/unique).toFixed(1)+'%'));
    if(c.rejected)for(const [k,n] of Object.entries(stats.rejection_counts||{})){
      if(Number.isSafeInteger(n)&&n>0)details.append(elem('p',explain(k)+' '+count(n)+'개'));
    }
  }
  function diagnostics(data){
    const box=$('writing-notes'), info=data.writing_notes;
    if(!box)return;
    box.replaceChildren();box.hidden=!info;
    if(!info)return;
    const details=elem('details',''), label=elem('summary','');
    const n=Object.values(info.counts||{}).reduce((sum,x)=>sum+(Number.isSafeInteger(x)?x:0),0);
    label.append(elem('strong','문서 점검 · '+info.profile),
      elem('span',count(info.paragraphs)+'문단 · '+count(info.units)+'개 구간 · 긴 문장 '+count(info.long_units)+'개'));
    details.append(label,elem('p',info.focus+' · 아래 안내는 교정 제안 수에 포함되지 않습니다.'));
    const offsets=[0];
    for(const ch of original)offsets.push(offsets.at(-1)+ch.length);
    const notes=Array.isArray(info.notes)?info.notes:[];
    if(!notes.length)details.append(elem('p','별도로 확인할 문서 점검 항목이 없습니다.'));
    for(const item of notes){
      if(!Number.isInteger(item.start)||!Number.isInteger(item.end)||item.start<0||item.end>=offsets.length||item.end<=item.start)continue;
      const line=elem('div','','writing-note');
      const at=elem('button','원문 위치','text-button');at.type='button';
      at.setAttribute('aria-label',item.kind+' 원문 위치');
      at.onclick=()=>{src.focus();src.setSelectionRange(offsets[item.start],offsets[item.end]);};
      line.append(elem('strong',item.kind),elem('span',item.message),at);
      details.append(line);
    }
    if(n>notes.length)details.append(elem('p','점검 항목 '+count(n)+'건 중 유형별로 최대 4건씩 표시합니다.'));
    box.append(details);
  }
  let categoryFilter='전체';
  function filters(){
    const box=$('review-filters');if(!box)return;
    box.replaceChildren();box.hidden=!edits.length;
    if(!edits.length)return;
    const amounts=new Map([['전체',edits.length]]);
    for(const e of edits)amounts.set(e.category,(amounts.get(e.category)||0)+1);
    for(const [key,n] of amounts){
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
    if(coverage)showCoverage(stats,details);
    if(models?.length){
      const rows=elem('ul','');
      for(const model of models){
        const row=elem('li','');
        const proposals=coverage&&['correction_candidates','particle_candidates'].includes(model.role)
          ?' · 후보 '+count(model.candidates)+'개':'';
        row.append(elem('b',model.model_id),elem('span','호출 '+count(model.calls)+'회 · 파라미터 '+count(model.parameters)+proposals));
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
  let original=null, edits=[], applied=false, output='', defaults=[], modified=false;
  function elem(tag, text, cls) {
    const n=document.createElement(tag); n.textContent=text; if(cls)n.className=cls; return n;
  }
  function status(text){$('status').textContent=text;}
  function terms(){return [...new Set([...defaults.filter(t=>src.value.includes(t)),...$('required').value.split(/\r?\n/).map(t=>t.trim()).filter(Boolean)])];}
  function validation(){
    if(Array.from(src.value).length>20000)return '한 번에 20,000자까지 교정할 수 있습니다.';
    const p=terms();
    if(p.length>100)return '보호할 표현은 최대 100개까지 입력해 주세요.';
    if(p.some(t=>!src.value.includes(t)))return '보호할 표현이 원문에 없습니다.';
    return '';
  }
  function buttons(){
    const error=validation(), selected=edits.filter(e=>e.on).length;
    $('input-error').textContent=error; src.setAttribute('aria-invalid',String(!!error));
    $('count').textContent=Array.from(src.value).length.toLocaleString('ko-KR')+' / 20,000자';
    const invalid=!src.value.trim()||!!error;
    execution.setAttribute('aria-busy',String(!!pending));
    $('review').disabled=!!pending||(!!window.HWTPortal?.canReview()&&invalid);
    $('review').textContent=pending?'분석 중…':'기본 교정 →';
    $('accept').disabled=original===null||applied||(!selected&&!edits.length);
    const normal=edits.filter(e=>e.mode==='normal').length, manual=edits.filter(e=>e.mode==='individual').length;
    const locked=edits.length-normal-manual;
    $('all').disabled=!normal||applied;
    $('none').disabled=applied||!selected;
    if(resultSummary)resultSummary.textContent=applied
      ?'교정 제안 '+edits.length+'개 · 변경 '+selected+'개 · 원본 유지 '+(edits.length-selected)+'개'
      :'교정 제안 '+edits.length+'개 · 일반 선택 '+normal+'개 · 개별 선택 '+manual+'개 · 확인만 '+locked+'개';
    $('preview-heading').textContent=applied?'교정 결과':'교정 미리보기';
    $('restore-original').disabled=original===null;
    $('copy').disabled=$('save-history').disabled=!applied;
    $('view-result').hidden=!applied;
    $('total').textContent=String(edits.length);
    $('selection-count').textContent=original===null?'선택 대기':selected+(applied?'개 변경':'개 선택')+' · '+(edits.length-selected)+'개 원본 유지';
    if($('decision-bar')){
      $('decision-bar').hidden=applied||!edits.length;
      $('decision-count').textContent=selected+'개 변경 · '+(edits.length-selected)+'개 원본 유지';
    }
    $('badge').textContent=pending?'분석 중':original===null?'교정 전':applied?'적용 완료':limited?'일부 완료 · 제안 '+edits.length+'개':edits.length?'교정 완료 · 제안 '+edits.length+'개':'교정 완료 · 제안 없음';
    for(const name of ['input','review','apply']){
      const current=name===(original===null?'input':applied?'apply':'review'), el=$('step-'+name);
      el.classList.toggle('current',current);
      if(current)el.setAttribute('aria-current','step');else el.removeAttribute('aria-current');
    }
  }
  function insight(state){window.dispatchEvent(new CustomEvent('hwt-insights',{detail:{state}}));}
  function reset(message){
    categoryFilter='전체';
    for(const id of ['writing-notes','review-filters']){
      const box=$(id);if(box){box.hidden=true;box.replaceChildren();}
    }
    cancelReview();
    limited=false;
    resultSummary=null;execution.hidden=true;execution.replaceChildren();
    original=null;edits=[];applied=false;output='';
    preview.className='preview empty';preview.textContent='교정을 실행하면 교정된 표현을 미리 볼 수 있습니다.';
    $('list').replaceChildren(elem('p','아직 교정 제안이 없습니다.','empty-list'));
    buttons();status(message||'원문을 입력하거나 기기에서 파일을 열어 주세요.');insight('idle');
  }
  function paint(){
    let pos=0;preview.replaceChildren();preview.className='preview';
    for(const e of edits.filter(e=>e.on)){
      preview.append(document.createTextNode(original.slice(pos,e.start)),elem('u',e.to));
      pos=e.end;
    }
    preview.append(document.createTextNode(original.slice(pos)));buttons();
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
  const modeText={normal:'일반 선택',individual:'개별 선택',locked:'확인만'};
  function list(){
    const box=$('list');box.replaceChildren();
    if(!edits.length)box.append(elem('p','이번 교정에서 찾은 수정 제안이 없습니다.','empty-list'));
    for(const [i,e] of edits.entries()){
      if(categoryFilter!=='전체'&&categoryFilter!==e.category)continue;
      const row=elem('article','','edit-card'), meta=elem('div','','choice-meta');
      const num=i+1;
      row.setAttribute('aria-label',num+'번째 교정 제안');
      const badge=elem('span',modeText[e.mode],'choice-mode '+e.mode);
      meta.append(elem('span',String(num).padStart(2,'0'),'choice-index'),badge,elem('span',e.category,'choice-type'));
      const locate=elem('button','원문 위치','edit-location text-button');locate.type='button';
      locate.setAttribute('aria-label',num+'번째 제안 원문 위치');
      locate.onclick=()=>{src.focus();src.setSelectionRange(e.start,e.end);};
      meta.append(locate);
      const diff=elem('div','','choice-diff');
      const before=elem('span',e.from,'choice-before'), after=elem('strong',e.to||'삭제','choice-after');
      diff.append(before,elem('span','→','choice-arrow'),after);
      const note=elem('p',e.kind,'choice-note');
      const actions=elem('div','','choice-actions');
      const change=elem('button','변경하기'), keep=elem('button','원본 유지');
      const decision=elem('span','','choice-state');
      change.disabled=applied||e.mode==='locked';keep.disabled=applied||e.mode==='locked';
      const sync=()=>{
        row.setAttribute('data-decision',e.on?'change':'keep');
        change.setAttribute('aria-pressed',String(e.on));keep.setAttribute('aria-pressed',String(!e.on));
        decision.textContent=applied?(e.on?'적용 완료':'원본 유지'):(e.on?'미리보기 반영':e.mode==='locked'?'변경 불가':'');
      };
      for(const [button,on] of [[change,true],[keep,false]]){
        button.type='button';button.setAttribute('aria-label',num+'번째 제안 '+button.textContent);
        button.addEventListener('click',()=>{
          if(applied||e.mode==='locked'||original===null||!edits.includes(e))return;
          e.on=on;sync();paint();
          status(num+'번째 제안 · '+(on?'미리보기에 반영했습니다.':'원본으로 되돌렸습니다.'));
        });
      }
      if(!applied)actions.append(change,keep);
      actions.append(decision);
      const body=elem('div','','choice-text');
      body.append(diff,note);
      if(e.sources.length)body.append(elem('p',e.sources.join(' · '),'choice-source'));
      row.append(meta,body,actions);sync();box.append(row);
    }
  }
  $('review').addEventListener('click',()=>{
    if(pending||!window.HWTPortal?.requireReviewLogin()||!src.value.trim()||validation())return;
    const text=src.value, genre=$('genre').value, required=terms(), user=window.HWTAuth?.user;
    window.HWTPortal.confirmReview(()=>{
      if(pending||!window.HWTPortal.canReview()||user!==window.HWTAuth?.user||src.value!==text||
         genre!==$('genre').value||JSON.stringify(terms())!==JSON.stringify(required))return;
      runReview(text,genre,required,user);
    });
  });
  window.addEventListener('pagehide',()=>{if(pending)reset();});
  window.addEventListener('pageshow',buttons);

  function reviewEdits(data,text){
    if(data.original!==text||!Array.isArray(data.edits)||data.status==='rolled_back')throw Error();
    // Convert Python code point offsets once. Extra proposals never displace
    // ordinary edits and never inherit their preselection or accept IDs.
    const offsets=[0], occupied=new Uint8Array(text.length);
    for(const char of text)offsets.push(offsets.at(-1)+char.length);
    const rows=[], index=new Map();
    const categories={spacing:'띄어쓰기',particle:'문법·조사',spelling:'맞춤법',duplicate:'중복 표현',style:'문체'};
    const sourceLabel=s=>s==='context_rule'?'문맥 규칙':s==='style_rule'?'문체 규칙':s;
    const ingest=(e,extra)=>{
      if(!Number.isInteger(e.start)||!Number.isInteger(e.end)||e.start<0||
         e.end<=e.start||e.end>=offsets.length||typeof e.replacement!=='string')throw Error();
      const start=offsets[e.start],end=offsets[e.end];
      if(text.slice(start,end)!==e.original)throw Error();
      const sources=(extra?e.sources:e.proposal_sources)||e.models||[];
      const names=Array.isArray(sources)?sources.filter(s=>typeof s==='string').map(sourceLabel):[];
      if(!names.length&&!extra)names.push('기본 교정');
      const k=JSON.stringify([start,end,e.replacement]);
      if(index.has(k)){
        const existing=index.get(k);
        existing.sources=[...new Set([...existing.sources,...names])];return;
      }
      const conflict=occupied.subarray(start,end).some(Boolean);
      if(!extra&&conflict)throw Error();
      const individual=extra&&!conflict&&e.selectable===true&&e.safety==='verified'&&
        /^verifier:unlicensed_(insert|replace|delete)$/.test(e.reason)&&e.replacement.trim().length>0;
      const mode=!extra?'normal':individual?'individual':'locked';
      if(mode!=='locked')occupied.fill(1,start,end);
      const why=conflict&&e.selectable?'conflicting_span':e.safety==='document_checks'||e.safety==='conflicting_span'?e.safety:e.reason;
      const kind=!extra?(e.reason||'표현을 확인해 주세요.'):individual?
        '추가 안전 검사를 통과했습니다. 직접 선택한 경우에만 반영합니다.':explain(why);
      const category=Object.hasOwn(categories,e.edit_type)?categories[e.edit_type]:extra?'표현 확인':
        String(e.rule||'').startsWith('spacing_')?'띄어쓰기':String(e.rule||'').startsWith('spelling_')?'맞춤법':'문체';
      const row={start,end,from:e.original,to:e.replacement,kind,mode,category,sources:[...new Set(names)],on:!extra};
      rows.push(row);index.set(k,row);
    };
    data.edits.forEach(e=>ingest(e,false));
    const extras=Array.isArray(data.review_candidates)?data.review_candidates:[];
    for(const e of extras)ingest(e,true);
    return rows.sort((a,b)=>a.start-b.start||a.end-b.end);
  }
  async function runReview(text,genre,required,user){
    reset('분석 중입니다. 입력을 변경하면 결과가 취소됩니다.');
    preview.textContent='분석 중입니다. 잠시 기다려 주세요.';
    const controller=new AbortController();
    pending=controller;
    buttons();
    const timer=setTimeout(()=>{
      if(pending!==controller)return;
      reset('교정 응답 시간이 초과되었습니다. 입력한 원문은 그대로입니다.');
      $('badge').textContent='교정 실패';
    },45000);
    try{
      const headers={'Content-Type':'application/json','X-AI-Consent':'review-once-v1'};
      if(user)headers.Authorization='Bearer '+await user.getIdToken();
      if(pending!==controller||controller.signal.aborted||user!==window.HWTAuth?.user||src.value!==text)throw Error();
      const response=await fetch('/api/ai-review',{method:'POST',headers,credentials:'omit',redirect:'error',
        cache:'no-store',referrerPolicy:'no-referrer',signal:controller.signal,body:JSON.stringify({text,genre,required})});
      if(!response.ok)throw Object.assign(Error(),{status:response.status});
      const data=await response.json();
      if(pending!==controller||controller.signal.aborted||src.value!==text||user!==window.HWTAuth?.user)throw Error();
      edits=reviewEdits(data,text);
      original=text;
      limited=data.warnings?.some(w=>String(w).startsWith('neural_stage_unavailable'));
      showExecution(data);diagnostics(data);filters();
      pending=null;
      list();paint();
      window.HWTPortal?.recordReview({characters:Array.from(text).length,genre,suggestions:edits.length});
      const summary=edits.length?'교정 제안 '+edits.length+'개를 확인하세요. 일반 선택은 미리보기에 반영되며 원문은 그대로입니다.':'수정 제안이 없습니다.';
      status((limited?'일부 모델만 실행되었습니다. ':'기본 교정 완료 · ')+summary);
      insight('reviewed');
    }catch(error){
      if(pending!==controller)return;
      reset(error.status===429?'요청 한도를 확인하고 잠시 후 다시 시도해 주세요.':
        error.status===401?'로그인 상태를 확인해 주세요.':
        '교정을 완료하지 못했습니다. 원문은 그대로입니다. 잠시 후 다시 시도해 주세요.');
      $('badge').textContent='교정 실패';
    }finally{clearTimeout(timer);}
  }
  $('accept').addEventListener('click',()=>{
    if(original===null||src.value!==original||applied||!edits.length)return;
    categoryFilter='전체';filters();
    let pos=0;const parts=[];
    for(const e of edits.filter(e=>e.on)){parts.push(original.slice(pos,e.start),e.to);pos=e.end;}
    output=parts.join('')+original.slice(pos);applied=true;list();paint();
    status('변경 '+edits.filter(e=>e.on).length+'개 · 원본 유지 '+edits.filter(e=>!e.on).length+'개 · 이 브라우저에서 적용했습니다.');insight('confirmed');
  });
  for(const [key,on] of [['all',true],['none',false]])$(key).addEventListener('click',()=>{
    if(applied||original===null)return;edits.forEach(e=>{if(!on||e.mode==='normal')e.on=on;});list();paint();
  });
  $('apply-bottom')?.addEventListener('click',()=>{
    $('accept').click();preview.focus();preview.scrollIntoView?.({block:'center'});
  });
  $('copy').addEventListener('click',async()=>{if(applied){try{await navigator.clipboard.writeText(output);status('결과를 복사했습니다.');}catch{status('복사 권한이 없습니다. 미리보기의 문장을 선택해 복사해 주세요.');}}});
  $('save-history').addEventListener('click',()=>{if(applied)window.HWTPortal?.saveDocument({original,output,genre:$('genre').value,required:terms()});});
  $('restore-original').addEventListener('click',()=>{
    reset('교정을 취소했습니다. 입력한 원문은 그대로입니다.');preview.className='preview';preview.textContent=src.value;
  });
  $('clear').addEventListener('click',()=>{src.value='';$('required').value='';reset();src.focus();});
  $('example').addEventListener('click',()=>{src.value='저는 실무 경험을 축적했습니다. 보고서을 작성할때 자료 를 꼼꼼히 확인했습니다.';$('required').value='';reset('예문을 불러왔습니다. 기본 교정을 실행해 보세요.');src.focus();});
  $('jump-suggestions').addEventListener('click',()=>$('suggestions-heading').focus());
  function changed(){modified=true;reset('입력이 바뀌었습니다. 기본 교정을 다시 실행해 주세요.');}
  src.addEventListener('input',changed);$('required').addEventListener('input',changed);$('genre').addEventListener('change',changed);
  window.HWTEditor=Object.freeze({
    refreshAccess(){if(pending)reset('로그인 상태가 바뀌어 교정을 취소했습니다.');else{cancelReview();buttons();}},
    preferences(p,apply){if(!apply&&(modified||src.value))return;defaults=p.protected_terms||[];$('genre').value=p.default_genre;reset();},
    load(doc){modified=true;src.value=doc.original;$('genre').value=doc.genre||'general';$('required').value=(doc.required||[]).join('\n');reset();location.hash='editor';src.focus();},
    clear(){modified=false;defaults=[];src.value='';$('required').value='';$('genre').value='general';reset();}
  });
  reset();
  // This bodyless health request also initializes sign-in and optional non-document analytics.
  window.readServiceHealth=async()=>{
    const res=await fetch('/api/health',{method:'GET',credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',signal:AbortSignal.timeout(15000)});
    if(!res.ok)return null;
    const data=await res.json();return data?.status==='ok'?data:null;
  };
  window.HWTServiceHealth=window.readServiceHealth().catch(()=>null);
})();
