// The same text order is used by the editor. Never insert administrator HTML.
// Links are plain [label](url) strings in the versioned text API. No HTML or relative URLs.
function policyText(text){
  const span=document.createElement('span');
  span.style.whiteSpace='pre-line';
  let pos=0;
  for(const m of text.matchAll(/\[([^\[\]\n]+)\]\((https?:\/\/[^\s()]+)\)/gi)){
    if(!m[1].trim()||/[\s\\\x00-\x1f\x7f]/.test(m[2])||/^https?:\/\/\//i.test(m[2]))continue;
    let url;
    try{url=new URL(m[2]);}catch{continue;}
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password)continue;
    const link=document.createElement('a');
    link.textContent=m[1];link.href=url.href;
    link.target='_blank';link.rel='noopener noreferrer';
    link.style.textDecoration='underline';
    span.append(text.slice(pos,m.index),link);
    pos=m.index+m[0].length;
  }
  span.append(text.slice(pos));
  return span;
}

async function applyPolicy(root,key){
  try{
    const response=await fetch('/api/published-policies/'+key,{credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(10000)});
    if(!response.ok)throw Error();
    const {changes}=await response.json();
    const nodes=[];
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    while(walker.nextNode()){
      const n=walker.currentNode, p=n.parentElement;
      if(!n.data.trim()||p.closest('script,style,nav,template,[data-operator],[hidden]'))continue;
      if(key==='traffic'?p.closest('h2,dt'):!p.closest('.legal-heading,.legal-copy'))continue;
      nodes.push(n);
    }
    if(!changes.every(c=>nodes[c.index]?.data===c.source))throw Error();
    for(const c of changes){
      const span=policyText(c.text);
      const node=nodes[c.index],anchor=node.parentElement.closest('a');
      if(anchor&&span.querySelector('a'))anchor.replaceWith(...anchor.childNodes);
      node.replaceWith(span);
    }
  }catch{
    const note=document.createElement('p');
    note.setAttribute('role','alert');
    note.textContent='최신 정책을 확인하지 못해 기본 문서를 표시합니다. 새로고침 후 다시 확인해 주세요.';
    root.prepend(note);
  }
}

export async function applyOperatorInfo(root) {
  const embedded=root.querySelector('.embedded-policy');
  const traffic=root.querySelector('#traffic-notice');
  const key=location.pathname.split('/').pop().replace(/\.html$/,'');
  const tasks=[];
  if(embedded)tasks.push(applyPolicy(embedded,'privacy-policy'));
  else if(root.matches('main.policy,main.terms'))tasks.push(applyPolicy(root,key));
  if(traffic)tasks.push(applyPolicy(traffic,'traffic'));
  await Promise.all(tasks);
  try {
    const response = await fetch('/api/operator-info', {credentials:'omit',cache:'no-store'});
    if (!response.ok) throw new Error();
    const info = await response.json();
    if (!info.operator || !info.department || !info.email) throw new Error();
    for (const field of root.querySelectorAll('[data-operator]')) {
      const key = field.dataset.operator;
      const value = key === 'contact' ? [info.department,info.email,info.phone].filter(Boolean).join(' · ') : info[key];
      field.textContent = value || field.dataset.empty || '';
    }
    for (const line of root.querySelectorAll('[data-when-operator]')) {
      line.hidden = !info[line.dataset.whenOperator];
    }
  } catch {
    const note = document.createElement('p');
    note.setAttribute('role','status');
    note.textContent = '최신 운영자 정보를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.';
    root.prepend(note);
  }
}

const legal = document.querySelector('main.policy,main.terms');
if (legal) applyOperatorInfo(legal);
