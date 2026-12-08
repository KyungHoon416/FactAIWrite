'use strict';
const $ = id => document.getElementById(id);
const src = $('source'), preview = $('preview');
const cp = text => Array.from(text), length = text => cp(text).length;
const EXAMPLE = '실무 경험을 축적했습니다. 자료를 검토하여 전달했습니다.';
let report = null, request = null, selected = new Set(), busy = false;
let committed = false, committedText = '', epoch = 0, controller = null;
let focusedEditId = null, committedGeneratedCount = 0;
const editingAPI = window.HWTEditingAPI;
const client = editingAPI.createClient({getMember: () => window.HWTAuth?.user || null,
  onMemberLimit: () => window.HWTPortal?.syncUsage()});
let insights = {state: 'idle', engineVersion: null, serviceVersion: null, engineVersionSource: null,
  review: null, accept: null, generation: null, checks: [],
  selection: {selected: 0, total: 0}, result: {confirmed: false, changed: false, generatedApplied: 0}};
let lastInsights = '';
window.HWTInsights = Object.freeze({read: () => JSON.parse(JSON.stringify(insights))});
const generated = edit => edit.source === 'generator';
const hasNeuralCorrection = edits => edits.some(edit => edit.source === 'neural');
const NEURAL_TYPES = {spacing: '띄어쓰기', spelling: '맞춤법', particle: '조사'};
const overlaps = (a, b) => a.start < b.end && b.start < a.end;
const defaultChoices = edits => new Set(edits.filter(edit => !generated(edit) && edit.default_selected !== false).map(edit => edit.id));

function generationStatus(data = null) {
  const target = $('generation-status');
  target.classList.remove('error');
  if (!$('generator').checked) { target.textContent = ''; return; }
  if (!data) { target.textContent = '신경망 문장 제안은 자동으로 선택되지 않습니다. 같은 구간의 제안은 하나만 선택할 수 있습니다.'; return; }
  const g = data.generation;
  if (!g) { target.textContent = '신경망 제안 상태를 확인할 수 없습니다. 서비스 버전을 확인해 주세요.'; return; }
  const count = data.edits.filter(generated).length;
  if (committed) {
    const appliedCount = data.edits.filter(edit => generated(edit) && selected.has(edit.id)).length;
    target.textContent = appliedCount ? `신경망 문장 제안 ${appliedCount}개를 반영했습니다. 사용하기 전에 의미와 사실을 다시 확인해 주세요.` : '선택한 결과를 확정했습니다. 생성 모델의 문장 제안은 적용하지 않았습니다.';
    return;
  }
  if (g.status === 'unavailable') {
    target.textContent = count
      ? `신경망 문장 제안 ${count}개를 확인했습니다. 나머지 생성 처리는 완료하지 못했습니다. 제안의 의미와 사실을 확인해 주세요.`
      : '생성 모델을 사용할 수 없어 기본 편집 제안만 표시합니다.';
    target.classList.add('error'); return;
  }
  const limited = ['partial', 'budget_exceeded', 'limited'].includes(g.status);
  target.textContent = count
    ? `신경망 문장 제안 ${count}개 · 의미와 사실을 확인한 뒤 개별 선택해 주세요.`
    : '추가할 신경망 문장 제안이 없습니다. 원문 유지·기존 제안 중복·보호 및 검증 조건에 따라 보류될 수 있습니다.';
  if (limited) target.textContent += ' 처리 한도에 도달해 일부 문장은 생성 검토를 생략했습니다.';
  else if (g.skipped > 0) target.textContent += ' 길이·보호 조건 또는 처리 한도로 일부 문장은 생략했습니다.';
}

