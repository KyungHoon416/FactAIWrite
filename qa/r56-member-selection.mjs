// Real member browser, local emulators and supplied R56 only. No clock mocking.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const text='회의 자료를 확인햇습니다. 또한 자료를 검토합니다. 또한 결과를 공유합니다.\n\n측정값의 차이가 크지 안았다.\n\n팀원과 함께 성장할수 있는 환경을 만들겠습니다.';
const basic=text.replace('확인햇','확인했').replace('성장할수','성장할 수');
const whole=basic.replace('또한 결과','결과');
const manual=value=>value.replace('안았다','않았다');
const intentOnly='측정값의 차이가 크지 안았다.';
const clean='회의는 오후 2시에 시작합니다.';
const pair='또한 자료를 검토합니다. 또한 결과를 공유합니다.';
const guarded='아이를 안았다. “측정값의 차이가 크지 안았다.”';
const double='📌 2026년 12월 19일\n\n'+intentOnly+'\n\n'+intentOnly;
const sameParagraph='업무 자료를 확인햇습니다. '+intentOnly;

// Exercise only the health boundary with simulated replies. The account is
// an emulator member and we never send a document to a legacy endpoint.
export async function checkRoutes({page,origin,requests}){
  const tab=await page.context().newPage();
  const health=await page.evaluate(()=>window.HWTServiceHealth);
  const missing={...health};
  delete missing.review_engine;
  try{
    for(const path of ['/pages/editor/#editor','/pages/editor']){
      const reply=await tab.goto(origin+path);
      assert.equal(reply.status(),200);
      await tab.waitForFunction(()=>window.HWTPortal?.canReview() && window.HWTEditor?.usesR56);
      assert.equal(tab.url(),origin+'/#editor');
      assert.ok(await tab.locator('#source').isEditable());
      assert.equal(requests.length,0);
      await tab.goto('about:blank');
    }
    console.log('PASS local editor bookmarks use the same member gateway');
    let response;
    await tab.route(origin+'/api/health',route=>route.fulfill(response));
    for(const reply of [
      {json:missing},{json:{...health,review_engine:'unsupported'}},
      {json:{...health,status:'down'}},{contentType:'application/json',body:'{'}
    ]){
      response=reply;
      await tab.goto(origin+'/#editor');
      await tab.waitForFunction(()=>window.HWTAuth?.ready);
      const error=tab.locator('#input-error');
      assert.ok(await error.isVisible());
      assert.ok((await error.textContent()).includes('전송하지 않았습니다'));
      assert.ok(await tab.locator('#review').isDisabled());
      assert.equal(requests.length,0);
      await tab.goto('about:blank');
    }
    response={json:{...health,review_engine:'legacy'}};
    await tab.goto(origin+'/#editor');
    await tab.waitForFunction(()=>window.HWTPortal?.canReview());
    assert.equal(await tab.evaluate(()=>window.HWTEditor.usesR56),false);
    await tab.locator('#source').fill(clean);
    await tab.locator('#review').click();
    await tab.locator('#confirm-review').waitFor();
    await tab.keyboard.press('Escape');
    assert.equal(requests.length,0);
    console.log('PASS missing, unknown, unavailable and malformed health, explicit legacy consent cancelled');
  }finally{
    await tab.close();
  }
}

