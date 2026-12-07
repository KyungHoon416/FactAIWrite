'use strict';
// Synthetic transport/contract tests. No accounts, network, or document storage.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const api = require('../web_starter/static/editor-api.js');
const clone = value => JSON.parse(JSON.stringify(value));
const digest = text => crypto.createHash('sha256').update(text).digest('hex');
const response = (data, status = 200) => ({ok: status >= 200 && status < 300, status, json: async () => clone(data)});
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return {promise, resolve}; };
const turns = () => new Promise(resolve => setImmediate(resolve));
function fixture(mode = 'off') {
  const payload = {text: '😀 실무 경험을 축적했습니다.', genre: 'general', allow_structure: false, required: [], generation_mode: mode};
  const edit = {id: '1'.repeat(24), start: 8, end: 15, original: ' 축적했습니다', replacement: ' 쌓았습니다',
    rule: 'experience', reason: '간결한 표현', structure: false, unit: 0, paragraph: 0,
    preview_start: 8, preview_end: 14, source: 'rule', default_selected: true};
  const generation = {status: mode === 'off' ? 'disabled' : 'complete', mode, attempted: 0, suggested: 0, rejected: 0, skipped: 0,
    limit: 12, max_unit_chars: 180, budget_seconds: 6, call_timeout_seconds: 2, model_version: 'style_generator_v50',
    model_sha256: mode === 'off' ? null : 'f'.repeat(64), failure: null, rejection_counts: {}, skip_counts: {},
    semantic_equivalence_verified: false, human_review_required: true};
  const composed = api.compose(payload.text, [edit]);
  const review = {version: '5.0.0', service_version: '0.2.0', generation_mode: mode, generation,
    original: payload.text, output: payload.text, preview: composed.output, source_sha256: digest(payload.text),
    genre: payload.genre, allow_structure: false, required: [], edits: composed.edits, units: [], context: {},
    checks: {forward_patch: true, reverse_patch: true}, status: 'review_required', applied: false,
    semantic_equivalence_verified: false, offset_unit: 'unicode_codepoint', changed_units: 1};
  const acceptPayload = {...payload, source_sha256: review.source_sha256, selected_ids: [edit.id]};
  const accept = {status: 'user_selected', output: composed.output, edits: composed.edits,
    checks: review.checks, applied: true, semantic_equivalence_verified: false, generation_mode: mode,
    generation: mode === 'off' ? null : generation};
  return {payload, review, acceptPayload, accept};
}

test('Unicode codepoint offsets convert to UTF-16 without splitting astral or combining text', () => {
  const text = '😀가e\u0301𐐀끝';
  assert.deepEqual(Array.from({length: 7}, (_, offset) => api.codePointToUtf16(text, offset)), [0, 2, 3, 4, 5, 7, 8]);
  for (const invalid of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, 7, '1'])
    assert.throws(() => api.codePointToUtf16(text, invalid));
});

test('actual contract review and accept preserve source and recomposed output', () => {
  const f = fixture();
  assert.equal(api.validateReview(f.review, f.payload), f.review);
  assert.equal(api.validateAccept(f.accept, f.acceptPayload, f.review), f.accept);
});

test('review rejects invalid offsets, duplicate IDs, wrong source, preview, mode and version', () => {
  const mutations = [r => r.edits[0].start = -1, r => r.edits[0].start = 1.5,
    r => r.edits[0].end = Number.MAX_SAFE_INTEGER + 1, r => r.edits[0].original = '다른 원문',
    r => r.edits[0].preview_end++, r => r.edits.push({...r.edits[0]}), r => r.preview += '변조',
    r => r.offset_unit = 'utf16', r => r.version = '6.0.0', r => r.service_version = '0.3.0',
    r => r.generation_mode = 'suggest', r => r.required = ['없는 표현'], r => r.checks.forward_patch = 'true',
    r => r.output = r.preview, r => r.applied = true, r => r.edits[0].structure = true,
    r => r.units = [null], r => r.context.diagnostics = {repeated_surface_terms: [null]},
    r => r.context.reference_and_mention_analysis = {repeated_sentences: [{text: '반복', units: null}]}];
  for (const mutate of mutations) { const f = fixture(); mutate(f.review); assert.throws(() => api.validateReview(f.review, f.payload)); }
});

