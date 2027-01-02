'use strict';
// Use an authenticated, unfiltered catalogue so hidden plans remain editable.
window.createPlanEditor=function({request,kst,data}){
  const endpoint='/api/admin/plans';
  const pack=p=>p.kind==='review_pack';
  const fmtUnit=(value,unit)=>Number.isSafeInteger(value)?fmt(value)+unit:'—';
  const amount=p=>fmtUnit(pack(p)?p.prices.once:p.prices.monthly,'원');
  const status=p=>p.active?pill('게시 중','green'):pill('비공개');
  const action=(name,op,index,cls='')=>'<button type="button" class="'+cls+'" data-plan-op="'+op+'" data-index="'+index+'">'+name+'</button>';
  function present(p){
    return {...p,live:p.active,at:kst(p.updatedAt)};
  }
  function apply(list){
    data.plans=list.map(present).sort((a,b)=>(a.sortOrder??0)-(b.sortOrder??0));
    for(const m of data.m)for(const benefit of m.benefits){
      const plan=data.plans.find(p=>p.code===benefit.code);
      if(plan)benefit.name=plan.name;
    }
  }
  function summary(p){
    if(pack(p))return row('충전 횟수',fmtUnit(p.units,'회'))+row('결제 방식','1회 결제')+row('잔여 횟수','다음 달 이월');
    return row('1회 최대 글자 수',fmtUnit(p.limits?.maxCharsPerReview,'자'))+
      row('월 교정 횟수',fmtUnit(p.limits?.monthlyReviews,'회'))+
      row('월 글자 수',fmtUnit(p.limits?.monthlyChars,'자'))+row('연간 금액',fmtUnit(p.prices.yearly,'원'));
  }
  function view(){
    const visible=data.plans.filter(inPeriod);
    const controls=action('새로고침','reload',-1)+action('이용 조건 테스트','test',-1)+action('+ 요금제 등록','create',-1,'primary');
    const heading=title('요금제 설정',data.plansUnavailable?action('다시 불러오기','reload',-1):controls);
    if(data.plansUnavailable)return heading+'<div class="notice">관리자용 요금제를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.</div>';
    const cards=visible.map(p=>{
      const i=data.plans.indexOf(p);
      return '<article class="card"><div class="row"><h2>'+esc(p.name)+'</h2>'+status(p)+'</div>'+
        '<div class="plan-amount"><b>'+amount(p)+'</b><span>'+(pack(p)?'1회 결제':'월 기준')+'</span></div>'+
        btn('이용 회원 보기 <b>'+userCount(p.name)+'명</b>',"go(1,1,'',db.plans["+i+"].name)",'seeUsers')+
        '<div class="divider">'+summary(p)+'</div><p class="plan-date">'+(p.at!=='—'?'최종 수정 '+esc(p.at):'수정 이력 없음')+'</p>'+
        '<div class="tool">'+action(p.active?'비공개 전환':'게시하기','toggle',i)+action('수정','edit',i,'blue')+'</div></article>';
    }).join('');
    const preview=visible.filter(p=>p.active).map(p=>{
      const desc=pack(p)?fmtUnit(p.units,'회')+' 충전 · 자동 갱신 없음':
        '1회 최대 '+fmtUnit(p.limits?.maxCharsPerReview,'자')+' · 월 '+fmtUnit(p.limits?.monthlyReviews,'회')+' · 연 '+fmtUnit(p.prices.yearly,'원');
      return '<div class="faqItem"><div><h2>'+esc(p.name)+'</h2><p>'+esc(p.description)+'</p><small>'+desc+'</small></div>'+
        '<div class="flex"><b>'+amount(p)+'</b>'+action('조건 확인','test',data.plans.indexOf(p))+'</div></div>';
    }).join('');
    const local=['localhost','127.0.0.1'].includes(location.hostname);
    return heading+(local?'<div class="notice">로컬 미리보기입니다. 운영 사이트에는 반영되지 않습니다.</div>':'')+
      '<div class="notice">비공개로 전환하면 사용자 요금제 목록에서 숨겨집니다. 기존 회원의 이용권은 취소되지 않습니다.</div>'+
      '<div class="planGrid plan-catalogue">'+(cards||'<div class="card">조회 기간에 수정한 요금제가 없습니다.</div>')+'</div>'+
      '<h2>사용자 화면 미리보기</h2><p class="note">조회 결과 중 게시 중인 요금제만 표시됩니다. 회원별 할인은 적용 전입니다.</p>'+
      '<div class="card plan-preview">'+(preview||'표시할 요금제가 없습니다.')+'</div>';
  }
  const numberField=(label,key,value,min=1)=>'<label>'+label+'<input type="number" name="'+key+
    '" min="'+min+'" max="999999999" required step="1" value="'+esc(value)+'"></label>';
  const footer=label=>'<p role="alert"></p><div class="tool"><button type="button" data-action="closeBox()">취소</button><button class="primary">'+label+'</button></div>';
  function openForm(title,html){
    modal(title,'<form class="plan-form">'+html+'</form>');
    const d=$('modal');
    d.className='plan-dialog';d.scrollTop=0;
    return d.querySelector('form');
  }
  function explain(e){
    return e.detail||({'401':'로그인 시간이 만료됐습니다. 다시 로그인해 주세요.',
      '403':'관리자 권한이 필요합니다.','409':'변경 사항이 있습니다. 최신 목록을 확인해 주세요.',
      '422':'금액과 이용 한도를 확인해 주세요.'})[e.message]||'저장 결과를 확인하지 못했습니다. 새로고침하여 확인하세요.';
  }
  async function save(form,p,payload){
    const d=$('modal'),alert=form.querySelector('[role=alert]');
    const controls=[...d.querySelectorAll('input,button,textarea')].filter(el=>!el.disabled);
    const stop=e=>e.preventDefault();
    d.addEventListener('cancel',stop);
    controls.forEach(el=>el.disabled=true);
    alert.textContent='';
    try{
      const saved=await request(p?endpoint+'/'+encodeURIComponent(p.code):endpoint,p?'PUT':'POST',payload);
      if(!saved.code||saved.version!==payload.version+1)throw Error('invalid');
      const catalogue=await request(endpoint);
      const confirmed=catalogue.plans.find(x=>x.code===saved.code);
      apply(catalogue.plans);
      const settings=payload.settings;
      const matches=(actual,expected)=>Object.entries(expected||{}).every(([key,value])=>actual?.[key]===value);
      if(!confirmed || confirmed.version!==saved.version || confirmed.active!==payload.active ||
          (settings && (confirmed.name!==settings.name || confirmed.description!==settings.description ||
            !matches(confirmed.prices,settings.prices) || !matches(confirmed.limits,settings.limits)))){
        render();
        throw Object.assign(Error('409'),{detail:'저장한 버전과 최신 요금제가 다릅니다. 목록을 다시 확인하세요.'});
      }
      periods.delete(9);
      d.close();render();toast(confirmed.name+' · '+(confirmed.active?'게시 중':'비공개')+'으로 저장했습니다.');
    }catch(e){
      alert.textContent=explain(e);
      alert.scrollIntoView({block:'nearest'});
      if(e.message==='409'){
        try{apply((await request(endpoint)).plans);render();}catch{}
      }
    }finally{
      d.removeEventListener('cancel',stop);controls.forEach(el=>el.disabled=false);
    }
  }
  function toggle(p){
    const label=p.active?'비공개 전환':'게시하기';
    const form=openForm('요금제 '+label,'<h3>'+esc(p.name)+'</h3><p>'+
      (p.active?'사용자 목록에서 숨기고 신규 구매를 중지합니다. 기존 이용권은 유지됩니다.':
        '사용자 요금제 목록에 '+amount(p)+'으로 게시합니다.')+'</p>'+footer(label));
    form.onsubmit=e=>{e.preventDefault();save(form,p,{version:p.version,active:!p.active});};
  }
  function edit(p){
    const creating=!p;
    const x=p||{name:'',description:'',active:false,version:0,prices:{monthly:0,yearly:0},
      limits:{monthlyReviews:20,monthlyChars:100000,maxCharsPerReview:20000}};
    const min=creating||x.example&&x.code!=='plus'&&x.code!=='team'?0:1;
    const prices=pack(x)?numberField('1회 결제 금액 (원)','once',x.prices.once)+
      '<label>충전 횟수<input disabled value="'+esc(x.units)+'회"></label>':
      numberField('월간 금액 (원)','monthly',x.prices.monthly,min)+numberField('연간 금액 (원)','yearly',x.prices.yearly,min);
    const limits=pack(x)?'':numberField('1회 최대 글자 수 (자)','maxCharsPerReview',x.limits.maxCharsPerReview)+
      numberField('월 교정 횟수 (회)','monthlyReviews',x.limits.monthlyReviews)+numberField('월 글자 수 (자)','monthlyChars',x.limits.monthlyChars);
    const note=creating?'새 요금제는 예시 가격으로 등록됩니다. 게시해도 온라인 결제는 활성화되지 않습니다.':
      pack(x)?'기존에 충전된 횟수는 유지됩니다. 신규 구매 금액만 변경됩니다.':
      '한도 변경은 이 요금제를 이용 중인 회원에게도 적용됩니다. 기존 결제 내역과 회원별 지정 가격은 유지됩니다.';
    const form=openForm(creating?'요금제 등록':'요금제 수정',
      '<label>요금제명<input name="name" value="'+esc(x.name)+'" maxlength="36" required></label>'+
      '<label>설명<textarea name="description" maxlength="500" rows="2">'+esc(x.description)+'</textarea></label>'+
      '<div class="fields">'+prices+limits+'</div>'+
      '<label class="flex"><input type="checkbox" name="active" '+(x.active?'checked':'')+'>사용자 화면에 게시</label>'+
      '<div class="notice">'+note+'</div>'+footer(creating?'등록':'저장'));
    const fields=form.elements;
    if(x.code==='free')for(const key of ['monthly','yearly'])fields[key].disabled=true;
    fields.namedItem('name').focus();
    form.onsubmit=e=>{
      e.preventDefault();
      const alert=form.querySelector('[role=alert]');
      const read=keys=>Object.fromEntries(keys.map(k=>[k,fields[k].valueAsNumber]));
      const settings={name:fields.namedItem('name').value.trim(),description:fields.description.value.trim(),
        prices:read(pack(x)?['once']:['monthly','yearly'])};
      if(!settings.name){alert.textContent='요금제명을 입력하세요.';return;}
      if(!pack(x)){
        settings.limits=read(['maxCharsPerReview','monthlyReviews','monthlyChars']);
        if(settings.limits.maxCharsPerReview>settings.limits.monthlyChars){
          alert.textContent='1회 최대 글자 수는 월 글자 수를 넘을 수 없습니다.';return;
        }
      }
      const active=fields.active.checked;
      const summary=document.createElement('div');
      summary.className='notice';
      const price=pack(x)?'1회 '+fmtUnit(settings.prices.once,'원'):
        '월 '+fmtUnit(settings.prices.monthly,'원')+' · 연 '+fmtUnit(settings.prices.yearly,'원');
      summary.textContent=settings.name+' · '+price+' · '+(active?'게시 중':'비공개')+'으로 저장할까요?';
      const submit=form.querySelector('button.primary');
      const back=form.querySelector('[data-action]');
      const initial=submit.textContent;
      const inputs=[...form.querySelectorAll('input,textarea')].filter(el=>!el.disabled);
      const editSubmit=form.onsubmit;
      inputs.forEach(el=>el.disabled=true);
      alert.before(summary);
      submit.textContent='저장 확정';
      back.removeAttribute('data-action');
      back.textContent='다시 수정';
      back.onclick=event=>{
        event.stopPropagation();
        inputs.forEach(el=>el.disabled=false);
        summary.remove();
        alert.textContent='';
        back.onclick=null;
        back.textContent='취소';
        back.dataset.action='closeBox()';
        submit.textContent=initial;
        form.onsubmit=editSubmit;
        fields.namedItem('name').focus();
      };
      form.onsubmit=event=>{
        event.preventDefault();
        save(form,p,{version:x.version,active,settings});
      };
      submit.focus();
      submit.scrollIntoView({block:'nearest'});
    };
  }
  function test(index){
    if(!data.plans.length)return toast('등록된 요금제가 없습니다.');
    const options=data.plans.map((p,i)=>'<option value="'+i+'" '+(i===index?'selected':'')+'>'+esc(p.name)+'</option>').join('');
    const form=openForm('이용 조건 테스트','<label>요금제<select name="plan">'+options+'</select></label>'+
      '<div class="fields">'+numberField('이번 교정 글자 수','chars',500)+numberField('이번 달 교정 횟수','used',0,0)+
      numberField('이번 달 사용 글자 수','total',0,0)+'</div>'+
      '<p class="note">설정된 기본 한도를 기준으로 계산합니다. 베타 혜택과 보유 횟수권은 제외하며 실제로 차감되지 않습니다.</p>'+
      '<div class="notice" role="status"></div>');
    const fields=form.elements,out=form.querySelector('[role=status]');
    form.onsubmit=e=>e.preventDefault();
    form.oninput=()=>{
      const p=data.plans[Number(fields.plan.value)],l=p.limits;
      form.querySelector('.fields').hidden=pack(p);
      if(pack(p)){out.textContent='1회 결제 시 '+fmtUnit(p.units,'회')+' 충전 · '+amount(p);return;}
      if(!form.checkValidity()){out.textContent='입력한 숫자를 확인하세요.';return;}
      const n=fields.chars.valueAsNumber;
      out.textContent=n>l.maxCharsPerReview?'1회 최대 글자 수를 초과합니다.':
        fields.used.valueAsNumber>=l.monthlyReviews?'월 교정 횟수를 모두 사용했습니다.':
        fields.total.valueAsNumber+n>l.monthlyChars?'월 글자 수를 초과합니다.':'기본 한도 내에서 교정할 수 있습니다.';
    };
    form.oninput();
  }
  document.addEventListener('click',async e=>{
    const b=e.target.closest('button[data-plan-op]');
    if(!b||b.disabled||page!==9)return;
    const i=Number(b.dataset.index),p=data.plans[i];
    switch(b.dataset.planOp){
      case 'edit':if(p)edit(p);break;
      case 'create':edit(null);break;
      case 'test':test(i);break;
      case 'toggle':if(p)toggle(p);break;
      case 'reload':
        b.disabled=true;
        try{apply((await request(endpoint)).plans);data.plansUnavailable=false;render();}
        catch{toast('관리자용 요금제를 불러오지 못했습니다.');b.disabled=false;}
        break;
    }
  });
  return {view};
};