export async function checkSelections({page,submit,hour,failures}) {
  const $=selector=>page.locator(selector);
  const intent=$('.r56-intent button'), first=$('#list [role=checkbox]').first();
  const rewrite=$('#r56-whole'), sentence=$('#r56-basic');
  const paragraphs=$('#r56-blocks article');
  const pressed=async(button,on)=>assert.equal(await button.getAttribute('aria-pressed'),String(on));
  const preview=async value=>assert.ok(await $('#preview').textContent()===value);
  const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  async function apply(value){
    await preview(value);
    await $('#accept').click();
    await $('#editor-view[data-stage="done"]').waitFor();
    await preview(value);
    assert.equal(await $('#list [role=checkbox],.r56-member button:enabled,.r56-tabs button:enabled').count(),0);
  }
  async function mixed(data,keepFirst){
    assert.ok(data.rewrite.preview===whole);
    assert.equal(data.choices.length,1);
    await pressed(intent,false);
    await sentence.click();
    await pressed(sentence,true);
    assert.equal(await $('#total').textContent(),'3');
    async function capture(mode){
      if(hour || !process.env.R56_SCREENSHOTS)return;
      await $('#portal-live').waitFor({state:'hidden'});
      const size=keepFirst?'mobile':'desktop';
      const path=join(process.env.R56_SCREENSHOTS,'member-'+mode+'-'+size+'.png');
      await $('#editor-view').screenshot({path,animations:'disabled'});
    }
    await capture('sentence');
    await first.press('Space');
    const excluded=basic.replace('확인했','확인햇');
    await preview(excluded);
    await rewrite.click();
    await pressed(rewrite,true);
    assert.equal(await paragraphs.count(),3);
    assert.equal(await $('#list [role=checkbox],#review-filters button').count(),0);
    await preview(whole);
    const original=paragraphs.first().locator('.r56-pair p').first();
    const proposed=paragraphs.first().locator('.r56-pair p').last();
    assert.ok(await original.textContent()===text.split('\n')[0]);
    assert.ok(await proposed.textContent()===whole.split('\n')[0]);
    await fits();
    await capture('paragraph');
    const toggle=paragraphs.first().getByRole('button');
    await toggle.click();
    await pressed(toggle,false);
    const partial=basic.replace('확인했','확인햇');
    await preview(partial);
    await intent.click();
    await pressed(intent,true);
    await preview(manual(partial));
    await toggle.press('Enter');
    await preview(manual(whole));
    await sentence.click();
    await preview(manual(excluded));
    await first.press('Enter');
    await preview(manual(basic));
    const spelling=$('#review-filters button').filter({hasText:'맞춤법'});
    await spelling.click();
    await intent.click();
    await pressed(spelling,true);
    assert.equal(await $('#list [role=checkbox]').count(),1);
    await preview(basic);
    await rewrite.click();
    await preview(whole);
    await intent.click();
    if(keepFirst)await toggle.click();
    await preview(manual(keepFirst?partial:whole));
    await capture('selected');
    await apply(manual(keepFirst?partial:whole));
  }
  const cases=[
    {text,expected:basic,checkSelection:data=>mixed(data,false)},
    {text:intentOnly,expected:intentOnly,checkSelection:async()=>{
      assert.equal(await rewrite.count(),0);
      await pressed(intent,false);
      assert.ok(await $('#accept').isDisabled());
      await intent.click();
      await preview(manual(intentOnly));
      await intent.click();
      await preview(intentOnly);
      await intent.press('Space');
      await apply(manual(intentOnly));
    }},
    {text,expected:basic,checkSelection:data=>mixed(data,true),mobile:true},
    {text:clean,expected:clean,checkSelection:async()=>{
      assert.equal(await $('.r56-tabs,.r56-intent,#r56-blocks').count(),0);
      assert.ok(await $('#accept').isDisabled());
      await preview(clean);
    }},
    {text:pair,expected:pair,checkSelection:async()=>{
      const alternative=pair.replace('또한 결과','결과');
      assert.equal(await $('#total').textContent(),'1');
      await pressed(rewrite,true);
      await preview(alternative);
      assert.equal(await $('#editor-view.no-suggestions').count(),0);
      assert.ok(await rewrite.isVisible());
      await rewrite.click();
      await preview(alternative);
      const toggle=paragraphs.first().getByRole('button');
      await toggle.click();
      await preview(pair);
      await toggle.click();
      await sentence.click();
      await preview(pair);
      await rewrite.click();
      await apply(alternative);
    }},
    {text:guarded,expected:guarded,checkSelection:async()=>{
      assert.equal(await intent.count(),0);
      assert.equal(await rewrite.count(),0);
    }},
    {text:double,expected:double,checkSelection:async()=>{
      assert.equal(await intent.count(),2);
      await intent.last().click();
      await apply(double.slice(0,-intentOnly.length)+manual(intentOnly));
    }},
    {text:'업무 자료를 확인햇습니다.',expected:'업무 자료를 확인했습니다.',checkSelection:async()=>{
      assert.equal(await rewrite.textContent(),'문단별 비교');
      await rewrite.click();
      await paragraphs.first().getByRole('button').click();
      await preview('업무 자료를 확인햇습니다.');
      await sentence.click();
      await apply('업무 자료를 확인했습니다.');
    }},
    {text:sameParagraph,expected:sameParagraph.replace('확인햇','확인했'),checkSelection:async()=>{
      await intent.click();
      await rewrite.click();
      const toggle=paragraphs.first().getByRole('button');
      await toggle.click();
      await preview(manual(sameParagraph));
      assert.equal(await toggle.textContent(),'직접 선택만 반영');
      await intent.click();
      await preview(sameParagraph);
      assert.equal(await toggle.textContent(),'원문 유지');
      await intent.click();
      await apply(manual(sameParagraph));
    }}
  ];
  const token=()=>page.evaluate(async()=>{
    const info=await window.HWTAuth.user.getIdTokenResult();
    return {issued:Date.parse(info.issuedAtTime),expires:Date.parse(info.expirationTime)};
  });
  const initial=await token(), started=performance.now();
  const runs=hour?61:cases.length;
  for(let i=0;i<runs;i++){
    if(hour && i){
      const until=started+i*60000;
      while(performance.now()<until)await delay(Math.ceil(until-performance.now()));
    }
    const row=cases[i%cases.length];
    await page.setViewportSize(row.mobile?{width:390,height:844}:{width:1280,height:960});
    await submit('selection-'+(i+1),row.text,'general',{...row,cancel:i===0});
    assert.equal(await $('.r56-member,.r56-tabs,.edits.r56-whole').count(),0);
    assert.deepEqual(failures,[]);
    if(hour)console.log('PROGRESS',i+1,'elapsedMs',Math.round(performance.now()-started));
  }
  const now=await token(), durationMs=Math.round(performance.now()-started);
  const tokenRenewed=now.issued>initial.issued && now.expires>Date.now();
  if(hour){
    assert.ok(durationMs>=3600000);
    assert.ok(tokenRenewed);
  }
  return {durationMs,tokenRenewed};
}

