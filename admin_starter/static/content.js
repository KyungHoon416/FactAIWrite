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
  // Store only text. The public renderer recognises the same narrow link syntax.
  const linkIcon='<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M10 14l4-4m-6 1-2 2a4 4 0 0 0 6 6l3-3m1-3 2-2a4 4 0 0 0-6-6L9 8"/></svg>';
  const tools='<div class="edit-tools"><div class="find-box">'+ic(9,17)+
    '<input type="search" placeholder="문서 내 검색" aria-label="문서 내 검색" maxlength="200" autocomplete="off">'+
    '<output aria-live="polite"></output><button type="button" aria-label="이전 결과" title="이전 결과 (Shift+Enter)">↑</button>'+
    '<button type="button" aria-label="다음 결과" title="다음 결과 (Enter)">↓</button></div>'+
    '<button type="button" class="add-link" title="선택한 문구에 링크 추가 (Ctrl+K)">'+linkIcon+'링크 삽입</button></div>';
  function webAddress(value){
    const s=value.trim();
    if(!/^https?:\/\/[^/]/i.test(s)||/[\s\\\x00-\x1f\x7f]/.test(s))return '';
    try{
      const url=new URL(s);
      if(url.username||url.password)return '';
      return url.href.replaceAll('(','%28').replaceAll(')','%29');
    }catch{return '';}
  }
  function links(text){
    const items=[];
    for(const m of text.matchAll(/\[([^\[\]\n]+)\]\((https?:\/\/[^\s()]+)\)/gi)){
      const href=webAddress(m[2]);
      if(href&&m[1].trim())items.push({start:m.index,end:m.index+m[0].length,label:m[1],href});
    }
    return items;
  }
  function element(tag,cls,text){
    const el=document.createElement(tag);
    if(cls)el.className=cls;
    if(text!==undefined)el.textContent=text;
    return el;
  }
  function previewText(text){
    const p=element('p');
    let pos=0;
    for(const link of links(text)){
      const a=element('a','',link.label);
      a.href=link.href;a.target='_blank';a.rel='noopener noreferrer';
      p.append(text.slice(pos,link.start),a,element('small','url',' ↗ '+link.href));
      pos=link.end;
    }
    p.append(text.slice(pos));
    return p;
  }
  function editLink(input,existing){
    const value=input.value;
    let start=input.selectionStart,end=input.selectionEnd;
    const hit=existing||links(value).find(l=>start>=l.start&&end<=l.end);
    if(hit){start=hit.start;end=hit.end;}
    const candidate=value.trim();
    const guess=s=>webAddress(s)||(/^(?:[\w-]+\.)+[a-z]{2,}(?:[/?#].*)?$/i.test(s)?webAddress('https://'+s):'');
    if(!hit&&start===end&&guess(candidate)){start=0;end=value.length;}
    const pop=element('dialog','link-popup');
    pop.setAttribute('aria-label','하이퍼링크');
    pop.innerHTML='<form><h2>'+(hit?'링크 수정':'링크 삽입')+'</h2>'+
      '<label>표시할 문구<input name="caption" autocomplete="off" placeholder="예시 · 개인정보침해신고센터"></label>'+
      '<label>연결 주소<input name="address" required inputmode="url" autocomplete="off" placeholder="https://privacy.kisa.or.kr"></label>'+
      '<p role="alert"></p><div class="tool"><button type="button" class="unlink">링크 삭제</button>'+
      '<button type="button" class="cancel">취소</button><button class="primary">적용</button></div></form>';
    const form=pop.querySelector('form'), {caption,address}=form.elements;
    const error=pop.querySelector('[role=alert]'),unlink=pop.querySelector('.unlink');
    caption.value=hit?.label??value.slice(start,end);
    address.value=hit?.href||guess(caption.value);
    unlink.hidden=!hit;
    function apply(replacement){
      if(value.length-(end-start)+replacement.length>input.maxLength){
        error.textContent='문구의 허용 길이를 초과했습니다.';return;
      }
      input.setRangeText(replacement,start,end,'end');
      input.dispatchEvent(new Event('input',{bubbles:true}));
      pop.close();
    }
    unlink.onclick=()=>apply(hit.label);
    form.querySelector('.cancel').onclick=()=>pop.close();
    form.onsubmit=e=>{
      e.preventDefault();
      const url=guess(address.value.trim()),label=caption.value.trim()||url;
      if(!url){error.textContent='http 또는 https로 시작하는 올바른 웹 주소를 입력하세요.';address.focus();return;}
      if(/[\[\]\r\n]/.test(label)){error.textContent='문구에 대괄호나 줄바꿈을 넣을 수 없습니다.';return;}
      if(!hit&&links(value).some(l=>start<l.end&&end>l.start)){
        error.textContent='기존 링크와 겹칩니다. 링크 하나만 선택하세요.';return;
      }
      apply('['+label+']('+url+')');
    };
    pop.onclose=()=>{pop.remove();input.focus();};
    dialog.append(pop);pop.showModal();
    (caption.value?address:caption).focus();
  }
  function bindTools(form,inputs){
    const bar=form.querySelector('.edit-tools'),search=bar.querySelector('input');
    const count=bar.querySelector('output'),[prev,next,insert]=bar.querySelectorAll('button');
    let active,results=[],at=-1;
    function activate(input){
      active=input;
      insert.disabled=false;
    }
    insert.disabled=true;
    for(const input of inputs){
      input.addEventListener('focus',()=>activate(input));
      input.addEventListener('input',()=>{if(search.value)scan(false);});
    }
    function move(delta,focus){
      if(!results.length)return;
      results[at]?.input.classList.remove('found');
      at=(at+delta+results.length)%results.length;
      const {input,start}=results[at];
      input.classList.add('found');activate(input);
      count.textContent=(at+1)+' / '+results.length;
      input.scrollIntoView({block:'center',inline:'nearest'});
      if(focus)input.focus({preventScroll:true});
      input.setSelectionRange(start,start+search.value.length);
    }
    function scan(jump){
      results[at]?.input.classList.remove('found');
      const q=search.value.toLowerCase();
      results=[];at=-1;
      if(q)for(const input of inputs){
        const s=input.value.toLowerCase();
        for(let start=s.indexOf(q);start>=0;start=s.indexOf(q,start+q.length))results.push({input,start});
      }
      prev.disabled=next.disabled=!results.length;
      count.textContent=q?results.length+'건':'';
      if(jump&&results.length)move(1,false);
      if(jump&&!results.length){active=null;insert.disabled=true;}
    }
    search.oninput=()=>scan(true);
    prev.onclick=()=>move(at<0?0:-1,true);
    next.onclick=()=>move(1,true);
    insert.onclick=()=>{if(active)editLink(active);};
    form.onkeydown=e=>{
      if(e.isComposing)return;
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='f'&&!bar.hidden){
        e.preventDefault();search.focus();search.select();
      }else if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'&&!bar.hidden&&active){
        e.preventDefault();editLink(active);
      }else if(e.target===search&&e.key==='Enter'){
        e.preventDefault();move(e.shiftKey?-1:1,false);
      }
    };
    scan(false);
    return bar;
  }
  // Rebuild the original document hierarchy without importing markup or handlers.
  function documentPanel(panel,fields,outline){
    const groups=new Set(),sections=[];
    const byNode=new Map(fields.map(f=>[f.node,f]));
    function copy(source,target){
      if(source.nodeType===Node.TEXT_NODE){
        const f=byNode.get(source);
        if(!f)return;
        const wrap=element('div','edit-field'),input=element('textarea'),chips=element('div','field-links');
        f.input=input;
        input.rows=1;input.maxLength=12000;input.value=f.value;
        input.setAttribute('aria-label','문구 '+(f.index+1));
        function update(){
          wrap.classList.toggle('changed',input.value!==f.value);
          chips.replaceChildren();
          for(const link of links(input.value)){
            const item=element('button','edit-chip');
            item.type='button';item.title=link.href;item.innerHTML=linkIcon;
            item.append(element('span','',link.label+' · '+new URL(link.href).host));
            item.onclick=()=>editLink(input,link);
            chips.append(item);
          }
        }
        wrap.append(input,chips);target.append(wrap);
        if(target.matches('td')&&/^(?:https?:\/\/|www\.|[a-z0-9-]+\.[a-z0-9-]+\.)\S+$/i.test(f.source)){
          const shortcut=element('button','field-link');
          shortcut.type='button';shortcut.innerHTML=linkIcon;
          shortcut.title='이 주소에 링크 추가';
          shortcut.setAttribute('aria-label',f.source+' 링크 추가');
          shortcut.onclick=()=>{input.select();editLink(input);};
          wrap.append(shortcut);
        }
        input.addEventListener('input',()=>{update();size(input);});
        update();return;
      }
      if(source.matches('nav,script,style,template,[hidden]'))return;
      if(source.hasAttribute('data-operator')){
        const note=element('span','operator-note',source.textContent);
        note.title='운영자 정보에서 별도로 관리하는 항목입니다.';
        target.append(note);return;
      }
      let block=target;
      const tag=source.localName;
      if(['h1','h2','h3','h4','p','table','thead','tbody','tr','td','th','aside'].includes(tag)){
        block=element(tag==='aside'?'div':tag,'doc-'+tag);
        if(tag==='table'){
          const frame=element('div','doc-table-wrap');
          frame.append(block);target.append(frame);
        }else target.append(block);
      }
      for(const child of source.childNodes)copy(child,block);
      if(tag==='p'&&block.children.length>1)block.classList.add('doc-inline');
      if(tag==='h1'||tag==='h2'){
        const button=element('button'),inputs=[...block.querySelectorAll('textarea')];
        if(!inputs.length)return;
        const title=()=>button.textContent=inputs.map(t=>t.value).join('').trim()||'제목 없음';
        title();block.oninput=title;button.type='button';
        const section={block,button};
        button.onclick=()=>{block.scrollIntoView({block:'start'});activate(section);};
        sections.push(section);outline.append(button);
      }
    }
    function activate(section){
      if(!section||section.button.hasAttribute('aria-current'))return;
      outline.querySelector('[aria-current]')?.removeAttribute('aria-current');
      section.button.setAttribute('aria-current','true');
      const b=section.button;
      if(b.offsetLeft<outline.scrollLeft||b.offsetLeft+b.offsetWidth>outline.scrollLeft+outline.clientWidth)
        outline.scrollLeft=b.offsetLeft-10;
      if(b.offsetTop<outline.scrollTop||b.offsetTop+b.offsetHeight>outline.scrollTop+outline.clientHeight)
        outline.scrollTop=b.offsetTop-12;
    }
    for(const f of fields){
      const root=f.node.parentElement.closest('.legal-heading,.legal-copy');
      groups.add(root);
    }
    for(const root of groups)copy(root,panel);
    for(const table of panel.querySelectorAll('table')){
      const headers=table.querySelectorAll('thead textarea');
      headers.forEach((heading,i)=>{
        const sync=()=>{
          for(const row of table.querySelectorAll('tbody tr')){
            if(row.cells[i])row.cells[i].dataset.caption=heading.value;
          }
        };
        heading.addEventListener('input',sync);sync();
      });
    }
    panel.onscroll=()=>{
      const y=panel.getBoundingClientRect().top+50;
      activate(sections.findLast(s=>s.block.getBoundingClientRect().top<=y)||sections[0]);
    };
    activate(sections[0]);
    function size(input){
      input.style.height='auto';
      input.style.height=(input.scrollHeight+2)+'px';
    }
    let width=0;
    function resize(){
      if(!panel.clientWidth||width===panel.clientWidth)return;
      width=panel.clientWidth;
      for(const f of fields)f.input.style.height='auto';
      const heights=fields.map(f=>f.input.scrollHeight+2);
      fields.forEach((f,i)=>f.input.style.height=heights[i]+'px');
    }
    resize();
    const observer=new ResizeObserver(resize);
    observer.observe(panel);
    dialog.addEventListener('close',()=>observer.disconnect(),{once:true});
  }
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
    form.addEventListener('input',e=>{
      if(e.target.type==='search')return;
      dirty=true;status.textContent='';
    });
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
      ${tools}
      <label>내용<textarea name="body" required maxlength="60000">${esc(previous?.body)}</textarea></label>
      <div class="post-links"></div>
      <div class="notice">관리자 전용 문서로 저장됩니다. 사용자에게 공개된 약관을 변경하려면 해당 약관의 수정 버튼을 이용하세요.</div>
      <p role="alert"></p><div class="tool"><button type="button" class="cancel">취소</button><button class="primary">저장</button></div>
    </form>`);
    const {form,status,submit}=setup();
    const body=form.elements.body;
    bindTools(form,[body]);
    const updateLinks=()=>{
      const output=form.querySelector('.post-links');
      output.replaceChildren();
      for(const link of links(body.value)){
        const a=element('a','',link.label+' ↗');
        a.href=link.href;a.target='_blank';a.rel='noopener noreferrer';
        const change=element('button','link','링크 수정');
        change.type='button';change.onclick=()=>editLink(body,link);
        output.append(a,change);
      }
    };
    body.addEventListener('input',updateLinks);updateLinks();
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
      fields.push({index,source:n.data,value:old?.text??n.data,node:n});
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
        const response=await fetch('https://factaiwrite.web.app/'+path,{cache:'no-store'});
        if(!response.ok)throw Error(String(response.status));
        return response.text();
      };
      const [html,pub]=await Promise.all([readSource(),request('/api/published-policies/'+key)]);
      if(!current())return;
      const fields=parse(html,pub);
      show(name+' 수정',`<form class="policy-form">
        ${tools}
        <div class="doc-layout">
          <div class="doc-outline" aria-label="목차"><strong>문서 목차</strong></div>
          <div class="editor-fields"></div>
        </div>
        <div class="editor-fields preview" hidden></div>
        <p role="alert"></p><div class="tool editor-footer">
        <div class="edit-count">공개 버전 ${Number(pub.version)} · <b>변경 없음</b></div>
        <button type="button" class="cancel">취소</button>
        <button type="button" class="back" hidden>계속 수정</button><button class="primary">변경 내용 확인</button></div>
      </form>`);
      const {form,status,submit}=setup(),panel=form.querySelector('.editor-fields'),preview=form.querySelector('.preview');
      const back=form.querySelector('.back'),save=form.querySelector('.primary'),layout=form.querySelector('.doc-layout');
      dialog.classList.add('policy-editor');
      const hint=element('span','edit-hint','본문이나 표를 눌러 수정하고, 문구를 선택해 링크를 넣으세요.');
      dialog.querySelector('.row h2').after(hint);
      documentPanel(panel,fields,form.querySelector('.doc-outline'));
      const bar=bindTools(form,fields.map(f=>f.input));
      const count=form.querySelector('.edit-count b');
      panel.addEventListener('input',()=>{
        const n=fields.filter(f=>f.input.value!==f.value).length;
        count.textContent=n?n+'곳 수정':'변경 없음';
      });
      function mode(review){
        hint.textContent=review?'수정한 문구와 연결 주소를 게시 전에 확인하세요.':'본문이나 표를 눌러 수정하고, 문구를 선택해 링크를 넣으세요.';
        preview.hidden=back.hidden=!review;layout.hidden=bar.hidden=review;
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
          preview.replaceChildren();
          for(const f of changed){
            const card=element('div','changes');
            card.append(element('strong','','변경 전'),previewText(f.value),element('strong','','변경 후'),previewText(f.input.value));
            preview.append(card);
          }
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
      else if(id===sequence&&dialog.open){
        const status=dialog.querySelector('[role=alert]');
        if(status)status.textContent='편집기를 열 수 없습니다. 닫고 다시 시도해 주세요.';
      }
    }
  }
  return {list,load,edit,policy};
};