// Engine diagnostics: shown exactly as the engine computed them (context), never rewritten.
const STYLE_NAMES = {formal_polite: '합니다체', polite: '해요체', plain: '-다체'};
function clearDiagnostics() {
  $('diagnostics').hidden = true;
  $('diagnostics-body').replaceChildren();
}
function selectOccurrence(term, button) {
  const text = src.value;
  const from = Number(button.dataset.next || 0);
  let index = text.indexOf(term, from);
  if (index < 0) index = text.indexOf(term);
  if (index < 0) { status('원문에서 해당 표현을 찾지 못했습니다.', true); return; }
  button.dataset.next = String(index + term.length);
  src.focus();
  src.setSelectionRange(index, index + term.length);
  status(`원문에서 '${term}' 위치를 선택했습니다. 고치면 다시 분석해 주세요.`);
}
function diagnosticCard(title, value, detail) {
  const card = element('div', undefined, 'diagnostic');
  card.append(element('h3', title));
  if (value !== undefined) card.append(element('strong', value));
  if (detail) card.append(detail instanceof Node ? detail : element('p', detail));
  return card;
}
function renderDiagnostics(data) {
  clearDiagnostics();
  const context = data?.context;
  if (!context) return;
  const diag = context.diagnostics || {};
  const analysis = context.reference_and_mention_analysis || {};
  const body = $('diagnostics-body');
  const repeated = Array.isArray(diag.repeated_surface_terms) ? diag.repeated_surface_terms : [];
  if (repeated.length) {
    const chips = element('div', undefined, 'diagnostic-chips');
    for (const item of repeated) {
      const chip = element('button', `${item.term} ${item.count}회`, 'diagnostic-chip');
      chip.type = 'button';
      chip.setAttribute('aria-label', `원문에서 '${item.term}' 위치 선택 (${item.count}회)`);
      chip.addEventListener('click', () => selectOccurrence(item.term, chip));
      chips.append(chip);
    }
    const card = diagnosticCard('반복 표현', `${repeated.length}개`, chips);
    card.classList.add('wide');
    card.append(element('p', '세 글자 이상 같은 표현이 두 번 이상 나온 곳입니다. 다른 표현으로 바꿀지 검토해 보세요.'));
    body.append(card);
  }
  const sentences = Array.isArray(analysis.repeated_sentences) ? analysis.repeated_sentences : [];
  if (sentences.length) {
    const list = element('ul');
    for (const item of sentences) list.append(element('li', `${item.text} (${item.units.length}회)`));
    body.append(diagnosticCard('반복 문장', `${sentences.length}개`, list));
  }
  const styles = analysis.style_endings || {};
  const styleParts = Object.entries(styles).filter(([, units]) => Array.isArray(units) && units.length)
    .map(([kind, units]) => `${STYLE_NAMES[kind] || kind} ${units.length}문장`);
  if (styleParts.length) {
    body.append(diagnosticCard('문장 끝 문체', analysis.mixed_endings ? '섞여 있음' : '일관됨',
      analysis.mixed_endings ? `${styleParts.join(' · ')} — 한 문체로 맞추는 것을 검토해 보세요.` : styleParts.join(' · ')));
  }
  if (typeof context.units === 'number') {
    const long = Number(context.long_units || 0);
    body.append(diagnosticCard('문장 길이', long ? `100자 넘는 문장 ${long}개` : '100자 넘는 문장 없음',
      `전체 ${context.units}문장 · ${(diag.characters || 0).toLocaleString('ko-KR')}자`));
  }
  if (typeof diag.nominal_action_count === 'number') {
    body.append(diagnosticCard("'~을/를 진행·수행' 표현", `${diag.nominal_action_count}개`,
      diag.nominal_action_count ? '동작을 \'진행·수행\'에 맡긴 표현입니다. 더 간결하게 쓸 수 있는지 검토해 보세요.' : '해당 표현이 없습니다.'));
  }
  const facts = Array.isArray(context.protected_facts) ? context.protected_facts : [];
  if (facts.length) {
    body.append(diagnosticCard('보호된 수치', `${facts.length}개`,
      `${[...new Set(facts.map(fact => fact.text))].join(', ')} — 자동 편집에서 바꾸지 않습니다.`));
  }
  const cues = Array.isArray(context.explicit_discourse_cues) ? context.explicit_discourse_cues : [];
  if (cues.length) {
    body.append(diagnosticCard('연결어', `${cues.length}곳`,
      `${cues.map(cue => `'${cue.cue}'`).join(', ')}로 앞 문장과 이어집니다.`));
  }
  if (diag.specificity_note) body.append(element('p', diag.specificity_note, 'diagnostic-note'));
  $('diagnostics').hidden = !body.children.length;
}

function element(tag, text, className) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}
const CHECK_NAMES = {numbers: '수치', negation: '부정 표현', protected_count: '보호 표현',
  forward_patch: '정방향 편집', reverse_patch: '역방향 복원', document_context: '문서 문맥',
  discourse_markers: '연결 표현', no_structural_warning: '구조 경고', unit_subset: '문장별 선택',
  surface: '표면 보존', signature: '내용 표지', scope_markers: '범위 표현', linebreaks: '줄바꿈'};
const REJECTION_NAMES = {unterminated: '생성 종료 미확인', empty_or_whitespace: '빈 결과·공백', invalid_unicode: '문자 형식',
  length: '길이 변화', unchanged: '원문과 같음', linebreaks: '줄바꿈 변화', opaque_symbols: '특수 문자 변화',
  sentence_ending: '문장 끝 기호 변화', protected_or_risk: '보호·주의 조건', repetition: '반복 표현', content_change: '내용 표지 변화',
  grammar_markers: '문법 표지 변화', relation_change: '관계·순서 표지 변화', tense_or_polarity: '시제·부정 표현 변화',
  structure_disabled: '구조 변경 옵션 꺼짐', large_change: '변경 범위 초과', preservation_checks: '보존 검사',
  duplicate_rule: '기존 규칙 제안과 중복', document_checks: '문서 검사', other: '기타'};
const SKIP_NAMES = {protected: '보호 구간', risk_or_scope: '주의·범위 표현', required: '사용자 보호 표현',
  unit_length: '문장 길이·줄바꿈', call_limit: '처리 문장 수 한도', time_budget: '처리 시간 한도', other: '기타'};