export async function confirmPlan(page,text,plan){
  const notice=page.locator('.r56-composition-check');
  assert.equal(await notice.count(),Number(Boolean(plan.composition_check)));
  if(plan.composition_check){
    assert.equal(plan.status,'review');
    assert.ok(await notice.isVisible());
    assert.equal(await page.locator('#preview').textContent(),text);
    assert.equal(await page.locator('#r56-blocks button[aria-pressed=true]').count(),0);
    assert.equal(await page.locator('#r56-blocks .r56-block-title button:enabled').count(),0);
    await notice.getByRole('button').click();
  }else assert.equal(plan.status,'pass');
  assert.equal(await page.locator('#preview').textContent(),plan.preview);
}

export async function checkCombinations(page,text,data){
  const $=selector=>page.locator(selector);
  const proposal=data.rewrite.preview;
  // The same paragraphs can have different sentence counts after a
  // split. Check each user-selectable combination against whole lines.
  const parts=text.split(/(\n+)/), next=proposal.split(/(\n+)/);
  assert.equal(parts.length,next.length);
  const changed=parts.flatMap((s,i)=>s===next[i]?[]:[i]);
  const toggles=$('#r56-blocks .r56-block-title button');
  assert.equal(await toggles.count(),changed.length);
  assert.equal(2**changed.length,data.rewrite.combinations);
  let mask=0;
  for(let i=1;i<=data.rewrite.combinations;i++){
    const n=i%data.rewrite.combinations;
    const off=n^(n>>1); // Gray code returns to all selected in one last click.
    await toggles.nth(Math.log2(mask^off)).click();
    const lines=next.slice();
    changed.forEach((k,j)=>{if(off&(1<<j))lines[k]=parts[k];});
    assert.ok(await $('#preview').textContent()===lines.join(''));
    mask=off;
  }
}

// Replay code-point offsets independently, including author-approved choices.
function replay(src,edits){
  const chars=[...src];
  let cursor=chars.length;
  for(const edit of edits.toSorted((a,b)=>b.start-a.start)){
    assert.ok(edit.end<=cursor && edit.start>=0 && edit.start<edit.end);
    assert.ok(chars.slice(edit.start,edit.end).join('')===edit.original);
    chars.splice(edit.start,edit.end-edit.start,...edit.replacement);
    cursor=edit.start;
  }
  return chars.join('');
}