test('request duplicate or missing required expressions are rejected before fetch', async () => {
  const f = fixture(); let calls = 0;
  const client = api.createClient({fetch: async () => { calls++; return response(f.review); }});
  for (const required of [['실무', '실무'], ['없음']])
    await assert.rejects(client.review({...f.payload, required}), {code: 'INVALID_REQUEST'});
  assert.equal(calls, 0);
});

test('generator overlap is permitted for review but defaults remain rule-only', () => {
  const f = fixture('suggest');
  const generated = {...f.review.edits[0], id: '2'.repeat(24), start: 0, end: Array.from(f.payload.text).length,
    original: f.payload.text, replacement: '😀 실무 경험을 쌓았습니다.', source: 'generator', rule: 'neural_generation',
    default_selected: false, preview_start: null, preview_end: null};
  f.review.edits.push(generated); Object.assign(f.review.generation, {attempted: 1, suggested: 1});
  api.validateReview(f.review, f.payload);
  assert.throws(() => api.validateSelection({...f.acceptPayload, selected_ids: f.review.edits.map(e => e.id)}, f.review), {code: 'OVERLAPPING_EDITS'});
  generated.default_selected = true;
  assert.throws(() => api.validateReview(f.review, f.payload));
});

test('nonoverlapping rule and generated proposals can be selected together', () => {
  const f = fixture('suggest');
  f.payload.text += ' 자료를 검토해서 전달했습니다.';
  const start = Array.from(f.review.original).length + 1;
  f.review.original = f.review.output = f.payload.text;
  f.review.source_sha256 = digest(f.payload.text);
  const generated = {...f.review.edits[0], id: '2'.repeat(24), start, end: Array.from(f.payload.text).length,
    original: '자료를 검토해서 전달했습니다.', replacement: '자료를 검토해 전달했습니다.', source: 'generator',
    rule: 'neural_generation', default_selected: false, preview_start: null, preview_end: null};
  f.review.preview = api.compose(f.payload.text, f.review.edits).output;
  f.review.edits.push(generated); Object.assign(f.review.generation, {attempted: 1, suggested: 1});
  api.validateReview(f.review, f.payload);
  const composed = api.compose(f.payload.text, f.review.edits);
  const payload = {...f.payload, source_sha256: f.review.source_sha256, selected_ids: f.review.edits.map(e => e.id)};
  api.validateAccept({...f.accept, output: composed.output, edits: composed.edits, generation: f.review.generation}, payload, f.review);
});

test('accept rejects stale options, duplicate or unknown IDs and mismatched model metadata', () => {
  const mutations = [p => p.selected_ids.push(p.selected_ids[0]), p => p.selected_ids = ['2'.repeat(24)],
    p => p.text += '!', p => p.genre = 'resume', p => p.generation_mode = 'suggest',
    p => p.source_sha256 = 'b'.repeat(64), p => p.required = ['실무']];
  for (const mutate of mutations) {
    const f = fixture(); mutate(f.acceptPayload);
    assert.throws(() => api.validateSelection(f.acceptPayload, f.review), {code: 'STALE_SELECTION'});
  }
  const f = fixture('suggest'); f.accept = clone(f.accept); f.accept.generation.model_sha256 = 'a'.repeat(64);
  assert.throws(() => api.validateAccept(f.accept, f.acceptPayload, f.review), {code: 'VERSION_MISMATCH'});
});

test('accept cannot confirm a forged output, edit, selection, preview offset or failed checks', () => {
  const mutations = [a => a.output += '새 사실', a => a.edits[0].replacement += '!', a => a.edits[0].id = '3'.repeat(24),
    a => a.edits[0].preview_start++, a => a.edits[0].preview_end++, a => a.edits = [], a => a.applied = false,
    a => a.checks.forward_patch = false, a => a.generation_mode = 'suggest'];
  for (const mutate of mutations) { const f = fixture(); f.accept = clone(f.accept); mutate(f.accept); assert.throws(() => api.validateAccept(f.accept, f.acceptPayload, f.review)); }
});

