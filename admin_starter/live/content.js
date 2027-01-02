'use strict';
// The public site applies overrides in text-node order. Never submit page HTML.
window.createContentEditor=function({request,policies,kst}){
  const kinds=['개인정보방침','이용약관','기타 설정'];
  const dialog=$('modal');
  let posts=[],pending=null,sequence=0;
  const errorText=err=>({
    '401':'로그인 시간이 만료됐습니다. 작성 내용을 복사한 뒤 다시 로그인해 주세요.',
    '403':'관리자 권한 또는 서버 접근 설정을 확인해 주세요.',
    '409':'다른 관리자가 먼저 수정했습니다. 작성 내용을 복사한 뒤 최신 문서를 다시 열어 주세요.',
    '413':'요청이 너무 큽니다. 글 길이를 줄여 주세요.',
    '422':'내용이 비어 있거나 허용 길이를 초과했습니다.',
    '429':'요청이 많습니다. 잠시 후 다시 시도해 주세요.',
    'source':'원문과 저장된 버전이 일치하지 않아 편집을 중지했습니다.',
    'network':'저장 결과를 확인하지 못했습니다. 목록을 다시 확인한 후 시도해 주세요.'
  })[err.message]||'서버와 연결하지 못했습니다. 다시 시도해 주세요.';
  const css=document.createElement('style');
  css.textContent=`
    #modal.content-editor{width:min(760px,95vw);padding:24px}
    .content-editor form{display:grid;gap:14px}
    .content-editor label{margin:0}
    .content-editor textarea{line-height:1.65;min-height:190px}
    .content-editor .editor-fields{max-height:48vh;overflow:auto;padding:4px 8px 4px 3px}
    .content-editor .editor-fields textarea{min-height:39px;width:100%;display:block;margin:5px 0;resize:vertical;overflow:auto}
    .content-editor .editor-fields textarea.changed{border-color:#345df4;background:#f5f8ff}
    .content-editor .editor-fields textarea.section{font-weight:700;color:#19243b;margin-top:14px}
    .content-editor .tool{justify-content:flex-end}
    .content-editor [role=alert]{color:#b43c30;margin:0}
    .content-editor [role=alert]:empty{display:none}
    .content-editor .notice{line-height:1.6}
    .content-editor input,.content-editor textarea{min-width:0;box-sizing:border-box}
    .content-editor .changes{padding:12px;border:1px solid var(--line);margin:8px 0;border-radius:10px;white-space:pre-wrap;overflow-wrap:anywhere}
    .content-editor .changes p{margin:4px 0 10px}
    .content-editor .changes strong{font-size:13px;color:var(--blue)}
    .content-editor .row h2{overflow-wrap:anywhere}
  `;
  document.head.append(css);
  function list(add){
    posts.forEach((post,i)=>{
      const at=kst(post.updated_at);
      if(inPeriod({at}))add([esc(post.kind),esc(post.title),pill('관리자 전용'),at,
        btn('수정','live.editor.edit('+i+')','link')]);
    });
    if(!periodActive())policies.forEach(([name,path],i)=>add([
      '약관',esc(name),pill('공개 문서','green'),'—',
      '<a href="https://factai.co.kr/'+path+'" target="_blank" rel="noopener noreferrer">보기 ↗</a>　'+
      btn('수정','live.editor.policy('+i+')','link')
    ]));
    return {cols:['분류','제목','게시 상태','최종 수정일','관리'],idx:2};
  }
  function load(){
    if(pending)return pending;
    pending=request('/api/admin/policies').then(d=>{
      if(!Array.isArray(d.policies))throw Error('invalid');
      posts=d.policies;
      if(page===7)draw();
    }).catch(()=>{
      if(page===7)toast('관리자 문서 목록을 불러오지 못했습니다. 공개 약관은 열 수 있습니다.');
    }).finally(()=>{pending=null;});
    return pending;
  }
  function show(title,html){
    modal(esc(title),html);
    dialog.className='content-editor';
    dialog.onclose=()=>{if(!dialog.open)dialog.oncancel=null;};
    dialog.scrollTop=0;
    dialog.oncancel=null;
    dialog.querySelector('.plain').onclick=()=>dialog.close();
  }
  function setup(){
    const form=dialog.querySelector('form'),status=form.querySelector('[role=alert]');
    let dirty=false,busy=false;
    form.addEventListener('input',()=>{dirty=true;status.textContent='';});
    const close=()=>{
      if(!busy&&(!dirty||confirm('저장하지 않은 변경 내용을 닫을까요?')))dialog.close();
    };
    dialog.oncancel=e=>{e.preventDefault();close();};
    dialog.querySelector('.plain').onclick=close;
    form.querySelector('.cancel').onclick=close;
    return {form,status,async submit(action,success){
      if(busy)return;
      busy=true;status.textContent='';
      const buttons=[...dialog.querySelectorAll('button,input,textarea,select')].filter(b=>!b.disabled);
      buttons.forEach(b=>b.disabled=true);
      try{
        await action();
        dialog.close();toast(success);
      }catch(e){status.textContent=errorText(e);}
      finally{busy=false;buttons.forEach(b=>b.disabled=false);}
    }};
  }
  function edit(i){
    const previous=i<0?null:posts[i];
    if(i>=0&&!previous)return;
    show(previous?'콘텐츠 수정':'새 글 등록',`<form>
      <label>분류<select name="kind">${kinds.map(kind=>'<option '+(kind===(previous?.kind||'기타 설정')?'selected':'')+'>'+kind+'</option>').join('')}</select></label>
      <label>제목<input name="title" required maxlength="120" value="${esc(previous?.title)}"></label>
      <label>내용<textarea name="body" required maxlength="60000">${esc(previous?.body)}</textarea></label>
      <div class="notice">관리자 전용 문서로 저장됩니다. 사용자에게 공개된 약관을 변경하려면 해당 약관의 수정 버튼을 이용하세요.</div>
      <p role="alert"></p><div class="tool"><button type="button" class="cancel">취소</button><button class="primary">저장</button></div>
    </form>`);
    const {form,status,submit}=setup();
    form.elements.title.focus();
    form.onsubmit=async e=>{
      e.preventDefault();
      const fields=Object.fromEntries(new FormData(form));
      fields.title=fields.title.trim();
      if(!fields.title||!fields.body.trim()){status.textContent='제목과 내용을 모두 입력해 주세요.';return;}
      await submit(async()=>{
        if(pending)await pending;
        const base='/api/admin/policies';
        if(previous){
          const current=(await request(base)).policies.find(p=>p.id===previous.id);
          if(!current||previous.version!==current.version)throw Error('409');
        }
        const saved=await request(base+(previous?'/'+encodeURIComponent(previous.id):''),previous?'PUT':'POST',fields);
        if(!saved.id)throw Error('network');
        posts=[saved,...posts.filter(p=>p.id!==saved.id)];
        query=filter='';limit=15;periods.delete(7);
        render();
      },'관리자 문서를 저장했습니다.');
    };
  }
  function parse(html,publication){
    const source=new DOMParser().parseFromString(html,'text/html').querySelector('main');
    if(!source?.querySelector('article.legal-copy'))throw Error('source');
    const walker=document.createTreeWalker(source,NodeFilter.SHOW_TEXT);
    const fields=[],prior=new Map(publication.changes.map(c=>[c.index,c]));
    while(walker.nextNode()){
      const n=walker.currentNode,p=n.parentElement;
      if(!n.data.trim()||p.closest('script,style,nav,template,[data-operator],[hidden]')||
          !p.closest('.legal-heading,.legal-copy'))continue;
      const index=fields.length,old=prior.get(index);
      if(old&&old.source!==n.data)throw Error('source');
      fields.push({index,source:n.data,value:old?.text??n.data,heading:!!p.closest('h1,h2,h3,h4,th')});
    }
    if(!fields.length||publication.changes.some(c=>!fields[c.index]))throw Error('source');
    return fields;
  }
  async function policy(i){
    const [name,path]=policies[i],key=path.split('/').pop().replace('.html','');
    const id=++sequence;
    show(name+' 수정','<p role="status">공개된 약관을 불러오고 있습니다.</p>');
    const loading=dialog.querySelector('[role=status]');
    const current=()=>id===sequence&&dialog.open&&loading.isConnected;
    try{
      const readSource=async()=>{
        const response=await fetch('/public/'+path,{cache:'no-store'});
        if(!response.ok)throw Error(String(response.status));
        return response.text();
      };
      const [html,pub]=await Promise.all([readSource(),request('/api/published-policies/'+key)]);
      if(!current())return;
      const fields=parse(html,pub);
      show(name+' 수정',`<form>
        <div class="notice">공개 버전 ${Number(pub.version)} · 수정할 문구를 선택하세요. 변경 사항을 확인한 뒤 게시하면 사용자 사이트에 즉시 반영됩니다.</div>
        <div class="editor-fields"></div><div class="editor-fields preview" hidden></div>
        <p role="alert"></p><div class="tool"><button type="button" class="cancel">취소</button>
        <button type="button" class="back" hidden>계속 수정</button><button class="primary">변경 내용 확인</button></div>
      </form>`);
      const {form,status,submit}=setup(),panel=form.querySelector('.editor-fields'),preview=form.querySelector('.preview');
      const back=form.querySelector('.back'),save=form.querySelector('.primary');
      for(const f of fields){
        const input=document.createElement('textarea');
        input.rows=1;input.maxLength=12000;input.value=f.value;
        input.setAttribute('aria-label','문구 '+(f.index+1));
        if(f.heading)input.classList.add('section');
        input.oninput=()=>{
          input.classList.toggle('changed',input.value!==f.value);
          input.style.height='auto';input.style.height=(input.scrollHeight+3)+'px';
        };
        panel.append(input);f.input=input;
      }
      const sizes=fields.map(f=>f.input.scrollHeight+3);
      fields.forEach((f,j)=>f.input.style.height=sizes[j]+'px');
      function mode(review){
        preview.hidden=back.hidden=!review;panel.hidden=review;
        save.textContent=review?'저장 및 게시':'변경 내용 확인';status.textContent='';
      }
      back.onclick=()=>mode(false);
      form.onsubmit=e=>{
        e.preventDefault();
        const changed=fields.filter(f=>f.input.value!==f.value);
        if(!changed.length){status.textContent='변경된 문구가 없습니다.';return;}
        const blank=fields.find(f=>!f.input.value.trim());
        if(blank){mode(false);status.textContent='빈 문구는 게시할 수 없습니다.';blank.input.focus();return;}
        const changes=fields.filter(f=>f.source!==f.input.value).map(f=>({index:f.index,source:f.source,text:f.input.value}));
        if(changes.length>1000||changes.reduce((n,c)=>n+c.source.length+c.text.length,0)>60000){
          status.textContent='변경 내용이 서버의 저장 한도를 초과했습니다.';return;
        }
        if(preview.hidden){
          preview.innerHTML=changed.map(f=>'<div class="changes"><strong>변경 전</strong><p>'+esc(f.value)+'</p><strong>변경 후</strong><p>'+esc(f.input.value)+'</p></div>').join('');
          mode(true);preview.scrollTop=0;return;
        }
        if(!confirm(name+' 변경 사항을 factai.co.kr에 지금 게시할까요?'))return;
        submit(async()=>{
          const latest=parse(await readSource(),pub);
          if(latest.length!==fields.length||latest.some((f,j)=>f.source!==fields[j].source))throw Error('source');
          const result=await request('/api/admin/published-policies/'+key,'PUT',{version:pub.version,changes});
          if(result.version!==pub.version+1)throw Error('network');
        },name+' 게시를 완료했습니다.');
      };
    }catch(error){
      if(current())loading.textContent=errorText(error);
    }
  }
  return {list,load,edit,policy};
};