// Read the existing four-document evaluation set outside Git. Only input text
// and genre reach the editor. Expected results never reach the R56 workers.
export async function checkCorpus({page,submit}){
  const corpus=JSON.parse(readFileSync(0,'utf8').replace(/^\uFEFF/,''));
  assert.deepEqual(corpus.map(c=>c.genre).sort(),['academic','business','general','resume']);
  const stats={basic:0,paragraph:0,manual:0,controls:0,rewrites:0,style:0,styledParagraphs:0,
    structural:0,includingAlternatives:0,combinations:0,linked:0,alternatives:0};
  const $=selector=>page.locator(selector);
  for(const {genre,src,clean,edits} of corpus){
    assert.equal([...src].length,500);
    assert.equal(edits.length,3);
    assert.ok(edits.every(([from,to])=>from!==to && src.split(from).length===2));
    const expected=mask=>edits.reduce((s,[from,to],i)=>mask & (1<<i)?s.replace(from,to):s,src);
    assert.ok(expected(7)===clean);
    await submit('mixed-'+genre,src,genre,{checkSelection:async data=>{
      const manual=data.choices.filter(c=>c.rule!=='rank56_review');
      await $('#r56-basic').click();
      // Check the entire preview, including unchanged numbers, names and spacing.
      const mask=[0,1,2,3,4,5,6,7].find(value=>expected(value)===data.preview);
      assert.ok(mask!==undefined);
      const basic=edits.filter((_,i)=>mask & (1<<i)).length;
      assert.equal(data.edits.length,basic);
      stats.basic+=basic;
      const rows=$('#list [role=checkbox]');
      for(const row of await rows.all())await row.click();
      assert.ok(await $('#preview').textContent()===src);
      for(const row of await rows.all())await row.click();
      assert.ok(await $('#preview').textContent()===data.preview);
      assert.ok(data.rewrite);
      const plan=data.rewrite;
      await $('#r56-whole').click();
      await confirmPlan(page,src,plan);
      const checkNotice=async option=>{
        const notice=$('.r56-composition-check');
        assert.equal(await notice.count(),Number(Boolean(option.composition_check)));
        if(option.composition_check)assert.ok(await notice.isVisible());
      };
      await checkNotice(plan);
      await checkCombinations(page,src,data);
      stats.rewrites++;
      stats.combinations+=plan.combinations;
      // The first two rounds have a fixed gold text. Check every character
      // independently of the optional discourse edits.
      const optional=new Set(['decoder47_adverb','decoder47_place','decoder42_pause',
        'decoder47_nominal','decoder47_parallel','transformer15_dimension','flow_pair','flow_break',
        'decoder47_schedule','transformer15_process','flow_short','layout_frame',
        'layout_purpose','layout_observe','layout_anchor','layout_object','decoder47_coord',
        'layout_companion','layout_count','layout_joint','layout_standard','layout_setting',
        'layout_pace','layout_relation','layout_interval','layout_date','layout_unit',
        'clause_topic','clause_subject','clause_steps','clause_work','clause_report','clause_event','clause_definition','clause_parallel']);
      const picker=$('#r56-variants');
      const alternatives=plan.alternatives||[];
      const structure=({edits})=>edits.filter(e=>optional.has(e.rule) && (e.n!==e.last ||
        e.replacement.includes('. ') && !e.original.includes('. ') ||
        e.rule==='clause_subject' || e.rule==='clause_topic'))
        .map(e=>src.slice(0,e.start).split('\n').length);
      stats.structural+=new Set(structure(plan)).size;
      stats.includingAlternatives+=new Set([plan,...alternatives].flatMap(structure)).size;
      assert.equal(await picker.count(),alternatives.length?1:0);
      const previews=new Set([src,data.preview,plan.preview]);
      for(const [i,other] of alternatives.entries()){
        assert.ok(!previews.has(other.preview));
        previews.add(other.preview);
        assert.equal(replay(src,other.edits),other.preview);
        assert.equal(replay(src,[...other.edits.filter(e=>!optional.has(e.rule)),...manual]),clean);
        await picker.selectOption(String(i+1));
        await confirmPlan(page,src,other);
        await checkNotice(other);
        await checkCombinations(page,src,{rewrite:other});
        stats.combinations+=other.combinations;
        stats.alternatives++;
        const first=$('#r56-blocks .r56-block-title button').first();
        await first.click();
        const partial=await $('#preview').textContent();
        await picker.selectOption('0');
        assert.equal(await $('#preview').textContent(),plan.preview);
        await picker.selectOption(String(i+1));
        assert.equal(await $('#preview').textContent(),partial);
        await first.click();
        await picker.selectOption('0');
      }
      await checkNotice(plan);
      const links=plan.edits.filter(e=>e.n!==e.last);
      for(const e of links){
        assert.equal(e.last,e.n+1);
        assert.ok(!e.original.includes('\n'));
        assert.ok(!data.choices.some(choice=>choice.n>=e.n && choice.n<=e.last));
        assert.ok(!links.some(other=>other!==e && other.n<=e.last && other.last>=e.n));
      }
      stats.linked+=links.length;
      if(plan.inflection_check){
        const warnings=await $('.r56-tense-check').all();
        assert.ok(warnings.length>0);
        for(const warning of warnings)assert.ok(await warning.isVisible());
      }
      const target=plan.edits.filter(e=>!optional.has(e.rule));
      assert.ok(replay(src,[...target,...manual])===clean);
      stats.paragraph+=target.length-basic;
      stats.style+=plan.edits.length-target.length;
      stats.styledParagraphs+=new Set(plan.edits
        .filter(e=>optional.has(e.rule) && e.rule!=='decoder42_pause')
        .map(e=>src.slice(0,e.start).split('\n').length)).size;
      const final=replay(src,[...plan.edits,...data.choices]);
      assert.deepEqual(final.match(/[\dA-Za-z,.]*\d[\d,.]*|[a-zA-Z]+|\n+/g),
        clean.match(/[\dA-Za-z,.]*\d[\d,.]*|[a-zA-Z]+|\n+/g));
      for(const button of await $('.r56-intent button').all()){
        assert.equal(await button.getAttribute('aria-pressed'),'false');
        await button.click();
      }
      stats.manual+=manual.length;
      assert.ok(await $('#preview').textContent()===final);
      if(alternatives.length && data.choices.length){
        await picker.selectOption('1');
        assert.equal(await $('#preview').textContent(),replay(src,[...alternatives[0].edits,...data.choices]));
        await picker.selectOption('0');
        assert.equal(await $('#preview').textContent(),final);
      }
      await $('#accept').click();
      await $('#editor-view[data-stage="done"]').waitFor();
      assert.ok(await $('#preview').textContent()===final);
      if(alternatives.length)assert.ok(await picker.isDisabled());
    }});
    await submit('control-'+genre,clean,genre,{expected:clean,checkSelection:async data=>{
      assert.equal(data.edits.length,0);
      assert.equal(data.preview,clean);
      if(data.rewrite){
        // A spelling control can still have repeated endings. Only a
        // separately verified style preview may differ from the control.
        assert.ok(data.audit56.rows.filter(r=>r.issues.includes('ending')).length>=3);
        assert.equal(data.rewrite.extended_search,true);
        assert.equal(data.rewrite.status,'pass');
        assert.ok(!data.rewrite.composition_check);
        assert.ok(data.rewrite.edits.every(e=>e.state==='pass' && e.edit_type==='style'));
        assert.equal(await $('#preview').textContent(),data.rewrite.preview);
        assert.ok(await $('.r56-style-note').isVisible());
        await checkCombinations(page,clean,data);
        await $('#r56-basic').click();
      }
      assert.ok(data.choices.every(c=>c.rule==='rank56_review'));
      assert.equal(await $('.r56-intent button[aria-pressed=false]').count(),data.choices.length);
      assert.ok(await $('#accept').isDisabled());
      assert.equal(await $('#preview').textContent(),clean);
      stats.controls++;
    }});
  }
  assert.equal(stats.basic+stats.paragraph+stats.manual,12);
  return stats;
}
