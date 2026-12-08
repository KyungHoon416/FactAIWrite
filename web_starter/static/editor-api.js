/* Editing transport and runtime contract. No document cache or persistent state. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HWTEditingAPI = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';
  const ENGINE_VERSION = '5.0.0', SERVICE_VERSION = '0.2.0';
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const integer = value => Number.isSafeInteger(value) && value >= 0;
  const chars = value => Array.from(value);
  const fail = (message = '서버 응답의 형식이나 위치가 일치하지 않습니다. 다시 분석해 주세요.', code = 'INVALID_RESPONSE') => {
    throw new EditingError(code, message);
  };
  class EditingError extends Error {
    constructor(code, message, status = null) {
      super(message); this.name = code === 'CANCELLED' || code === 'STALE' ? 'AbortError' : 'EditingError';
      this.code = code; this.status = status;
    }
  }
  function codePointToUtf16(text, offset) {
    if (typeof text !== 'string' || !integer(offset)) fail();
    let count = 0, result = 0;
    for (const char of text) { if (count === offset) return result; result += char.length; count++; }
    if (count !== offset) fail();
    return result;
  }
  function validateRequest(payload) {
    if (!object(payload)) fail('입력과 설정을 확인한 뒤 다시 분석해 주세요.', 'INVALID_REQUEST');
    // Apply documented defaults only while validating. In particular, never add
    // neural_mode to the transmitted body: omission selects the server default.
    payload = {...payload,
      genre: payload.genre === undefined ? 'general' : payload.genre,
      allow_structure: payload.allow_structure === undefined ? false : payload.allow_structure,
      generation_mode: payload.generation_mode === undefined ? 'off' : payload.generation_mode,
      required: payload.required === undefined ? [] : payload.required};
    if (typeof payload.text !== 'string' || !payload.text.trim() || chars(payload.text).length > 20000 ||
        !['general', 'resume', 'business', 'academic'].includes(payload.genre) || typeof payload.allow_structure !== 'boolean' ||
        !['off', 'suggest'].includes(payload.generation_mode) || !Array.isArray(payload.required) || payload.required.length > 100 ||
        (payload.neural_mode !== undefined && !['off', 'standard'].includes(payload.neural_mode)) ||
        payload.required.some(term => typeof term !== 'string' || !term || !payload.text.includes(term)) ||
        new Set(payload.required).size !== payload.required.length) fail('입력과 설정을 확인한 뒤 다시 분석해 주세요.', 'INVALID_REQUEST');
    return payload;
  }
  function validateNeuralMetadata(data, payload) {
    if ((data.neural_mode !== undefined && !['off', 'standard'].includes(data.neural_mode)) ||
        (data.release_id !== undefined && data.release_id !== null && typeof data.release_id !== 'string')) fail();
    if (payload.neural_mode !== undefined && data.neural_mode !== undefined && payload.neural_mode !== data.neural_mode) fail();
  }
  function validateChecks(checks) {
    if (!object(checks) || !Object.keys(checks).length || Object.values(checks).some(value => typeof value !== 'boolean')) fail();
  }
  function validateGeneration(generation, mode) {
    if (!object(generation) || generation.mode !== mode ||
        !['disabled', 'complete', 'partial', 'budget_exceeded', 'unavailable'].includes(generation.status) ||
        (mode === 'off') !== (generation.status === 'disabled') ||
        !['attempted', 'suggested', 'rejected', 'skipped', 'limit', 'max_unit_chars'].every(key => integer(generation[key])) ||
        generation.attempted > generation.limit || generation.suggested + generation.rejected > generation.attempted ||
        typeof generation.model_version !== 'string' || !generation.model_version ||
        !(generation.model_sha256 === null || /^[a-f0-9]{64}$/.test(generation.model_sha256)) ||
        ![null, 'timeout', 'busy', 'model_unavailable'].includes(generation.failure) ||
        generation.semantic_equivalence_verified !== false || generation.human_review_required !== true) fail();
    for (const key of ['budget_seconds', 'call_timeout_seconds']) {
      if (!Number.isFinite(generation[key]) || generation[key] <= 0) fail();
    }
    for (const key of ['rejection_counts', 'skip_counts']) {
      if (!object(generation[key]) || Object.values(generation[key]).some(value => !integer(value))) fail();
    }
    return generation;
  }
  function validateEdit(edit, source) {
    if (!object(edit) || typeof edit.id !== 'string' || !/^[a-f0-9]{24}$/.test(edit.id) ||
        !integer(edit.start) || !integer(edit.end) || edit.start >= edit.end || edit.end > source.length ||
        typeof edit.original !== 'string' || source.slice(edit.start, edit.end).join('') !== edit.original ||
        typeof edit.replacement !== 'string' || typeof edit.reason !== 'string' || typeof edit.rule !== 'string' ||
        typeof edit.structure !== 'boolean' || !integer(edit.unit) || !integer(edit.paragraph) ||
        !['rule', 'generator', 'neural'].includes(edit.source) || typeof edit.default_selected !== 'boolean' ||
        (edit.source === 'generator' && edit.default_selected !== false)) fail();
    if (!((edit.preview_start === null && edit.preview_end === null) ||
        (integer(edit.preview_start) && integer(edit.preview_end) && edit.preview_start <= edit.preview_end))) fail();
    return edit;
  }
  function compose(text, edits) {
    const source = chars(text), mapped = []; let cursor = 0, delta = 0, output = '';
    for (const edit of edits.slice().sort((a, b) => a.start - b.start)) {
      validateEdit(edit, source);
      if (edit.start < cursor) fail('같은 구간의 제안은 하나만 선택해 주세요.', 'OVERLAPPING_EDITS');
      output += source.slice(cursor, edit.start).join('') + edit.replacement;
      const start = edit.start + delta, end = start + chars(edit.replacement).length;
      mapped.push({...edit, preview_start: start, preview_end: end});
      cursor = edit.end; delta += chars(edit.replacement).length - (edit.end - edit.start);
    }
    return {output: output + source.slice(cursor).join(''), edits: mapped};
  }
  function checkEditList(edits, payload) {
    if (!Array.isArray(edits) || edits.length > 2000 || new Set(edits.map(edit => edit?.id)).size !== edits.length) fail();
    const source = chars(payload.text);
    edits.forEach(edit => {
      validateEdit(edit, source);
      if ((!payload.allow_structure && edit.structure) || (payload.generation_mode === 'off' && edit.source === 'generator') ||
          (payload.neural_mode === 'off' && edit.source === 'neural')) fail();
    });
  }
  function validateDiagnostics(context, units) {
    if (units.some(unit => !object(unit) || typeof unit.status !== 'string')) fail();
    const optionalList = (owner, key, valid) => {
      if (owner[key] !== undefined && (!Array.isArray(owner[key]) || owner[key].some(item => !valid(item)))) fail();
    };
    for (const key of ['units', 'long_units']) if (context[key] !== undefined && !integer(context[key])) fail();
    if (context.diagnostics !== undefined) {
      const d = context.diagnostics; if (!object(d)) fail();
      for (const key of ['characters', 'nominal_action_count']) if (d[key] !== undefined && !integer(d[key])) fail();
      if (d.specificity_note !== undefined && typeof d.specificity_note !== 'string') fail();
      optionalList(d, 'repeated_surface_terms', item => object(item) && typeof item.term === 'string' && integer(item.count));
    }
    if (context.reference_and_mention_analysis !== undefined) {
      const a = context.reference_and_mention_analysis; if (!object(a)) fail();
      optionalList(a, 'repeated_sentences', item => object(item) && typeof item.text === 'string' && Array.isArray(item.units) && item.units.every(integer));
      if (a.style_endings !== undefined && (!object(a.style_endings) || Object.values(a.style_endings).some(value => !Array.isArray(value) || !value.every(integer)))) fail();
      if (a.mixed_endings !== undefined && typeof a.mixed_endings !== 'boolean') fail();
    }
    optionalList(context, 'protected_facts', item => object(item) && typeof item.text === 'string');
    optionalList(context, 'explicit_discourse_cues', item => object(item) && typeof item.cue === 'string');
  }
  function validateReview(data, payload) {
    payload = validateRequest(payload);
    if (!object(data) || data.version !== ENGINE_VERSION || data.service_version !== SERVICE_VERSION)
      fail('지원하는 편집 API 버전과 다릅니다. 페이지를 새로고침한 뒤 다시 분석해 주세요.', 'VERSION_MISMATCH');
    if (data.original !== payload.text || data.output !== payload.text || typeof data.preview !== 'string' ||
        data.offset_unit !== 'unicode_codepoint' || !/^[a-f0-9]{64}$/.test(data.source_sha256) ||
        data.genre !== payload.genre || data.allow_structure !== payload.allow_structure ||
        JSON.stringify(data.required) !== JSON.stringify(payload.required) || data.generation_mode !== payload.generation_mode ||
        !['review_required', 'unchanged', 'rolled_back'].includes(data.status) || data.applied !== false ||
        data.semantic_equivalence_verified !== false || !Array.isArray(data.units) || !object(data.context)) fail();
    validateNeuralMetadata(data, payload);
    validateChecks(data.checks); validateGeneration(data.generation, payload.generation_mode); checkEditList(data.edits, payload);
    validateDiagnostics(data.context, data.units);
    const defaults = data.edits.filter(edit => edit.source !== 'generator' && edit.default_selected);
    const composed = compose(payload.text, defaults);
    if (composed.output !== data.preview || data.generation.suggested !== data.edits.filter(edit => edit.source === 'generator').length) fail();
    const expected = new Map(composed.edits.map(edit => [edit.id, edit]));
    for (const edit of data.edits) {
      const mapped = expected.get(edit.id);
      if (mapped && (edit.preview_start !== mapped.preview_start || edit.preview_end !== mapped.preview_end)) fail();
      if (edit.source === 'generator' && (edit.preview_start !== null || edit.preview_end !== null)) fail();
    }
    if ((data.status === 'unchanged' && data.edits.length) || (data.status === 'review_required' && !data.edits.length) ||
        (data.status === 'rolled_back' && (data.edits.length || data.preview !== payload.text)) ||
        (data.status !== 'rolled_back' && Object.values(data.checks).some(value => value !== true))) fail();
    return data;
  }
  function validateSelection(payload, review) {
    payload = validateRequest(payload);
    if (!review || payload.text !== review.original || payload.source_sha256 !== review.source_sha256 ||
        payload.genre !== review.genre || payload.allow_structure !== review.allow_structure ||
        payload.generation_mode !== review.generation_mode || JSON.stringify(payload.required) !== JSON.stringify(review.required) ||
        (payload.neural_mode !== undefined && review.neural_mode !== undefined && payload.neural_mode !== review.neural_mode) ||
        !Array.isArray(payload.selected_ids) || payload.selected_ids.length > 2000 ||
        new Set(payload.selected_ids).size !== payload.selected_ids.length || review.status === 'rolled_back') fail('분석한 원문이나 선택이 바뀌었습니다. 다시 분석해 주세요.', 'STALE_SELECTION');
    const available = new Map(review.edits.map(edit => [edit.id, edit]));
    const chosen = payload.selected_ids.map(id => {
      if (typeof id !== 'string' || !available.has(id)) fail('이전 분석의 제안입니다. 다시 분석해 주세요.', 'STALE_SELECTION');
      return available.get(id);
    });
    return compose(payload.text, chosen);
  }
  function validateAccept(data, payload, review) {
    payload = validateRequest(payload);
    const expected = validateSelection(payload, review);
    // Frozen rule-only accept omits optional generation fields on the wire.
    const returnedMode = data?.generation_mode === undefined ? 'off' : data.generation_mode;
    if (!object(data) || !['user_selected', 'rolled_back'].includes(data.status) || typeof data.output !== 'string' ||
        typeof data.applied !== 'boolean' || data.semantic_equivalence_verified !== false || returnedMode !== payload.generation_mode) fail();
    if (typeof review.release_id === 'string' && data.release_id !== review.release_id)
      fail('모델 버전이 바뀌었습니다. 다시 분석해 주세요.', 'VERSION_MISMATCH');
    validateNeuralMetadata(data, payload);
    validateChecks(data.checks); checkEditList(data.edits, payload);
    if (payload.generation_mode === 'suggest') {
      validateGeneration(data.generation, 'suggest');
      if (data.generation.model_version !== review.generation.model_version ||
          data.generation.model_sha256 !== review.generation.model_sha256) fail('생성 모델 버전이 바뀌었습니다. 다시 분석해 주세요.', 'VERSION_MISMATCH');
    }
    if (data.status === 'rolled_back') {
      if (data.output !== payload.text || data.applied || data.edits.length) fail();
      return data;
    }
    if (Object.values(data.checks).some(value => value !== true) || data.output !== expected.output ||
        data.applied !== !!expected.edits.length || data.edits.length !== expected.edits.length) fail();
    const actual = new Map(data.edits.map(edit => [edit.id, edit]));
    const output = chars(data.output);
    for (const edit of expected.edits) {
      const returned = actual.get(edit.id);
      if (!returned || ['start', 'end', 'original', 'replacement', 'preview_start', 'preview_end', 'source', 'rule', 'structure']
        .some(key => returned[key] !== edit[key])) fail();
      if (output.slice(returned.preview_start, returned.preview_end).join('') !== returned.replacement) fail();
    }
    return data;
  }
  function validateHealth(data) {
    if (!object(data) || data.status !== 'ok' || typeof data.engine_version !== 'string' || typeof data.service_version !== 'string' ||
        !['local_demo', 'hosted_demo'].includes(data.mode)) fail();
    return data;
  }
  function createClient(options = {}) {
    const fetcher = options.fetch || globalThis.fetch.bind(globalThis);
    const getMember = options.getMember || (() => null), now = options.now || (() => performance.now());
    const timeoutMs = options.timeoutMs ?? 40000;
    const cryptoAPI = options.crypto || globalThis.crypto;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError('timeoutMs must be positive');
    let active = null, sequence = 0;
    function cancel() { sequence++; active?.controller.abort(); active = null; }
    async function run(kind, payload, {signal, review} = {}) {
      const editing = kind !== 'health';
      if (editing && active && !active.controller.signal.aborted) fail('이미 처리 중인 요청입니다.', 'DUPLICATE_REQUEST');
      if (editing) validateRequest(payload);
      if (kind === 'accept') validateSelection(payload, review);
      const snapshot = editing ? JSON.parse(JSON.stringify(payload)) : null;
      const controller = new AbortController(), token = editing ? ++sequence : null;
      const started = now(); let timedOut = false;
      const relay = () => controller.abort();
      if (signal?.aborted) relay(); else signal?.addEventListener('abort', relay, {once: true});
      const live = () => {
        if (controller.signal.aborted) throw new EditingError(timedOut ? 'TIMEOUT' : 'CANCELLED', timedOut ?
          '응답 대기 시간이 초과됐습니다. 원문은 유지됩니다. 문서를 나누어 다시 시도해 주세요.' : '요청이 취소됐습니다.');
        if (editing && token !== sequence) throw new EditingError('STALE', '이전 요청의 응답을 무시했습니다.');
      };
      if (editing) active = {controller, token};
      let rejectAbort;
      const interrupted = new Promise((_, reject) => { rejectAbort = reject; });
      const onAbort = () => { try { live(); } catch (error) { rejectAbort(error); } };
      controller.signal.addEventListener('abort', onAbort, {once: true});
      const timer = setTimeout(() => { timedOut = true; controller.abort(); }, editing ? timeoutMs : Math.min(timeoutMs, 8000));
      const task = (async () => {
        live();
        const headers = editing ? {'Content-Type': 'application/json'} : {};
        const member = kind === 'review' ? getMember() : null;
        if (member) {
          const accessToken = await member.getIdToken(); live();
          if (getMember() !== member) throw new EditingError('STALE', '계정이 바뀌어 요청을 취소했습니다.');
          headers.Authorization = 'Bearer ' + accessToken;
          headers['Idempotency-Key'] = cryptoAPI.randomUUID();
        }
        let response;
        try { response = await fetcher('/api/' + kind, {method: editing ? 'POST' : 'GET', headers,
          ...(editing ? {body: JSON.stringify(snapshot)} : {}), signal: controller.signal, cache: 'no-store'}); }
        catch (error) { live(); throw new EditingError('NETWORK', '서버에 연결할 수 없습니다. 연결 상태를 확인해 주세요.'); }
        live();
        if (member && getMember() !== member) throw new EditingError('STALE', '계정이 바뀌어 요청을 취소했습니다.');
        let data;
        try { data = await response.json(); } catch { live(); fail('서버 응답을 읽을 수 없습니다. 다시 분석해 주세요.', 'INVALID_JSON'); }
        live();
        if (member && getMember() !== member) throw new EditingError('STALE', '계정이 바뀌어 요청을 취소했습니다.');
        if (!response.ok) {
          if ([403, 413, 429].includes(response.status) && member) options.onMemberLimit?.();
          const messages = {408: '요청 시간이 초과됐습니다. 다시 시도해 주세요.', 413: '요청 크기가 너무 큽니다. 문서와 보호 표현을 줄여 주세요.',
            422: '원문이나 선택한 제안을 확인할 수 없습니다. 다시 분석해 주세요.', 429: '요청이 많습니다. 잠시 후 다시 시도해 주세요.',
            503: '편집 엔진이 준비되지 않았거나 사용 중입니다. 잠시 후 다시 시도해 주세요.', 504: '처리 시간이 초과됐습니다. 문서를 나누어 다시 분석해 주세요.'};
          const specific = [401, 403, 409, 413, 429].includes(response.status) && typeof data?.detail === 'string' ? data.detail.slice(0, 500) : '';
          throw new EditingError('HTTP_ERROR', specific || messages[response.status] || '요청을 처리하지 못했습니다. 다시 시도해 주세요.', response.status);
        }
        if (kind === 'review') validateReview(data, snapshot);
        else if (kind === 'accept') validateAccept(data, snapshot, review);
        else validateHealth(data);
        live();
        return {data, roundTripMs: Math.max(0, Math.round(now() - started))};
      })();
      try { return await Promise.race([task, interrupted]); }
      finally {
        clearTimeout(timer); signal?.removeEventListener('abort', relay); controller.signal.removeEventListener('abort', onAbort);
        if (editing && active?.token === token) active = null;
      }
    }
    return Object.freeze({review: (payload, options) => run('review', payload, options),
      accept: (payload, review, options = {}) => run('accept', payload, {...options, review}),
      health: options => run('health', null, options), cancel});
  }
  return Object.freeze({createClient, codePointToUtf16, compose, validateReview, validateAccept,
    validateSelection, validateHealth, EditingError, ENGINE_VERSION, SERVICE_VERSION});
});
