// Local by default. Only a one-time AI review may send document text.
(() => {
  'use strict';
  const $ = id => document.getElementById(id), src = $('source'), preview = $('preview');
  const consent=$('ai-consent'), aiButton=$('ai-review');
  let pending=null, limited=false;
  function cancelAI(){
    pending?.abort();
    pending=null;
    consent.checked=false;
  }
  const rules = [
    ['할수 있다','할 수 있다','띄어쓰기'], ['할수 있습니다','할 수 있습니다','띄어쓰기'],
    ['할때','할 때','띄어쓰기'], ['되었읍니다','되었습니다','맞춤법'], ['했읍니다','했습니다','맞춤법'],
    ['됬습니다','됐습니다','맞춤법'], ['몇일','며칠','맞춤법'], ['할께요','할게요','맞춤법']
  ];
  const pattern = new RegExp(rules.map(r=>r[0]).join('|'),'gu');
  const substitutions = new Map(rules.map(([from,to,kind])=>[from,{to,kind}]));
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
    $('review').disabled=!!window.HWTPortal?.canReview()&&invalid;
    consent.disabled=!!pending;
    aiButton.disabled=!!pending||!consent.checked||invalid;
    $('accept').disabled=original===null||applied||!selected;
    $('all').disabled=$('none').disabled=!edits.length||applied;
    $('restore-original').disabled=original===null;
    $('copy').disabled=$('save-history').disabled=!applied;
    $('view-result').hidden=!applied;
    $('total').textContent=String(edits.length);
    $('selection-count').textContent=original===null?'선택 대기':selected+'개 선택 · '+(edits.length-selected)+'개 제외';
    $('badge').textContent=pending?'AI 분석 중':original===null?'교정 전':applied?'적용 완료':limited?'기본 엔진 · 제안 '+edits.length+'개':edits.length?'교정 완료 · 제안 '+edits.length+'개':'교정 완료 · 제안 없음';
    for(const name of ['input','review','apply']){
      const current=name===(original===null?'input':applied?'apply':'review'), el=$('step-'+name);
      el.classList.toggle('current',current);
      if(current)el.setAttribute('aria-current','step');else el.removeAttribute('aria-current');
    }
  }
  function insight(state){window.dispatchEvent(new CustomEvent('hwt-insights',{detail:{state}}));}
  function reset(message){
    cancelAI();
    limited=false;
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
    if(!window.HWTPortal?.requireReviewLogin()){cancelAI();buttons();return;}
    if(!src.value.trim()||validation())return;
    cancelAI();
    limited=false;
    original=src.value;applied=false;output='';edits=[];
    const protectedAt=new Int32Array(original.length+1);
    for(const term of terms()){
      for(let at=original.indexOf(term);at>=0;at=original.indexOf(term,at+1)){
        protectedAt[at]++;protectedAt[at+term.length]--;
      }
    }
    for(let i=1;i<original.length;i++)protectedAt[i]+=protectedAt[i-1];
    for(const m of original.matchAll(pattern)){
      const start=m.index,end=start+m[0].length;
      if(protectedAt.subarray(start,end).some(n=>n>0))continue;
      edits.push({start,end,from:m[0],...substitutions.get(m[0]),on:true});
    }
    list();paint();status(edits.length?edits.length+'개의 기본 교정 제안을 찾았습니다. 선택한 내용을 확인하세요.':'기본 교정 완료 · 해당하는 표현이 없습니다. AI 교정은 별도로 실행할 수 있습니다.');
    window.HWTPortal?.recordReview({characters:Array.from(original).length,genre:$('genre').value,suggestions:edits.length});
    insight('reviewed');
  });
  consent.addEventListener('change',buttons);
  window.addEventListener('pagehide',()=>{if(pending)reset();else cancelAI();});
  window.addEventListener('pageshow',()=>{consent.checked=false;buttons();});

  function aiEdits(data,text){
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
      return {start,end,from:e.original,to:e.replacement,kind:e.reason||'AI 교정',on:e.default_selected!==false};
    });
  }
  aiButton.addEventListener('click',async()=>{
    if(pending||!consent.checked||!src.value.trim()||validation())return;
    if(!window.HWTPortal?.requireReviewLogin()){cancelAI();buttons();return;}
    const text=src.value,genre=$('genre').value,required=terms(),user=window.HWTAuth?.user;
    reset('AI 분석 중입니다. 입력을 변경하면 결과가 취소됩니다.');
    preview.textContent='AI 분석 중입니다. 잠시 기다려 주세요.';
    const controller=new AbortController();
    pending=controller;
    buttons();
    const timer=setTimeout(()=>{
      if(pending!==controller)return;
      reset('AI 교정 응답 시간이 초과되었습니다. 입력한 원문은 그대로입니다.');
      $('badge').textContent='AI 교정 실패';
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
      edits=aiEdits(data,text);
      original=text;
      pending=null;
      limited=data.warnings?.some(w=>String(w).startsWith('neural_stage_unavailable'));
      list();paint();
      window.HWTPortal?.recordReview({characters:Array.from(text).length,genre,suggestions:edits.length});
      const summary=edits.length?'제안 '+edits.length+'개를 확인하세요.':'수정 제안이 없습니다.';
      status((limited?'추가 신경망 모델을 불러오지 못해 HWT 기본 엔진 결과만 표시합니다. ':'AI 교정 완료 · ')+summary);
      insight('reviewed');
    }catch(error){
      if(pending!==controller)return;
      reset(error.status===429?'요청 한도를 확인하고 잠시 후 다시 시도해 주세요.':
        error.status===401?'로그인 상태를 확인해 주세요.':
        'AI 교정을 완료하지 못했습니다. 원문은 그대로이며 기본 교정을 사용할 수 있습니다.');
      $('badge').textContent='AI 교정 실패';
    }finally{clearTimeout(timer);}
  });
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
  $('example').addEventListener('click',()=>{src.value='문서를 작성할때 확인할 수 있는 항목이 몇일 사이에 바뀌었습니다.';$('required').value='';reset('예문을 불러왔습니다. 기본 교정을 실행해 보세요.');src.focus();});
  $('jump-suggestions').addEventListener('click',()=>$('suggestions-heading').focus());
  function changed(){modified=true;reset('입력이 바뀌었습니다. 기본 교정을 다시 실행해 주세요.');}
  src.addEventListener('input',changed);$('required').addEventListener('input',changed);$('genre').addEventListener('change',changed);
  window.HWTEditor=Object.freeze({
    refreshAccess(){if(pending)reset('로그인 상태가 바뀌어 AI 교정을 취소했습니다.');else{cancelAI();buttons();}},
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