function safeCounts(counts, names) {
  const result = {};
  for (const [key, count] of Object.entries(counts)) {
    const safe = Object.hasOwn(names, key) ? key : 'other';
    result[safe] = (result[safe] || 0) + count;
  }
  return result;
}
function safeChecks(checks) {
  const result = [];
  for (const [name, passed] of Object.entries(checks)) {
    const safe = Object.hasOwn(CHECK_NAMES, name) || /^(unit|generation)_\d+$/.test(name) ? name : 'other';
    const existing = result.find(check => check.name === safe);
    if (existing) existing.passed = existing.passed && passed;
    else result.push({name: safe, passed});
  }
  return result;
}
function publishInsights(update = {}) {
  insights = {...insights, ...update, selection: {selected: selected.size, total: report?.edits.length || 0},
    result: {confirmed: committed, changed: committed && committedText !== request?.text,
      generatedApplied: committed ? committedGeneratedCount : 0}};
  const serialized = JSON.stringify(insights);
  if (serialized === lastInsights) return;
  lastInsights = serialized;
  renderRunDetails();
  window.dispatchEvent(new CustomEvent('hwt-insights', {detail: window.HWTInsights.read()}));
}
function runSummary(phase, response) {
  const data = response.data, g = data.generation;
  const update = {[phase]: {status: data.status, roundTripMs: response.roundTripMs, editCount: data.edits.length},
    checks: safeChecks(data.checks)};
  if (phase === 'review') {
    update.engineVersion = data.version; update.serviceVersion = data.service_version; update.engineVersionSource = 'review';
    update.accept = null;
  }
  if (g) update.generation = {phase, mode: g.mode, status: g.status, modelVersion: g.model_version,
    attempted: g.attempted, suggested: g.suggested, rejected: g.rejected, skipped: g.skipped, failure: g.failure,
    rejectionCounts: safeCounts(g.rejection_counts, REJECTION_NAMES), skipCounts: safeCounts(g.skip_counts, SKIP_NAMES)};
  return update;
}
function renderNeuralExecution(body, execution) {
  if (!execution || typeof execution !== 'object') return;
  const section = element('section', undefined, 'neural-execution');
  section.append(element('h3', '이번 문서 분석의 모델 호출 기록'));
  const count = (value, unit) => Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString('ko-KR') + unit : '미제공';
  section.append(element('p', '호출된 모델의 파라미터 합계 · ' + count(execution.parameters_invoked, '개')));
  function modelList(title, records, describe) {
    section.append(element('h4', title));
    if (!Array.isArray(records) || !records.length) {
      section.append(element('p', Array.isArray(records) ? '없음' : '미제공'));
      return;
    }
    const list = element('ul');
    for (const record of records) {
      if (typeof record?.model_id !== 'string') continue;
      list.append(element('li', record.model_id + ' · ' + describe(record)));
    }
    section.append(list);
  }
  modelList('호출된 모델', execution.models_invoked, record =>
    `호출 ${count(record.calls, '회')} · 검증을 통과한 교정 후보 ${count(record.candidates_accepted, '개')}`);
  const reasons = {neural_mode_off: '신경망 교정 꺼짐', no_eligible_input: '호출 조건에 맞는 입력 없음'};
  modelList('호출되지 않은 모델', execution.models_not_invoked, record => {
    const reason = record.reason;
    return typeof reason !== 'string' || !reason ? '사유 미제공' :
      Object.hasOwn(reasons, reason) ? `${reasons[reason]} (${reason})` : reason;
  });
  body.append(section);
}
function renderRunDetails() {
  const body = $('run-details-body'); if (!body) return;
  body.replaceChildren();
  const versions = [insights.engineVersion ? `엔진 ${insights.engineVersion}` : '엔진 버전 확인 전',
    insights.serviceVersion ? `서비스 ${insights.serviceVersion}` : '서비스 버전 확인 전'];
  body.append(element('p', versions.join(' · '), 'run-versions'));
  if (!insights.review && !insights.accept) {
    body.append(element('p', insights.state === 'reviewing' ? '분석 응답을 기다리고 있습니다.' : '실제 분석이 완료되면 실행 정보가 표시됩니다.'));
  }
  for (const [key, title] of [['review', '문서 분석'], ['accept', '선택 적용 재검증']]) {
    const run = insights[key]; if (!run) continue;
    const elapsed = run.roundTripMs === null ? '응답 시간 미확인' : `${(run.roundTripMs / 1000).toFixed(2)}초 왕복`;
    const result = run.status === 'error' ? '요청 실패' : run.status === 'rolled_back' ? '원문 유지 · 검증 실패' : '응답 수신';
    body.append(element('p', `${title} · ${result} · ${elapsed}${run.editCount === null ? '' : ` · 제안 ${run.editCount}개`}`));
  }
  const g = insights.generation;
  if (g) {
    const names = {disabled: '사용 안 함 · 옵션 꺼짐', complete: '검토 완료', partial: '일부 검토', budget_exceeded: '시간 한도 도달', unavailable: '사용 불가'};
    body.append(element('p', `생성 모델 ${g.modelVersion} · ${names[g.status]} · ${g.phase === 'accept' ? '적용 재검증' : '분석'} 응답 기준`));
    body.append(element('p', `생성 시도 문장 ${g.attempted}개 · 추가 제안 ${g.suggested}개 · 보류 ${g.rejected}개 · 생략 ${g.skipped}개`));
    const failures = {timeout: '생성 처리 시간 초과', busy: '생성 모델 처리 중', model_unavailable: '생성 모델 사용 불가'};
    if (g.failure) body.append(element('p', failures[g.failure], 'run-failure'));
    for (const [counts, labels, title] of [[g.rejectionCounts, REJECTION_NAMES, '보류 사유'], [g.skipCounts, SKIP_NAMES, '생략 사유']]) {
      const items = Object.entries(counts).filter(([, count]) => count > 0);
      if (items.length) body.append(element('p', `${title} · ${items.map(([key, count]) => `${labels[key]} ${count}개`).join(' · ')}`));
    }
  }
  if (insights.result.confirmed) body.append(element('p', `확정 결과에 반영된 생성 제안 ${insights.result.generatedApplied}개`));
  if (insights.checks.length) {
    const checks = element('ul', undefined, 'run-checks');
    for (const check of insights.checks) {
      const title = CHECK_NAMES[check.name] || (check.name === 'other' ? '기타 검사' : check.name.startsWith('generation_') ? '생성 문장별 검사' : '문장별 검사');
      checks.append(element('li', `${title}: ${check.passed ? '통과' : '미통과'}`));
    }
    body.append(checks);
  }
  renderNeuralExecution(body, report?.neural_execution);
  body.append(element('p', '왕복 시간에는 네트워크와 서버 대기가 포함됩니다. 검사 통과가 의미와 사실의 정확성을 보증하지 않습니다.', 'run-limit-note'));
}
function status(message, error = false) {
  $('status').textContent = message;
  $('status').parentElement.classList.toggle('error', error);
}
function badge(message, kind = '') {
  $('badge').textContent = message;
  $('badge').className = `badge ${kind}`;
}
function step(name) {
  for (const id of ['input', 'review', 'apply']) {
    const el = $(`step-${id}`);
    el.classList.toggle('current', name === id);
    if (name === id) el.setAttribute('aria-current', 'step');
    else el.removeAttribute('aria-current');
  }
}
let defaults = [], manualSettings = false;
function requiredTerms() {
  return [...new Set([...defaults.filter(t=>src.value.includes(t)), ...$('required').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean)])];
}
let allowance = null;
function validation() {
  const matched=defaults.filter(t=>src.value.includes(t));
  $('pref-note').textContent=matched.length?'설정에서 자동 보호 중 · '+matched.join(', '):'';
  if (allowance?.limits_enforced && src.value) {
    const l = allowance.limits;
    if (length(src.value) > l.maxCharsPerReview) return '한 번에 '+l.maxCharsPerReview+'자까지 분석할 수 있습니다.';
    if (allowance.review_count + allowance.reserved_count >= l.monthlyReviews || allowance.chars + length(src.value) > l.monthlyChars)
      return '이번 달 분석 한도를 초과합니다. 사용량에서 잔여량을 확인해 주세요.';
    if ($('generator').checked && !l.generation) return '현재 플랜에서는 신경망 제안을 끄고 분석해 주세요.';
  }
  if (length(src.value) > 20000) return '문서는 최대 20,000자까지 입력할 수 있습니다.';
  const terms = requiredTerms();
  if (terms.length > 100) return '보호할 표현은 최대 100개까지 입력해 주세요.';
  if (terms.some(term => !src.value.includes(term))) return '보호할 표현이 원문에 없습니다. 원문과 같은 표현을 입력해 주세요.';
  return '';
}
function buttons() {
  const error = validation(), has = !!report && report.edits.length > 0;
  $('input-error').textContent = error;
  src.setAttribute('aria-invalid', String(!!error));
  $('review').disabled = busy || !src.value.trim() || !!error;
  $('review').textContent = busy ? '처리 중…' : report ? '다시 분석 →' : '문서 분석 →';
  $('accept').disabled = busy || !report || committed || report.status === 'rolled_back';
  $('accept').textContent = selected.size ? '선택한 수정 적용' : report ? '원문 유지 확인' : '선택한 수정 적용';
  $('all').disabled = busy || !report?.edits.some(edit => !generated(edit)) || committed;
  $('none').disabled = busy || !has || committed;
  $('all').textContent = report && hasNeuralCorrection(report.edits) ? '규칙 제안 선택' : $('generator').checked ? '규칙만 선택' : '전체 선택';
  $('copy').disabled = busy || !committed;
  $('share-stats').hidden = !committed || !report?.edits.length || !window.HWTAuth?.profile;
  $('share-stats').disabled = busy || report?.shared === true;
  $('save-history').disabled = busy || !committed;
  if ($('restore-original')) $('restore-original').disabled = busy || !report || report.status === 'rolled_back';
  if ($('view-result')) $('view-result').hidden = !committed;
  $('selection-count').textContent = report ? `${selected.size}개 선택 · ${report.edits.length - selected.size}개 제외` : '선택 대기';
  document.querySelector('.workspace').setAttribute('aria-busy', String(busy));
  publishInsights();
}
function emptyPreview(title = '문서를 입력하면\n다음 문장이 여기에 펼쳐집니다.', hint = '변경된 표현은 밑줄로 표시됩니다.') {
  preview.className = 'preview empty';
  preview.replaceChildren(element('span', title), element('small', hint));
}
function emptyList(title, hint) {
  const box = element('div', title, 'empty-list');
  if (hint) box.append(element('span', hint));
  $('list').replaceChildren(box);
}
function invalidate(message = '') {
  epoch++;
  controller?.abort(); controller = null;
  client.cancel(); focusedEditId = null;
  busy = false; report = null; request = null; selected.clear();
  committed = false; committedText = ''; committedGeneratedCount = 0;
  emptyPreview();
  clearDiagnostics();
  emptyList('아직 편집 제안이 없습니다.', '분석 후 표현별로 변경 내용과 이유를 확인할 수 있어요.');
  $('total').textContent = '0';
  $('count').textContent = `${length(src.value).toLocaleString('ko-KR')} / 20,000자`;
  badge('분석 전'); step('input');
  generationStatus();
  publishInsights({state: 'idle', review: null, accept: null, generation: null, checks: []});
  status(message || (src.value.trim() ? '준비됐습니다. 문서를 분석해 주세요.' : '편집할 문서를 입력하세요.'));
  buttons();
}
function draw() {
  if (!report) return;
  const chars = cp(report.original); let pos = 0;
  preview.className = 'preview'; preview.replaceChildren();
  for (const edit of report.edits.filter(edit => selected.has(edit.id)).sort((a, b) => a.start - b.start)) {
    preview.append(document.createTextNode(chars.slice(pos, edit.start).join('')));
    const mark = element('u', edit.replacement, edit.id === focusedEditId ? 'focused-edit' : '');
    mark.dataset.editId = edit.id;
    if (!edit.replacement) { mark.classList.add('deletion-mark'); mark.setAttribute('aria-label', `삭제: ${edit.original}`); }
    preview.append(mark);
    pos = edit.end;
  }
  preview.append(document.createTextNode(chars.slice(pos).join('')));
  badge(`${selected.size}개 선택 · 미확정`); buttons();
}
function locateEdit(edit) {
  if (!report || src.value !== report.original || busy) return;
  focusedEditId = edit.id;
  for (const card of $('list').querySelectorAll('.item')) card.classList.toggle('focused', card.dataset.editId === edit.id);
  for (const mark of preview.querySelectorAll('[data-edit-id]')) mark.classList.toggle('focused-edit', mark.dataset.editId === edit.id);
  src.focus({preventScroll: true});
  src.setSelectionRange(editingAPI.codePointToUtf16(src.value, edit.start), editingAPI.codePointToUtf16(src.value, edit.end));
  // Measure the wrapped prefix with the textarea's actual typography. This also
  // handles long documents, Korean wrapping and astral characters without guessing lines.
  const style = getComputedStyle(src), mirror = element('div');
  for (const property of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing',
    'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'wordBreak', 'overflowWrap', 'tabSize']) mirror.style[property] = style[property];
  Object.assign(mirror.style, {position: 'fixed', visibility: 'hidden', pointerEvents: 'none', whiteSpace: 'pre-wrap',
    boxSizing: 'border-box', width: `${src.clientWidth}px`, top: '0', left: '0'});
  mirror.append(document.createTextNode(cp(src.value).slice(0, edit.start).join('')));
  const marker = element('span', edit.original || '\u200b'); mirror.append(marker); document.body.append(mirror);
  src.scrollTop = Math.max(0, marker.offsetTop - src.clientHeight / 3); mirror.remove();
  src.scrollIntoView({block: 'nearest', behavior: 'auto'});
  const mark = Array.from(preview.querySelectorAll('[data-edit-id]')).find(node => node.dataset.editId === edit.id);
  if (mark) preview.scrollTop = Math.max(0, mark.offsetTop - preview.offsetTop - preview.clientHeight / 3);
  status(`원문의 제안 위치를 강조했습니다. ${selected.has(edit.id) ? '적용 선택은 유지됩니다.' : '이 제안은 선택되지 않았습니다.'}`);
}
const REASONS = {
  experience: '경험을 나타내는 표현을 더 간결하게 다듬었습니다.',
  goal: '목표를 설명하는 중복 표현을 줄였습니다.',
  direct_role: '역할에 대한 의도를 직접적인 표현으로 다듬었습니다.',
  cooperation: '연결 표현을 간결하게 다듬었습니다.',
  review_result: '검토 결과의 근거를 나타내는 표현을 다듬었습니다.',
  experience_based: '경험에 근거한 표현을 다듬었습니다.',
  planning_stage: '시점을 설명하는 표현을 간결하게 다듬었습니다.',
  request_delivery: '전달 의사를 직접적인 표현으로 다듬었습니다.',
  sharing: '공유 의사를 나타내는 표현을 다듬었습니다.',
  keep: '중요하게 여기는 행동을 나타내는 표현을 다듬었습니다.',
  reviewing: '검토 행동을 간결한 동사로 다듬었습니다.',
  review_frame: '명사 중심 표현을 동사 중심 문장으로 다듬었습니다.',
  nominal_frame: '명사 중심 표현을 동사 중심 문장으로 다듬었습니다.',
  time_fronting: '시점이 먼저 드러나도록 문장 순서를 조정했습니다.'
};
function renderList() {
  if (!report) return;
  $('total').textContent = String(report.edits.length);
  $('list').replaceChildren();
  if (!report.edits.length) {
    emptyList(report.status === 'rolled_back' ? '검증을 통과하지 못해 원문을 유지했습니다.' : '제안할 편집이 없습니다. 원문을 유지합니다.', '이 결과는 문서 품질이나 의미의 정확성을 보증하지 않습니다.');
    return;
  }
  const showRuleSource = hasNeuralCorrection(report.edits);
  report.edits.forEach((edit, index) => {
    const label = element('div', undefined, `item${selected.has(edit.id) ? '' : ' excluded'}${generated(edit) ? ' generated-item' : ''}${focusedEditId === edit.id ? ' focused' : ''}`);
    label.dataset.editId = edit.id;
    const check = element('input'); check.type = 'checkbox';
    check.dataset.editId = edit.id;
    check.checked = selected.has(edit.id); check.disabled = busy || committed;
    check.setAttribute('aria-label', `제안 ${index + 1} 적용: ${edit.original} → ${edit.replacement || '삭제'}`);
    const body = element('span', undefined, 'item-body');
    const meta = element('span', undefined, 'item-meta');
    const decision = element('span', selected.has(edit.id) ? committed ? '적용 완료' : '선택됨' : (generated(edit) || edit.source === 'neural') && !committed ? '개별 선택 필요' : '제외됨');
    const neural = edit.source === 'neural';
    const category = generated(edit) ? '신경망 문장 제안' : neural ? (Object.hasOwn(NEURAL_TYPES, edit.edit_type) ? NEURAL_TYPES[edit.edit_type] : '교정') :
      (showRuleSource ? '규칙 · ' : '') + (edit.structure ? '문장 구조' : '표현 다듬기');
    const type = element('span', `${String(index + 1).padStart(2, '0')} / ${category}`, 'item-category');
    if (neural) type.append(element('span', '신경망 교정', 'neural-badge'));
    meta.append(type, decision);
    const change = element('span', undefined, 'item-change');
    const arrow = element('span', '→', 'change-arrow'); arrow.setAttribute('aria-hidden', 'true');
    change.append(element('del', edit.original || '(삽입 위치)'), arrow, element('strong', edit.replacement || '(삭제)'));
    body.append(meta, change, element('small', neural ? edit.reason : REASONS[edit.rule] || edit.reason, 'item-reason'));
    if (generated(edit)) body.append(element('small', '생성 제안 · 의미와 사실을 직접 확인해 주세요. 선택하면 같은 구간의 다른 제안이 해제됩니다.', 'generation-note'));
    const choice = element('label', undefined, 'edit-select-label'); choice.append(check, element('span', `제안 ${index + 1} 선택`, 'sr'));
    const locate = element('button', '원문 위치', 'edit-location text-button'); locate.type = 'button';
    locate.dataset.editId = edit.id; locate.disabled = busy;
    locate.setAttribute('aria-label', `제안 ${index + 1} 원문 위치로 이동 · 선택 상태 유지`);
    locate.addEventListener('click', () => locateEdit(edit)); body.append(locate);
    label.append(choice, body); $('list').append(label);
    check.addEventListener('change', () => {
      let removed = 0;
      if (check.checked) {
        for (const other of report.edits) {
          if (other.id !== edit.id && selected.has(other.id) && overlaps(edit, other)) { selected.delete(other.id); removed++; }
        }
        selected.add(edit.id);
      } else selected.delete(edit.id);
      renderList();
      Array.from($('list').querySelectorAll('input')).find(input => input.dataset.editId === edit.id)?.focus({preventScroll: true});
      draw(); status(`${selected.size}개 제안을 선택했습니다.${removed ? ` 같은 구간의 다른 제안 ${removed}개를 해제했습니다.` : ' 선택한 수정만 적용할 수 있습니다.'}`);
    });
  });
}
function begin() {
  const token = ++epoch;
  client.cancel();
  controller?.abort(); controller = new AbortController(); busy = true;
  committed = false; committedText = ''; committedGeneratedCount = 0; buttons();
  return {token, signal: controller.signal};
}
function finish(token) {
  // An obsolete request must never change a newer request's busy state or UI.
  if (token !== epoch) return;
  busy = false; controller = null;
  if (report) renderList(); buttons();
}
$('review').addEventListener('click', async () => {
  if (busy || validation() || !src.value.trim()) return;
  const payload = {text: src.value, genre: $('genre').value, allow_structure: $('structure').checked, required: requiredTerms(), generation_mode: $('generator').checked ? 'suggest' : 'off'};
  report = null; request = null; selected.clear();
  focusedEditId = null;
  const {token, signal} = begin();
  publishInsights({state: 'reviewing', review: null, accept: null, generation: null, checks: []});
  emptyPreview('문장을 살펴보고 있습니다.', '원문은 그대로 유지됩니다.');
  emptyList('편집 제안을 찾고 있습니다.'); $('total').textContent = '0'; clearDiagnostics();
  badge('분석 중'); step('review'); status('문서를 분석하고 있습니다.');
  $('generation-status').textContent = $('generator').checked ? '기본 편집과 신경망 문장 제안을 함께 살펴보고 있습니다.' : '';
  try {
    const response = await client.review(payload, {signal}), data = response.data;
    if (token !== epoch) return;
    request = payload; report = data; selected = defaultChoices(data.edits); draw(); generationStatus(data); renderDiagnostics(data);
    publishInsights({...runSummary('review', response), state: data.status === 'rolled_back' ? 'rolled_back' : 'reviewed'});
    if (data.status !== 'rolled_back') window.HWTPortal?.recordReview({characters: length(payload.text), genre: payload.genre, suggestions: data.edits.length});
    const skipped = data.units?.filter(unit => unit.status === 'unit_limit').length || 0;
    const suffix = skipped ? ` 600자를 넘는 문장 ${skipped}개는 분석에서 제외됐습니다.` : '';
    if (data.status === 'rolled_back') { badge('검증 실패', 'error'); status('검증을 통과하지 못해 원문을 유지했습니다. 다시 분석해 주세요.', true); }
    else if (!data.edits.length) { badge('변경 없음'); status(`제안할 편집이 없습니다. 원문을 유지합니다.${suffix}`); }
    else status(`${data.edits.length}개의 제안을 검토하세요. 아직 원문에는 적용되지 않았습니다.${suffix}`);
  } catch (error) {
    if (token !== epoch) return;
    report = null; request = null;
    emptyPreview('분석을 완료하지 못했습니다.', '입력한 원문은 왼쪽에 그대로 남아 있습니다.');
    emptyList('분석 결과가 없습니다. 다시 시도해 주세요.'); badge('분석 실패', 'error'); status(error.message, true); clearDiagnostics();
    generationStatus();
    publishInsights({state: 'error', review: {status: 'error', roundTripMs: null, editCount: null}, accept: null, generation: null, checks: []});
  } finally { finish(token); }
});
$('accept').addEventListener('click', async () => {
  if (busy || !report || !request || committed || report.status === 'rolled_back') return;
  const payload = {...request, source_sha256: report.source_sha256, selected_ids: [...selected]};
  const {token, signal} = begin(); renderList(); badge('재검증 중'); status('선택한 편집을 서버에서 다시 검증하고 있습니다.');
  publishInsights({state: 'accepting', accept: null});
  try {
    const response = await client.accept(payload, report, {signal}), data = response.data;
    if (token !== epoch) return;
    const unchanged = !payload.selected_ids.length && data.output === payload.text && data.applied === false;
    const checksPassed = data.checks && Object.keys(data.checks).length > 0 && Object.values(data.checks).every(value => value === true);
    if (data.status !== 'user_selected' || (!data.applied && !unchanged) || !checksPassed) {
      preview.className = 'preview'; preview.textContent = request.text;
      report = null; request = null; selected.clear(); $('total').textContent = '0';
      emptyList('적용이 취소됐습니다. 원문을 다시 분석해 주세요.');
      $('generation-status').textContent = '';
      publishInsights({...runSummary('accept', response), state: 'rolled_back'});
      badge('원문 유지', 'error'); status('검증을 통과하지 못해 원문을 유지했습니다. 결과는 확정되지 않았습니다.', true); return;
    }
    preview.className = 'preview'; preview.replaceChildren();
    const chars = cp(data.output); let pos = 0;
    for (const edit of data.edits.slice().sort((a, b) => a.preview_start - b.preview_start)) {
      preview.append(document.createTextNode(chars.slice(pos, edit.preview_start).join('')));
      const mark = element('u', chars.slice(edit.preview_start, edit.preview_end).join(''), edit.id === focusedEditId ? 'focused-edit' : '');
      mark.dataset.editId = edit.id;
      if (!edit.replacement) { mark.classList.add('deletion-mark'); mark.setAttribute('aria-label', `삭제: ${edit.original}`); }
      preview.append(mark); pos = edit.preview_end;
    }
    preview.append(document.createTextNode(chars.slice(pos).join('')));
    committed = true; committedText = data.output; committedGeneratedCount = data.edits.filter(generated).length;
    badge(unchanged ? '원문 유지 확인' : '선택 적용 완료', 'applied'); step('apply');
    generationStatus(report);
    publishInsights({...runSummary('accept', response), state: 'confirmed'});
    status(unchanged ? '원문 유지가 확인됐습니다. 원문을 복사할 수 있습니다.' : '선택한 수정이 적용됐습니다. 의미와 사실을 직접 확인해 주세요.');
  } catch (error) {
    if (token !== epoch) return;
    badge('미확정 · 재시도 가능', 'error'); status(error.message, true);
    publishInsights({state: 'error', accept: {status: 'error', roundTripMs: null, editCount: null}});
  } finally { finish(token); }
});
$('all').addEventListener('click', () => {
  if (!report || busy || committed) return;
  selected = defaultChoices(report.edits); renderList(); draw();
  status(hasNeuralCorrection(report.edits) ? '규칙 제안을 선택했습니다. 신경망 교정은 내용을 확인한 뒤 개별 선택해 주세요.' :
    $('generator').checked ? '규칙 제안을 선택했습니다. 신경망 제안은 내용을 확인한 뒤 개별 선택해 주세요.' : '모든 제안을 선택했습니다. 아직 원문에는 적용되지 않았습니다.');
});
$('none').addEventListener('click', () => { if (!report || busy || committed) return; selected.clear(); renderList(); draw(); status('모든 제안을 제외했습니다. 원문을 유지할 수 있습니다.'); });
$('restore-original')?.addEventListener('click', () => {
  if (busy || !report || report.status === 'rolled_back') return;
  epoch++; controller?.abort(); controller = null; client.cancel();
  committed = false; committedText = ''; committedGeneratedCount = 0; selected.clear(); focusedEditId = null;
  renderList(); draw(); generationStatus(report); step('review');
  publishInsights({...runSummary('review', {data: report, roundTripMs: insights.review?.roundTripMs ?? null}), state: 'reviewed'});
  status('확정을 취소하고 원문 미리보기로 복원했습니다. 제안을 다시 선택하거나 원문 유지 확인 후 복사할 수 있습니다.');
});
$('jump-suggestions')?.addEventListener('click', () => {
  const heading = $('suggestions-heading'); if (!heading) return;
  heading.setAttribute('tabindex', '-1'); heading.focus({preventScroll: true}); heading.scrollIntoView({block: 'start', behavior: 'auto'});
});
$('copy').addEventListener('click', async () => {
  if (!committed || busy) return;
  const token = epoch, text = committedText;
  try { await navigator.clipboard.writeText(text); if (token === epoch) status('확정된 결과를 복사했습니다.'); }
  catch {
    if (token !== epoch) return;
    const range = document.createRange(); range.selectNodeContents(preview);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); preview.focus();
    status('클립보드 접근이 허용되지 않았습니다. 선택된 결과를 직접 복사해 주세요.', true);
  }
});
// Keep the source and the preview on the same lines. Both panes share font, line
// height and padding, so the same scroll offset shows the same lines.
let syncingScroll = false;
function syncScroll(from, to) {
  if (syncingScroll) return;
  const target = to.scrollHeight - to.clientHeight;
  if (target <= 0) return;
  syncingScroll = true;
  to.scrollTop = Math.min(from.scrollTop, target);
  requestAnimationFrame(() => { syncingScroll = false; });
}
src.addEventListener('scroll', () => syncScroll(src, preview), {passive: true});
preview.addEventListener('scroll', () => syncScroll(preview, src), {passive: true});
$('clear').addEventListener('click', () => { src.value = ''; $('required').value = ''; invalidate('문서와 편집 내역을 지웠습니다.'); src.focus(); });
$('example').addEventListener('click', () => { src.value = EXAMPLE; $('required').value = ''; $('genre').value = 'general'; $('structure').checked = false; invalidate('예문을 불러왔습니다. 문서를 분석해 보세요.'); src.focus(); });
$('generation-example').addEventListener('click', () => { src.value = '자료를 검토해서 전달했습니다.'; $('required').value = ''; $('genre').value = 'general'; $('structure').checked = false; $('generator').checked = true; invalidate('신경망 예문을 불러왔습니다. 분석 후 생성 제안을 직접 선택해 보세요.'); src.focus(); });
for (const id of ['source', 'required']) $(id).addEventListener('input', () => invalidate('입력이 바뀌었습니다. 다시 분석해 주세요.'));
for (const id of ['genre','structure','generator','required']) $(id).addEventListener('change',()=>{manualSettings=true;});
for (const id of ['genre', 'structure', 'generator']) $(id).addEventListener('change', () => invalidate('설정이 바뀌었습니다. 다시 분석해 주세요.'));
$('save-history').addEventListener('click', () => {
  if (!committed || busy || !request) return;
  window.HWTPortal?.saveDocument({source_sha256:report.source_sha256,selected_ids:[...selected],original: request.text, output: committedText, genre: request.genre,
    allow_structure: request.allow_structure, generation_mode: request.generation_mode, required: [...request.required]});
});
window.HWTEditor = Object.freeze({
  preferences(p,apply) {
    if (!apply && (manualSettings || busy || report || src.value)) return;
    manualSettings=true;
    defaults = p.protected_terms;
    $('genre').value = p.default_genre;
    $('structure').checked = p.allow_structure;
    $('generator').checked = !$('generator').disabled && p.generation_mode === 'suggest';
    if (apply) invalidate('저장한 편집 설정을 적용했습니다.'); else buttons();
  },
  quota(data) {
    allowance = data;
    const locked = !!data?.limits_enforced && !data.limits.generation;
    $('generator').disabled = $('generation-example').disabled = locked;
    if (locked && $('generator').checked) {
      $('generator').checked = false;
      invalidate('현재 플랜에서는 생성 모델의 문장 제안을 사용할 수 없습니다.');
    }
    buttons();
  },
  feedback() {
    if (!committed || !report || report.shared) return;
    const current = report;
    return {version:current.version,active:()=>current===report && !current.shared,done(){current.shared=true;buttons();},events:report.edits.map(e=>({
      rule:e.rule,source:e.source,decision:selected.has(e.id)?'accepted':'rejected'
    }))};
  },
  load(doc) {
    manualSettings=true;
    src.value = doc.original;
    $('genre').value = doc.genre || 'general';
    $('structure').checked = !!doc.allow_structure;
    $('generator').checked = !$('generator').disabled && doc.generation_mode === 'suggest';
    $('required').value = (doc.required || []).join('\n');
    invalidate('보관한 원문과 설정을 불러왔습니다. 다시 분석해 주세요.');
    location.hash = 'editor';
    src.focus();
  },
  clear() {
    defaults=[]; manualSettings=false;
    src.value = ''; $('required').value = ''; $('genre').value = 'general';
    $('structure').checked = false; $('generator').checked = true;
    invalidate('세션을 종료하고 문서와 편집 내역을 지웠습니다.');
  }
});
invalidate();
window.HWTServiceHealth = client.health().then(({data}) => data).catch(() => null);
window.HWTServiceHealth.then(data => {
  if (!data) { $('engine-status').textContent = '서버 연결을 확인해 주세요'; return; }
  $('engine-status').textContent = `Engine ${data.engine_version} · ${data.mode === 'hosted_demo' ? '온라인 체험' : '로컬 서비스'}`;
  if (insights.engineVersionSource !== 'review') publishInsights({engineVersion: data.engine_version, serviceVersion: data.service_version, engineVersionSource: 'health'});
});
