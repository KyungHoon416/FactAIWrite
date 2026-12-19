import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { archive } from '../scripts/r56-parallel.mjs';
import { analyzeBatch } from '../scripts/r56-platform.mjs';
import { memberResponse, runMemberReview } from '../scripts/r56-service.mjs';
import { recommendedRewrite } from '../web_starter/static/r56-editor.mjs';

const local = existsSync(archive) ? {} : { skip:'Supply R56_ZIP for real inference' };
const aborted = { name:'AbortError', message:'R56 review aborted' };

test('member boundary rejects metadata, bad fields and untrusted abort reasons', async () => {
  for (const payload of [
    { text:'비공개', uid:'unused' }, { text:'가'.repeat(1001) }, { text:' ' },
    { text:'비공개', genre:'unknown' }, { text:'비공개', required:['다른 단어'] }
  ]) {
    await assert.rejects(runMemberReview(payload), { message:'R56 review unavailable' });
  }
  await assert.rejects(runMemberReview({text:'비공개'}, AbortSignal.abort('비공개')), aborted);
});

test('only verified R56 output can be returned for a member charge', local, async () => {
  const input = {
    text:'📃 문서입니다. 직원은 명단을 사전에 미리 확인했습니다. 업무 자료가 준비되엇습니다. 검토 내역을 확인햇습니다.',
    genre:'general', required:['문서입니다']
  };
  const [native] = await analyzeBatch([input], { all:true });
  const data = memberResponse(input, native);
  assert.equal(data.analysis.rank56Calls, 1);
  assert.equal(data.analysis.changed, 3);
  assert.equal(data.neural_execution.models_invoked.length, data.analysis.models.document);
  assert.equal(data.preview, '📃 문서입니다. 직원은 명단을 미리 확인했습니다. 업무 자료가 준비되었습니다. 검토 내역을 확인했습니다.');
  assert.notEqual(data.preview, data.audit56.preview);
  for (const key of ['rows','preview','alternative','previewIds','warnings56','generated56','detected56']) {
    assert.deepEqual(data.audit56[key], native.audit56[key]);
    const broken = structuredClone(native);
    delete broken.audit56[key];
    assert.throws(() => memberResponse(input, broken));
  }
  // Mutate the real result, never a substitute engine. None may pass the
  // same response boundary used before usage is committed.
  for (const mutate of [
    r => { r.counts.rank56Calls = 2; },
    r => { r.audit56.rows[0].text = '다른 문장'; },
    r => { r.audit56.rows[1].n = 1; },
    r => { r.audit56.warnings56 = [0]; },
    r => { r.audit56.detected56 = [r.audit56.rows.length+1]; },
    r => { r.audit56.generated56 = r.audit56.options.length+1; },
    r => { r.audit56.previewIds = [-1]; },
    r => { r.audit56.options[r.audit56.previewIds[0]].state = 'held'; },
    r => { r.integration.models = {}; },
    r => { r.integration.counts.skipped++; },
    r => { r.integration.editor.edits[0].state = 'review'; },
    r => { r.integration.editor.edits[0].start++; },
    r => { r.integration.editor.edits[0].n = 1; },
    r => { r.integration.editor.edits.push(r.integration.editor.edits[0]); },
    r => { r.integration.editor.preview += '추가'; },
    r => { r.integration.editor.rewrite = { preview:'불일치', edits:[] }; }
  ]) {
    const broken = structuredClone(native);
    mutate(broken);
    assert.throws(() => memberResponse(input, broken));
  }
  assert.throws(() => memberResponse({...input, required:[data.edits[0].original]}, native));
  assert.throws(() => memberResponse({...input, required:['']}, native));
});

test('member recovers retained prior edits and separates meaning decisions from the initial preview',local,async()=>{
  const input={genre:'resume',text:'대학 시절 학생회에서 행사를 기획하였습니다. 학우들에게 필요한 공간을 확보하기 위하여 여러 학과와 협의하였습니다. 접수 명단을 확인하였습니다. 안내 자료를 검토하였습니다. 행사 결과를 정리하였습니다. 이 과정을 통하여 의사소통의 중요성을 배웠습니다.'};
  const [result]=await analyzeBatch([input],{all:true});
  const data=memberResponse(input,result);
  const a=result.audit56;
  assert.equal(data.preview,a.prior);
  assert.notEqual(data.preview,input.text);
  assert.notEqual(data.preview,a.preview);
  assert.ok(data.edits.some(e=>e.rule==='rank56_prior'));
  assert.ok(data.choices.length>0);
  for(const c of data.choices){
    assert.equal(c.rule,'rank56_review');
    assert.ok(a.previewIds.includes(c.id));
    assert.equal(a.options[c.id].state,'review');
    assert.equal(a.options[c.id].target,c.replacement);
    assert.equal([...input.text].slice(c.start,c.end).join(''),c.original);
    assert.ok(!data.edits.some(e=>e.start<c.end && e.end>c.start));
  }
  for(const tamper of [
    (c,r)=>{c.replacement='확인되지 않은 문장입니다.';r.text=c.replacement;},
    c=>{c.last++;},
    c=>{c.id=-1;},
    (c,r,raw)=>{raw.audit56.options[c.id].state='held';},
    (c,r,raw)=>{raw.audit56.rows[r.n-1].locked=true;}
  ]){
    const raw=structuredClone(result);
    const note=raw.integration.editor.notes.find(n=>n.kind==='rank56_review');
    tamper(note.choice,note,raw);
    assert.throws(()=>memberResponse(input,raw));
  }
});