test('empty selection confirms unchanged source only after successful server checks', () => {
  const f = fixture(); f.acceptPayload.selected_ids = [];
  Object.assign(f.accept, {output: f.payload.text, edits: [], applied: false});
  api.validateAccept(f.accept, f.acceptPayload, f.review);
  f.accept.output += ' ';
  assert.throws(() => api.validateAccept(f.accept, f.acceptPayload, f.review));
});

test('rule-only accept wire contract can omit optional generation fields', () => {
  const f = fixture(); delete f.accept.generation_mode; delete f.accept.generation;
  api.validateAccept(f.accept, f.acceptPayload, f.review);
  const generated = fixture('suggest'); delete generated.accept.generation_mode;
  assert.throws(() => api.validateAccept(generated.accept, generated.acceptPayload, generated.review));
});

test('20,000-codepoint document with 2,000 edits validates without per-edit source expansion', () => {
  const f = fixture(); f.payload.text = '가나다라마바사아자차'.repeat(2000);
  const sourceEdits = Array.from({length: 2000}, (_, index) => ({...f.review.edits[0], id: index.toString(16).padStart(24, '0'),
    start: index * 10, end: index * 10 + 1, original: '가', replacement: '나'}));
  const composed = api.compose(f.payload.text, sourceEdits);
  Object.assign(f.review, {original: f.payload.text, output: f.payload.text, preview: composed.output,
    source_sha256: digest(f.payload.text), edits: composed.edits});
  api.validateReview(f.review, f.payload);
  const accepted = {...f.accept, output: composed.output, edits: composed.edits};
  api.validateAccept(accepted, {...f.payload, source_sha256: f.review.source_sha256, selected_ids: sourceEdits.map(edit => edit.id)}, f.review);
});

test('deletion has a zero-width result range and the exact server output', () => {
  const f = fixture(); f.review.edits[0].replacement = '';
  const composed = api.compose(f.payload.text, f.review.edits);
  Object.assign(f.review, {preview: composed.output, edits: composed.edits});
  Object.assign(f.accept, {output: composed.output, edits: composed.edits});
  api.validateReview(f.review, f.payload); api.validateAccept(f.accept, f.acceptPayload, f.review);
  assert.equal(f.accept.edits[0].preview_start, f.accept.edits[0].preview_end);
});

test('review and accept rollback can carry failed checks but never changed output or edits', () => {
  const f = fixture();
  const rolled = {...f.review, preview: f.payload.text, edits: [], status: 'rolled_back', checks: {forward_patch: false}};
  api.validateReview(rolled, f.payload);
  const accepted = {...f.accept, output: f.payload.text, edits: [], applied: false, status: 'rolled_back', checks: {forward_patch: false}};
  api.validateAccept(accepted, f.acceptPayload, f.review);
  accepted.output += '!'; assert.throws(() => api.validateAccept(accepted, f.acceptPayload, f.review));
});

test('transport preserves member Authorization and a single idempotency key; accept remains anonymous', async () => {
  const f = fixture(), calls = [], member = {getIdToken: async () => 'synthetic-token'};
  let now = 50;
  const client = api.createClient({getMember: () => member, crypto, now: () => { now += 5; return now; },
    fetch: async (path, options) => { calls.push([path, options]); return response(path.endsWith('review') ? f.review : f.accept); }});
  const result = await client.review(f.payload);
  assert.equal(result.roundTripMs, 5);
  await client.accept(f.acceptPayload, f.review);
  assert.equal(calls[0][1].headers.Authorization, 'Bearer synthetic-token');
  assert.match(calls[0][1].headers['Idempotency-Key'], /^[0-9a-f-]{36}$/);
  assert.equal(calls[1][1].headers.Authorization, undefined);
  assert.equal(calls[1][1].headers['Idempotency-Key'], undefined);
  assert.equal(calls[0][1].cache, 'no-store');
});

