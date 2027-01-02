'use strict';
// Only named UI actions are accepted. No evaluation of markup or inline scripts.
(() => {
  const simple = new Map([
    ['menu', () => $('side').classList.toggle('show')],
    ['more', () => {limit+=30; draw()}],
    ['closeBox()',closeBox], ['alerts()',live.alerts], ['settings()',live.settings],
    ['live.logout()',live.logout], ['live.readOnly()',live.readOnly],
    ['doc(-1)',()=>live.editor.edit(-1)], ['faqPreview()',faqPreview], ['reloadFaq()',live.reloadFaq],
    ['csv()',csv], ['clearPeriod()',clearPeriod], ['resetMembers()',resetMembers],
    ['clearMemberSearch()',clearMemberSearch], ['preset(7)',()=>preset(7)],
    ['switchMode(true)',()=>switchMode(true)], ['switchMode(false)',()=>switchMode(false)],
    ['go(10,tab)',()=>go(10,tab)]
  ]);
  function act(el) {
    const action=el.dataset.action;
    if(simple.has(action))return simple.get(action)();
    let hit=/^go\((\d+)(?:,(\d+))?\)$/.exec(action);
    if(hit)return go(+hit[1],Number(hit[2]||0));
    hit=/^go\(1,1,'',db\.plans\[(\d+)\]\.name\)$/.exec(action);
    if(hit)return go(1,1,'',db.plans[+hit[1]].name);
    hit=/^unit='(day|week|month)';render\(\)$/.exec(action);
    if(hit){unit=hit[1];return render()}
    hit=/^statDetail\((\d+),true\)$/.exec(action);
    if(hit)return live.stat(+hit[1]);
    hit=/^(editFAQ|toggleFAQ|memberTab|choosePlan|detail|live\.ticket|live\.editor\.(?:edit|policy))\((-?\d+)\)$/.exec(action);
    if(!hit)return;
    const i=Number(hit[2]);
    switch(hit[1]){
      case 'editFAQ': return live.editFaq(i);
      case 'toggleFAQ': return live.editFaq(i,true);
      case 'detail': return live.detail(member(i));
      case 'memberTab': return memberTab(i);
      case 'choosePlan': return choosePlan(i);
      case 'live.ticket': return live.ticket(i);
      case 'live.editor.edit': return live.editor.edit(i);
      case 'live.editor.policy': return live.editor.policy(i);
    }
  }
  document.addEventListener('click',e=>{
    const el=e.target.closest('[data-action]');
    if(el && !el.onclick && !el.disabled && !e.defaultPrevented)act(el);
  });
  document.addEventListener('keydown',e=>{
    if(e.key==='Enter' && e.target.matches('tr[data-action],svg [data-action]')){
      e.preventDefault(); act(e.target);
    }
  });
  document.addEventListener('submit',e=>{
    const f=e.target;
    if(!f.closest('main'))return;
    e.preventDefault();
    if(f.matches('.dates'))return page===0?applyDates(e):submitPeriod(f);
    const term=f.elements.q.value.trim();
    if(f.closest('#head'))return go(1,0,term);
    query=term;limit=15;
    if(page===10)render();else draw();
  });
  document.addEventListener('input',e=>{
    const el=e.target;
    if(page && el.matches('.dates input[type=date]'))el.form.preset.value='custom';
  });
  document.addEventListener('change',e=>{
    const el=e.target;
    if(el.matches('#tbl select')){filter=el.value;limit=15;return draw()}
    if(!el.closest('form.dates'))return;
    if(!page)return el.matches('select')?preset(el.value):customDate(el);
    const f=el.form;
    if(el.name==='preset')return pickPeriod(f);
    if(el.name==='kind' && el.value==='이용권 없음')f.product.value='';
    if(el.name==='product' && el.value && f.kind.value==='이용권 없음')f.kind.value='';
  });
})();
