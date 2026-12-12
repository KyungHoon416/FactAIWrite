// A signed-in user approves each review. Applying suggestions stays in this tab.
(() => {
  'use strict';
  const $ = id => document.getElementById(id), src = $('source'), preview = $('preview');
  const execution=$('execution');
  let pending=null, limited=false;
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
    const totals='후보 '+count(c.candidates)+'개 · 중복 '+count(c.duplicates)+'개 · 검증 제외 '+count(c.rejected)+'개 · 제안 '+count(c.accepted)+'개';
    details.append(elem('p','검사한 문장 '+count(c.units)+'개 · 분석 구간 '+count(c.segments)+'개 · 보호 구간 '+count(c.protected_spans)+'개'));
    details.append(elem('p','추가 검사에서 두 교정 모델과 문맥 규칙이 낸 후보를 함께 검증합니다. 기존 엔진의 제안은 별도로 유지합니다.'));
    if(reasons.size)details.append(elem('p','제외 사유 · '+Array.from(reasons,([k,v])=>k+' '+count(v)+'개').join(' · ')));
    if(c.context_candidates)details.append(elem('p','문맥 규칙에서 낸 후보 '+count(c.context_candidates)+'개가 포함됩니다.'));
    const skipped=(stats.models_not_invoked||[]).filter(m=>m.reason==='no_verified_candidates');
    if(skipped.length)details.append(elem('p','다음 단계로 넘길 후보가 없어 '+skipped.map(m=>m.model_id).join(', ')+' 모델의 호출을 생략했습니다.'));
    return elem('p','추가 검사 · '+totals,'execution-coverage');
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
    const coverage=stats?.coverage?showCoverage(stats,details):null;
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
    if(coverage)execution.append(coverage);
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
    $('accept').disabled=original===null||applied||!selected;
    $('all').disabled=$('none').disabled=!edits.length||applied;
    $('restore-original').disabled=original===null;
    $('copy').disabled=$('save-history').disabled=!applied;
    $('view-result').hidden=!applied;
    $('total').textContent=String(edits.length);
    $('selection-count').textContent=original===null?'선택 대기':selected+'개 선택 · '+(edits.length-selected)+'개 제외';
    $('badge').textContent=pending?'분석 중':original===null?'교정 전':applied?'적용 완료':limited?'일부 완료 · 제안 '+edits.length+'개':edits.length?'교정 완료 · 제안 '+edits.length+'개':'교정 완료 · 제안 없음';
    for(const name of ['input','review','apply']){
      const current=name===(original===null?'input':applied?'apply':'review'), el=$('step-'+name);
      el.classList.toggle('current',current);
      if(current)el.setAttribute('aria-current','step');else el.removeAttribute('aria-current');
    }
  }
  function insight(state){window.dispatchEvent(new CustomEvent('hwt-insights',{detail:{state}}));}
  function reset(message){
    cancelReview();
    limited=false;
    execution.hidden=true;execution.replaceChildren();
    original=null;edits=[];applied=false;output='';
    preview.className='preview empty';preview.textContent='교정을 실행하면 선택한 표현의 미리보기가 나타납니다.';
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
  function list(){
    const box=$('list');box.replaceChildren();
    if(!edits.length)box.append(elem('p','이번 교정에서 찾은 수정 제안이 없습니다.','empty-list'));
    for(const [i,e] of edits.entries()){
      const row=elem('div','','edit-card'), label=elem('label',''), toggle=document.createElement('input');
      toggle.type='checkbox';toggle.checked=e.on;toggle.disabled=applied;
      label.append(toggle,document.createTextNode(' '+e.from+' → '+e.to+' · '+e.kind));
      toggle.addEventListener('change',()=>{e.on=toggle.checked;paint();});
      const locate=elem('button','원문 위치','edit-location text-button');locate.type='button';
      locate.setAttribute('aria-label',(i+1)+'번째 제안 원문 위치');
      locate.onclick=()=>{src.focus();src.setSelectionRange(e.start,e.end);};
      row.append(label,locate);box.append(row);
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
    // Python offsets count Unicode code points. DOM selection uses UTF-16.
    const offsets=[0];
    for(const char of text)offsets.push(offsets.at(-1)+char.length);
    let cursor=0;
    return data.edits.slice().sort((a,b)=>a.start-b.start).map(e=>{
      if(!Number.isInteger(e.start)||!Number.isInteger(e.end)||e.start<cursor||
         e.end<=e.start||e.end>=offsets.length||typeof e.replacement!=='string')throw Error();
      const start=offsets[e.start],end=offsets[e.end];
      if(text.slice(start,end)!==e.original)throw Error();
      cursor=e.end;
      return {start,end,from:e.original,to:e.replacement,kind:e.reason||'교정 제안',on:e.default_selected!==false};
    });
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
      showExecution(data);
      pending=null;
      list();paint();
      window.HWTPortal?.recordReview({characters:Array.from(text).length,genre,suggestions:edits.length});
      const summary=edits.length?'제안 '+edits.length+'개를 확인하세요.':'수정 제안이 없습니다.';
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
    if(original===null||src.value!==original||applied)return;
    let pos=0;const parts=[];
    for(const e of edits.filter(e=>e.on)){parts.push(original.slice(pos,e.start),e.to);pos=e.end;}
    output=parts.join('')+original.slice(pos);applied=true;list();paint();
    status('선택한 내용을 이 브라우저에서 적용했습니다.');insight('confirmed');
  });
  for(const [key,on] of [['all',true],['none',false]])$(key).addEventListener('click',()=>{
    if(applied||original===null)return;edits.forEach(e=>e.on=on);list();paint();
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