test('duplicate in-flight editing requests never issue a second request', async () => {
  const f = fixture(), wait = deferred(); let calls = 0;
  const client = api.createClient({fetch: () => { calls++; return wait.promise; }});
  const first = client.review(f.payload);
  await assert.rejects(client.review(f.payload), {code: 'DUPLICATE_REQUEST'});
  wait.resolve(response(f.review)); await first; assert.equal(calls, 1);
});

test('timeout finishes even when fetch ignores AbortSignal and late response cannot revive it', async () => {
  const f = fixture(), wait = deferred(); let calls = 0;
  const client = api.createClient({timeoutMs: 10, fetch: () => ++calls === 1 ? wait.promise : Promise.resolve(response(f.review))});
  await assert.rejects(client.review(f.payload), {code: 'TIMEOUT'});
  const newer = await client.review(f.payload);
  wait.resolve(response({...f.review, preview: 'late invalid response'})); await turns();
  assert.equal(newer.data.preview, f.review.preview);
});

test('cancellation covers pending token acquisition without transmitting the document', async () => {
  const f = fixture(), token = deferred(), controller = new AbortController(); let calls = 0;
  const member = {getIdToken: () => token.promise};
  const client = api.createClient({getMember: () => member, crypto, fetch: async () => { calls++; return response(f.review); }});
  const pending = client.review(f.payload, {signal: controller.signal}); controller.abort();
  await assert.rejects(pending, {code: 'CANCELLED'}); token.resolve('obsolete-token'); await turns();
  assert.equal(calls, 0);
});

test('cancel replaces old request safely when old transport resolves after the new one', async () => {
  const f = fixture(), old = deferred(); let calls = 0;
  const client = api.createClient({fetch: () => ++calls === 1 ? old.promise : Promise.resolve(response(f.review))});
  const pending = client.review(f.payload); client.cancel();
  await assert.rejects(pending, {code: 'CANCELLED'});
  await client.review(f.payload); old.resolve(response(f.review)); await turns();
  assert.equal(calls, 2);
});

test('account replacement during network wait invalidates the response', async () => {
  const f = fixture(), wait = deferred(); let member = {getIdToken: async () => 'token'};
  const client = api.createClient({getMember: () => member, crypto, fetch: () => wait.promise});
  const pending = client.review(f.payload); await turns(); member = null;
  wait.resolve(response(f.review)); await assert.rejects(pending, {code: 'STALE'});
});

test('HTTP errors refresh member quota, while HTML, network and version errors remain distinct', async () => {
  const f = fixture(); let refreshed = 0;
  const member = {getIdToken: async () => 'token'};
  const quota = api.createClient({getMember: () => member, crypto, onMemberLimit: () => refreshed++,
    fetch: async () => response({detail: '요청 한도입니다.'}, 429)});
  await assert.rejects(quota.review(f.payload), {code: 'HTTP_ERROR', status: 429, message: '요청 한도입니다.'});
  assert.equal(refreshed, 1);
  await assert.rejects(api.createClient({fetch: async () => ({ok: true, json: async () => { throw Error('HTML'); }})}).review(f.payload), {code: 'INVALID_JSON'});
  await assert.rejects(api.createClient({fetch: async () => { throw Error('offline'); }}).review(f.payload), {code: 'NETWORK'});
  await assert.rejects(api.createClient({fetch: async () => response({...f.review, version: '6.0.0'})}).review(f.payload), {code: 'VERSION_MISMATCH'});
});

test('health exposes actual reported versions without claiming supported editing or loaded models', async () => {
  const data = {status: 'ok', engine_version: '6.0.0', service_version: '0.3.0', mode: 'hosted_demo'};
  const result = await api.createClient({fetch: async () => response(data)}).health();
  assert.deepEqual(result.data, data);
  assert.throws(() => api.validateHealth({status: 'ok'}));
});