test('a polished one-paragraph text can have a verified default without a spelling correction',local,async()=>{
  const input={genre:'general',text:'최근 들어 기후 변화에 대한 관심이 높아지고 있습니다. 이에 따라 우리 사회는 다양한 노력을 기울이고 있습니다. 특히 친환경 기술의 발전은 에너지 산업의 성장에 중요한 역할을 하고 있습니다. 앞으로 우리 모두가 힘을 모아 더 나은 사회를 만들어 나갈 수 있을 것입니다.'};
  const data=await runMemberReview(input);
  assert.equal(data.edits.length,0);
  assert.equal(data.rewrite.status,'pass');
  assert.equal(data.rewrite.paragraphs,1);
  assert.ok(data.analysis.changed>0);
  assert.notEqual(data.rewrite.preview,input.text);
  assert.ok(data.rewrite.edits.every(e=>e.state==='pass' && e.edit_type==='style'));
  assert.ok(data.analysis.rows.some(r=>r.issues.includes('종결 어미 반복')));
  assert.equal(data.analysis.rows.reduce((n,r)=>n+r.held,0),data.analysis.heldCandidates);
  assert.ok(data.analysis.rows.every(r=>!r.held || r.reasons.length));
});

test('a preference for additional edits cannot override a document hold or add manual choices',()=>{
  const data={edits:[{state:'pass'}],audit56:{rows:[{issues:[]}]},choices:Array(5).fill({})};
  assert.equal(recommendedRewrite(data),false);
  data.rewrite={status:'pass',edits:Array(5).fill({state:'pass'}),prefer_for_coverage:true};
  assert.equal(recommendedRewrite(data),true);
  data.rewrite.composition_check=true;
  assert.equal(recommendedRewrite(data),false);
  data.rewrite.status='review';
  delete data.rewrite.composition_check;
  assert.equal(recommendedRewrite(data),false);
});

test('a zero-edit draft can use separate verified style edits while unverified combinations stay off',local,async()=>{
  const input={genre:'business',text:[
    '서림기획은 소규모 전시회를 준비할 계획입니다. 첫 전시 장소는 시민 회관입니다. 관람 신청은 다음 달부터 받습니다.',
    '행사팀은 매주 회의실에서 일정을 확인합니다. 현장에 설치할 안내판을 제작합니다. 방문객에게는 행사 전날 출입 방법을 안내합니다. 참가자는 80명으로 제한하고 추가 신청은 대기 명단에 올립니다.',
    '대관료와 장비 대여 비용을 조사했습니다. 현장 배치도를 작성했습니다. 입구에 설치할 표지의 크기도 확인했습니다. 안내를 맡은 직원의 근무 시간은 바뀌지 않았습니다.'
  ].join('\n')};
  const clean={genre:'general',text:'서윤은 노란 우산을 챙겼다. 하진은 정류장에서 버스를 기다렸다. 두 사람은 저녁이 돼서야 집에서 만났다.'};
  const locked={...input,required:['서림기획','행사팀','대관료']};
  const [raw]=await analyzeBatch([input],{all:true});
  const data=memberResponse(input,raw);
  assert.equal(data.preview,input.text);
  assert.equal(data.edits.length,0);
  assert.equal(data.analysis.rank56Calls,1);
  assert.equal(data.rewrite.extended_search,true);
  assert.ok(recommendedRewrite(data));
  assert.ok(data.rewrite.edits.filter(e=>e.rule!=='decoder42_pause').length>=2);
  assert.ok(data.rewrite.edits.every(e=>e.state==='pass' && e.edit_type==='style'));
  for(const term of ['서림기획','다음 달','80명','바뀌지 않았습니다'])
    assert.ok(data.rewrite.preview.includes(term));
  const held=data.rewrite.alternatives?.find(p=>p.composition_check);
  assert.ok(held && held.edits.length>data.rewrite.edits.length);
  assert.equal(recommendedRewrite({...data,rewrite:held}),false);
  for(const src of [clean,locked]){
    const kept=await runMemberReview(src);
    assert.equal(kept.preview,src.text);
    assert.equal(kept.edits.length,0);
    assert.ok(!kept.rewrite);
  }
  const invalid=structuredClone(raw);
  invalid.integration.editor.rewrite.prefer_for_coverage=false;
  assert.throws(()=>memberResponse(input,invalid));
});

