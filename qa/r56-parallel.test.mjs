// This suite never invokes web_starter or the local supplemental rule adapter.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { analyzeBatch, archive, validate } from '../scripts/r56-parallel.mjs';

const sample = {text:'직원은 명단을 사전에 미리 확인했습니다.',genre:'general'};
const local = existsSync(archive) ? {} : {skip:'Set R56_ZIP to the supplied HWT_FULL_v5_r56.zip'};
const read = name => JSON.parse(execFileSync('unzip', ['-p', archive, 'HWT_WORK_HANDOFF/verification/' + name + '.json']));

test('validate code points and reject invalid requests before starting workers', () => {
  assert.equal([...validate({text:'가'.repeat(999)+'😀'})[0]].length, 1000);
  for (const req of [null, {text:'가'.repeat(1001)}, {text:'  '}, {text:'\uD800'},
                     {...sample,genre:'other'}, {...sample,required:['누락']}, {...sample,required:['']}]) {
    assert.throws(() => validate(req));
  }
});

test('a different ZIP cannot start inference', async () => {
  await assert.rejects(analyzeBatch([sample], {zip:fileURLToPath(import.meta.url)}), /SHA-256/);
});

test('all networks cover the supplied examples without changing any native R56 audit', local, async t => {
  const fixtures = read('samples'), expected = read('results56');
  assert.equal(fixtures.length, 33);
  const batch = await analyzeBatch(fixtures.map(({text, genre}) => ({text, genre})),
                                   {all:true, reference:true, timeout:180000});
  const covered = new Set();
  for (const [i, {audit56, retry40, review45, integration, reference}] of batch.entries()) {
    await t.test('R56 example ' + (i+1), () => {
      assert.ok(isDeepStrictEqual(audit56, expected[i]), 'golden audit56 mismatch');
      assert.ok(isDeepStrictEqual({audit56, retry40, review45}, reference), 'serial result mismatch');
      assert.equal(integration.counts.networks,59);
      assert.equal(integration.preview,audit56.preview);
      assert.deepEqual(integration.previewIds,audit56.previewIds);
      for (const [name,run] of Object.entries(integration.models)) if (run.document>0) covered.add(name);
      for (const row of integration.rows) {
        for (const c of row.candidates) {
          if (c.state==='held') assert.equal(c.target,undefined);
          if (c.state==='selected') assert.ok(c.nativeIds.some(id=>audit56.previewIds.includes(id)));
          if (c.state==='inspect') {
            assert.ok(!row.locked && !audit56.rows[row.n-1].changed);
            assert.ok(integration.reviewIds.includes(c.id));
          }
        }
      }
    });
  }
  assert.equal(covered.size,59,'registered-key checks alone do not count as document runs');
  assert.ok(batch.some(item=>item.integration.counts.concurrentMs>0));
  assert.ok(batch.some(item => item.ms.concurrent > 0), 'no observed three-way overlap');
  const total = name => batch.reduce((n,row) => n + row.counts[name], 0);
  assert.equal(total('options'), 262);
  assert.equal(total('selected'), 143);
  assert.equal(total('review'), 130);
  assert.equal(batch.flatMap(row => row.audit56.added56).length, 10);
});

test('the combined review preserves positions, protected input, native holds and code points', local, async () => {
  const text='저는 동료의 의견을 듣는 것을 중요하게 생각합니다.';
  const suggestion='저는 동료의 의견을 듣는 것을 중요하게 여깁니다.';
  const inputs=[{text},{text,required:['중요하게 생각합니다']},{text:'“'+text+'”'},
    {text:text+' '+text},{text:'🙂 '+text},{text:'가'.repeat(999)+'.'},{text}];
  const results=await analyzeBatch(inputs.map(r=>({...r,genre:'resume'})),{all:true,timeout:120000});
  const joined=results.map(r=>r.integration);
  assert.equal(joined[0].preview,text);
  assert.equal(joined[0].reviewPreview,suggestion);
  assert.equal(joined[0].counts.inspect,1);
  assert.equal(joined[0].counts.networks,59);
  assert.ok(joined[0].counts.checkOnly>0);
  for (const i of [1,2,5]) assert.equal(joined[i].reviewPreview,inputs[i].text);
  assert.equal(joined[3].reviewPreview,suggestion+' '+suggestion);
  assert.equal(joined[3].reviewIds.length,2);
  assert.equal(joined[4].reviewPreview,'🙂 '+suggestion);
  assert.deepEqual(joined[0].rows,joined[6].rows);
  assert.deepEqual(joined[0].reviewIds,joined[6].reviewIds);
});

test('parallel outputs feed the original ranker once, with no re-generation after the join', local, async () => {
  // cProfile can miss the scoped rank56 copy on CPython 3.12, and the
  // original path filter misses Windows paths. Use the service's exact
  // function-entry counters when available. Preserve the 3.11 profiler test.
  const venv=fileURLToPath(new URL('../.venv/bin/python',import.meta.url));
  const python=process.env.R56_PYTHON || (existsSync(venv)?venv:'python3');
  const monitor=process.env.R56_PLATFORM_QA==='1' ||
    Number(execFileSync(python,['--version'],{encoding:'utf8'}).split('.')[1])>=12;
  const measure = monitor ? (await import('../scripts/r56-platform.mjs')).analyzeBatch : analyzeBatch;
  const [result] = await measure([sample], {trace:true});
  const {audit56, counts} = result;
  const trace = monitor ? result.observedTrace : result.trace;
  if(monitor)assert.equal(counts.rank56Calls,1);
  assert.ok(trace.diagnosis['signals14.margin'] > 0);
  assert.equal(trace.phrases['audit48.generate'], 1);
  assert.equal(trace.structureAndJoin['audit48.generate'], undefined);
  assert.equal(trace.structureAndJoin['audit48.rank56'], 1);
  assert.equal(counts.changed, 1);
  assert.equal(audit56.preview, '직원은 명단을 미리 확인했습니다.');
});

test('repeat positions, protected terms, quotations and the 1,000-character boundary', local, async () => {
  const jobs = [{text:sample.text+' '+sample.text}, {...sample,required:['사전에 미리']},
    {text:'“'+sample.text+'”'}, {text:'가'.repeat(999)+'.'}, sample];
  const batch = await analyzeBatch(jobs, {reference:true});
  for (const {audit56,reference} of batch) assert.ok(isDeepStrictEqual(audit56, reference.audit56));
  assert.equal(batch[0].counts.sentences, 2);
  for (const i of [1,2,3]) assert.equal(batch[i].audit56.preview, jobs[i].text);
  assert.notEqual(batch[4].audit56.preview, sample.text);
});

test('a timeout aborts the batch without returning partial results', local, async () => {
  await assert.rejects(analyzeBatch([sample], {timeout:1}), /제한 시간/);
});

test('default CLI output does not contain the input, edits or candidate text', local, () => {
  const input = {text:'고유표식TEST7319. '+sample.text};
  const script = fileURLToPath(new URL('../scripts/r56-parallel.mjs', import.meta.url));
  const raw = execFileSync(process.execPath, [script], {input:JSON.stringify(input), encoding:'utf8'});
  assert.doesNotMatch(raw,/고유표식|TEST7319|직원|명단/);
  assert.deepEqual(Object.keys(JSON.parse(raw)), ['counts','ms']);
});
