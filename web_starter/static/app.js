// Browser-only document editor. Neither documents nor derived text leave this module for a network client.
(() => {
  'use strict';
  const $ = id => document.getElementById(id), src = $('source'), preview = $('preview');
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
    $('review').disabled=!src.value.trim()||!!error;
    $('accept').disabled=original===null||applied;
    $('all').disabled=$('none').disabled=!edits.length||applied;
    $('restore-original').disabled=original===null;
    $('copy').disabled=$('save-history').disabled=!applied;
    $('view-result').hidden=!applied;
    $('total').textContent=String(edits.length);
    $('selection-count').textContent=original===null?'선택 대기':selected+'개 선택 · '+(edits.length-selected)+'개 제외';
    $('badge').textContent=original===null?'교정 전':applied?'적용 완료':'검토 중';
    for(const name of ['input','review','apply']){
      const current=name===(original===null?'input':applied?'apply':'review'), el=$('step-'+name);
      el.classList.toggle('current',current);
      if(current)el.setAttribute('aria-current','step');else el.removeAttribute('aria-current');
    }
  }
  function insight(state){window.dispatchEvent(new CustomEvent('hwt-insights',{detail:{state}}));}
  function reset(message){
    original=null;edits=[];applied=false;output='';
    preview.className='preview empty';preview.textContent='기본 교정을 실행하면 선택한 표현의 미리보기가 나타납니다.';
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
    if(!edits.length)box.append(elem('p','기본 규칙에 해당하는 표현이 없습니다.','empty-list'));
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
    if(!src.value.trim()||validation())return;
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
    list();paint();status(edits.length+'개의 기본 교정 제안을 찾았습니다. 선택한 내용을 확인하세요.');
    window.HWTPortal?.recordReview({characters:Array.from(original).length,genre:$('genre').value,suggestions:edits.length});
    insight('reviewed');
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