test('membership checks paragraph subsets and manual choices before charging',local,async()=>{
  const pair='또한 자료를 검토합니다. 또한 결과를 공유합니다.';
  const negative='측정값의 차이가 크지 안았다.';
  const input={text:'📌 회의 자료를 확인햇습니다. '+pair+'\n\n'+negative+'\n\n'+negative,genre:'general'};
  const [source]=await analyzeBatch([input],{all:true});
  const result=memberResponse(input,source);
  assert.equal(result.preview,input.text.replace('확인햇','확인했'));
  assert.equal(result.rewrite.preview,result.preview.replace('또한 결과','결과'));
  assert.equal(result.rewrite.prefer_for_coverage,true);
  assert.ok(recommendedRewrite(result));
  assert.equal(result.analysis.changed,2);
  assert.equal(result.choices.length,2);
  assert.notEqual(result.choices[0].start,result.choices[1].start);
  assert.equal(result.rewrite.combinations,2);
  for(const change of [
    editor=>{editor.rewrite.combinations++;},
    editor=>{editor.rewrite.status='review';},
    editor=>{editor.rewrite.composition_check=true;},
    editor=>{editor.rewrite.review_reason='판정 불일치';},
    editor=>{editor.rewrite.changed++;},
    editor=>{editor.rewrite.paragraphs++;},
    editor=>{editor.rewrite.edits.at(-1).state='held';},
    editor=>{editor.rewrite.alternatives=[structuredClone(editor.rewrite)];},
    editor=>{editor.rewrite.alternatives=[{...editor.rewrite,preview:'변경',alternatives:[]}];},
    editor=>{editor.rewrite.alternatives=[{...editor.rewrite,preview:'다른 제안'}];},
    editor=>{editor.rewrite.alternatives=[{}, {}, {}];},
    editor=>{editor.rewrite.edits.shift();editor.rewrite.preview=editor.rewrite.preview.replace('확인했','확인햇');},
    editor=>{editor.rewrite.edits[0].replacement='수정했습니다';editor.rewrite.preview=editor.rewrite.preview.replace('확인했습니다','수정했습니다');},
    editor=>{const prompts=editor.notes.filter(n=>n.choice);prompts[0].n=prompts[1].n;},
    editor=>{editor.notes.find(n=>n.choice).choice.replacement='맞았다';}
  ]){
    const modified=structuredClone(source);
    change(modified.integration.editor);
    assert.throws(()=>memberResponse(input,modified));
  }
});

test('restore layout and Unicode offsets without weakening protected spans', local, async () => {
  const text = '😀 목차  \r\n직원은 명단을 사전에 미리 확인했습니다. \n제목\t \n문서를 확인햇습니다  ';
  const required = ['제목\t \n문서를 확인햇습니다  '];
  const response = await runMemberReview({text,required});
  assert.equal(response.analysis.rank56Calls, 1);
  assert.equal(response.original, text);
  assert.equal(response.preview, text.replace('사전에 ', ''));
  assert.equal(response.edits.length, 1);
  const [edit] = response.edits;
  assert.equal([...text].slice(edit.start,edit.end).join(''), edit.original);
  assert.ok(response.preview.endsWith(required[0]));
  const suffix = '직원은 명단을 사전에 미리 확인했습니다. \n결론   ';
  const result = await runMemberReview({text:suffix});
  assert.equal(result.analysis.rank56Calls, 1);
  assert.equal(result.preview, suffix.replace('사전에 ', ''));
});

test('aborting one real review leaves the concurrent request and its workers isolated', local, async () => {
  const scratch = mkdtempSync(join(tmpdir(),'r56-member-cleanup-'));
  const keys = ['TEMP','TMP','TMPDIR'];
  const previous = keys.map(key => process.env[key]);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort('취소한 문서'), 700);
  try {
    for (const key of keys) process.env[key] = scratch;
    const text = '직원은 명단을 사전에 미리 확인했습니다.';
    const [cancelled, completed] = await Promise.allSettled([
      assert.rejects(runMemberReview({text:'취소한 문서입니다. '.repeat(60)}, controller.signal), aborted),
      runMemberReview({text, genre:'general', required:[]})
    ]);
    if (cancelled.status === 'rejected') throw cancelled.reason;
    if (completed.status === 'rejected') throw completed.reason;
    const result = completed.value;
    assert.equal(result.original, text);
    assert.equal(result.preview, '직원은 명단을 미리 확인했습니다.');
    assert.equal(result.analysis.rank56Calls, 1);
    assert.deepEqual(readdirSync(scratch), []);
  } finally {
    clearTimeout(timer);
    keys.forEach((key,i) => {
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    });
    rmdirSync(scratch);
  }
});
