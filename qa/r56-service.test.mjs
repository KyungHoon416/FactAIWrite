import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { archive } from '../scripts/r56-parallel.mjs';
import { analyzeBatch } from '../scripts/r56-platform.mjs';
import { memberResponse, runMemberReview } from '../scripts/r56-service.mjs';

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

test('membership checks paragraph subsets and manual choices before charging',local,async()=>{
  const pair='또한 자료를 검토합니다. 또한 결과를 공유합니다.';
  const negative='측정값의 차이가 크지 안았다.';
  const input={text:'📌 회의 자료를 확인햇습니다. '+pair+'\n\n'+negative+'\n\n'+negative,genre:'general'};
  const [source]=await analyzeBatch([input],{all:true});
  const result=memberResponse(input,source);
  assert.equal(result.preview,input.text.replace('확인햇','확인했'));
  assert.equal(result.rewrite.preview,result.preview.replace('또한 결과','결과'));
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
