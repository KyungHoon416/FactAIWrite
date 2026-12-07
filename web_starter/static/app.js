'use strict';
const $ = id => document.getElementById(id);
const src = $('source'), preview = $('preview');
const cp = text => Array.from(text), length = text => cp(text).length;
const EXAMPLE = '실무 경험을 축적했습니다. 자료를 검토하여 전달했습니다.';
let report = null, request = null, selected = new Set(), busy = false;
let committed = false, committedText = '', epoch = 0, controller = null;
const generated = edit => edit.source === 'generator';
const overlaps = (a, b) => a.start < b.end && b.start < a.end;
const defaultChoices = edits => new Set(edits.filter(edit => !generated(edit) && edit.default_selected !== false).map(edit => edit.id));

function generationStatus(data = null) {
  const target = $('generation-status');
  target.classList.remove('error');
  if (!$('generator').checked) { target.textContent = ''; return; }
  if (!data) { target.textContent = '신경망 제안은 자동으로 선택되지 않습니다. 같은 구간의 제안은 하나만 선택할 수 있습니다.'; return; }
  const g = data.generation;
  if (!g) { target.textContent = '신경망 제안 상태를 확인할 수 없습니다. 서비스 버전을 확인해 주세요.'; return; }
  const count = data.edits.filter(generated).length;
  if (committed) {
    const appliedCount = data.edits.filter(edit => generated(edit) && selected.has(edit.id)).length;
    target.textContent = appliedCount ? `신경망 문장 제안 ${appliedCount}개를 반영했습니다. 사용하기 전에 의미와 사실을 다시 확인해 주세요.` : '선택한 결과를 확정했습니다. 신경망 제안은 적용하지 않았습니다.';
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
    : '추가할 신경망 제안이 없습니다. 원문 유지·기존 제안 중복·보호 및 검증 조건에 따라 보류될 수 있습니다.';
  if (limited) target.textContent += ' 처리 한도에 도달해 일부 문장은 생성 검토를 생략했습니다.';
  else if (g.skipped > 0) target.textContent += ' 길이·보호 조건 또는 처리 한도로 일부 문장은 생략했습니다.';
}

function element(tag, text, className) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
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
  $('all').textContent = $('generator').checked ? '규칙만 선택' : '전체 선택';
  $('copy').disabled = busy || !committed;
  $('share-stats').hidden = !committed || !report?.edits.length || !window.HWTAuth?.profile;
  $('share-stats').disabled = busy || report?.shared === true;
  $('save-history').disabled = busy || !committed;
  $('selection-count').textContent = report ? `${selected.size}개 선택 · ${report.edits.length - selected.size}개 제외` : '선택 대기';
  document.querySelector('.workspace').setAttribute('aria-busy', String(busy));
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
  busy = false; report = null; request = null; selected.clear();
  committed = false; committedText = '';
  emptyPreview();
  emptyList('아직 편집 제안이 없습니다.', '분석 후 표현별로 변경 내용과 이유를 확인할 수 있어요.');
  $('total').textContent = '0';
  $('count').textContent = `${length(src.value).toLocaleString('ko-KR')} / 20,000자`;
  badge('분석 전'); step('input');
  generationStatus();
  status(message || (src.value.trim() ? '준비됐습니다. 문서를 분석해 주세요.' : '편집할 문서를 입력하세요.'));
  buttons();
}
function draw() {
  if (!report) return;
  const chars = cp(report.original); let pos = 0;
  preview.className = 'preview'; preview.replaceChildren();
  for (const edit of report.edits.filter(edit => selected.has(edit.id)).sort((a, b) => a.start - b.start)) {
    preview.append(document.createTextNode(chars.slice(pos, edit.start).join('')));
    preview.append(element('u', edit.replacement));
    pos = edit.end;
  }
  preview.append(document.createTextNode(chars.slice(pos).join('')));
  badge(`${selected.size}개 선택 · 미확정`); buttons();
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
  report.edits.forEach((edit, index) => {
    const label = element('label', undefined, `item${selected.has(edit.id) ? '' : ' excluded'}${generated(edit) ? ' generated-item' : ''}`);
    const check = element('input'); check.type = 'checkbox';
    check.dataset.editId = edit.id;
    check.checked = selected.has(edit.id); check.disabled = busy || committed;
    check.setAttribute('aria-label', `제안 ${index + 1} 적용: ${edit.original} → ${edit.replacement || '삭제'}`);
    const body = element('span', undefined, 'item-body');
    const meta = element('span', undefined, 'item-meta');
    const decision = element('span', selected.has(edit.id) ? committed ? '적용 완료' : '선택됨' : generated(edit) && !committed ? '개별 선택 필요' : '제외됨');
    const category = generated(edit) ? '신경망 문장 제안' : edit.structure ? '문장 구조' : '표현 다듬기';
    meta.append(element('span', `${String(index + 1).padStart(2, '0')} / ${category}`, 'item-category'), decision);
    const change = element('span', undefined, 'item-change');
    const arrow = element('span', '→', 'change-arrow'); arrow.setAttribute('aria-hidden', 'true');
    change.append(element('del', edit.original || '(삽입 위치)'), arrow, element('strong', edit.replacement || '(삭제)'));
    body.append(meta, change, element('small', REASONS[edit.rule] || edit.reason, 'item-reason'));
    if (generated(edit)) body.append(element('small', '생성 제안 · 의미와 사실을 직접 확인해 주세요. 선택하면 같은 구간의 다른 제안이 해제됩니다.', 'generation-note'));
    label.append(check, body); $('list').append(label);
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
async function post(path, payload, signal) {
  let response;
  const headers = {'Content-Type': 'application/json'};
  // Signed-in members' reviews count against their plan (server-side quota).
  const member = path === '/api/review' ? window.HWTAuth?.user : null;
  try {
    if (member) {
      headers.Authorization = 'Bearer ' + await member.getIdToken();
      headers['Idempotency-Key'] = crypto.randomUUID();
    }
    response = await fetch(path, {method: 'POST', headers, body: JSON.stringify(payload), signal});
  }
  catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('서버에 연결할 수 없습니다. 로컬 서버 실행 상태를 확인해 주세요.');
  }
  let data;
  try { data = await response.json(); } catch { throw new Error('서버 응답을 읽을 수 없습니다. 다시 분석해 주세요.'); }
  if (!response.ok) {
    if ([403,413,429].includes(response.status) && member) window.HWTPortal?.syncUsage();
    const messages = {413: '요청 크기가 너무 큽니다. 문서와 보호 표현을 줄여 주세요.', 429: '요청이 많습니다. 잠시 후 다시 시도해 주세요.', 503: '편집 엔진이 준비되지 않았거나 사용 중입니다. 잠시 후 다시 시도해 주세요.', 504: '처리 시간이 초과됐습니다. 문서를 나누어 다시 분석해 주세요.'};
    // Plan limits and account errors carry a specific server message; prefer it.
    const specific = [401, 403, 409, 413, 429].includes(response.status) && typeof data.detail === 'string' ? data.detail : '';
    throw new Error(specific || messages[response.status] || (typeof data.detail === 'string' ? data.detail : '요청을 처리하지 못했습니다. 다시 시도해 주세요.'));
  }
  return data;
}
function begin() {
  const token = ++epoch;
  controller?.abort(); controller = new AbortController(); busy = true;
  committed = false; committedText = ''; buttons();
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
  const {token, signal} = begin();
  emptyPreview('문장을 살펴보고 있습니다.', '원문은 그대로 유지됩니다.');
  emptyList('편집 제안을 찾고 있습니다.'); $('total').textContent = '0';
  badge('분석 중'); step('review'); status('문서를 분석하고 있습니다.');
  $('generation-status').textContent = $('generator').checked ? '기본 편집과 신경망 문장 제안을 함께 살펴보고 있습니다.' : '';
  try {
    const data = await post('/api/review', payload, signal);
    if (token !== epoch) return;
    if (data.original !== payload.text || !Array.isArray(data.edits) || data.offset_unit !== 'unicode_codepoint') throw new Error('원문과 응답이 일치하지 않습니다. 다시 분석해 주세요.');
    request = payload; report = data; selected = defaultChoices(data.edits); draw(); generationStatus(data);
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
    emptyList('분석 결과가 없습니다. 다시 시도해 주세요.'); badge('분석 실패', 'error'); status(error.message, true);
    generationStatus();
  } finally { finish(token); }
});
$('accept').addEventListener('click', async () => {
  if (busy || !report || !request || committed || report.status === 'rolled_back') return;
  const payload = {...request, source_sha256: report.source_sha256, selected_ids: [...selected]};
  const {token, signal} = begin(); renderList(); badge('재검증 중'); status('선택한 편집을 서버에서 다시 검증하고 있습니다.');
  try {
    const data = await post('/api/accept', payload, signal);
    if (token !== epoch) return;
    const unchanged = !payload.selected_ids.length && data.output === payload.text && data.applied === false;
    const checksPassed = data.checks && Object.keys(data.checks).length > 0 && Object.values(data.checks).every(value => value === true);
    if (data.status !== 'user_selected' || (!data.applied && !unchanged) || !checksPassed) {
      preview.className = 'preview'; preview.textContent = request.text;
      report = null; request = null; selected.clear(); $('total').textContent = '0';
      emptyList('적용이 취소됐습니다. 원문을 다시 분석해 주세요.');
      $('generation-status').textContent = '';
      badge('원문 유지', 'error'); status('검증을 통과하지 못해 원문을 유지했습니다. 결과는 확정되지 않았습니다.', true); return;
    }
    preview.className = 'preview'; preview.replaceChildren();
    const chars = cp(data.output); let pos = 0;
    for (const edit of data.edits.slice().sort((a, b) => a.preview_start - b.preview_start)) {
      preview.append(document.createTextNode(chars.slice(pos, edit.preview_start).join('')));
      preview.append(element('u', chars.slice(edit.preview_start, edit.preview_end).join(''))); pos = edit.preview_end;
    }
    preview.append(document.createTextNode(chars.slice(pos).join('')));
    committed = true; committedText = data.output; badge(unchanged ? '원문 유지 확인' : '선택 적용 완료', 'applied'); step('apply');
    generationStatus(report);
    status(unchanged ? '원문 유지가 확인됐습니다. 원문을 복사할 수 있습니다.' : '선택한 수정이 적용됐습니다. 의미와 사실을 직접 확인해 주세요.');
  } catch (error) {
    if (token !== epoch) return;
    badge('미확정 · 재시도 가능', 'error'); status(error.message, true);
  } finally { finish(token); }
});
$('all').addEventListener('click', () => { if (!report || busy || committed) return; selected = defaultChoices(report.edits); renderList(); draw(); status($('generator').checked ? '규칙 제안을 선택했습니다. 신경망 제안은 내용을 확인한 뒤 개별 선택해 주세요.' : '모든 제안을 선택했습니다. 아직 원문에는 적용되지 않았습니다.'); });
$('none').addEventListener('click', () => { if (!report || busy || committed) return; selected.clear(); renderList(); draw(); status('모든 제안을 제외했습니다. 원문을 유지할 수 있습니다.'); });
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
      invalidate('현재 플랜에서는 규칙 제안만 사용할 수 있습니다.');
    }
    buttons();
  },
  feedback() {
    if (!committed || !report || report.shared) return;
    const current = report;
    return {version:current.version,active:()=>current===report && !current.shared,done(){current.shared=true;buttons();},events:report.edits.map(e=>({
      rule:e.rule,source:generated(e)?'generator':'rule',decision:selected.has(e.id)?'accepted':'rejected'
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
fetch('/api/health').then(response => { if (!response.ok) throw new Error(); return response.json(); }).then(data => { $('engine-status').textContent = `Engine ${data.engine_version} · ${data.mode === 'hosted_demo' ? '온라인 체험' : '로컬 서비스'}`; }).catch(() => { $('engine-status').textContent = '로컬 서버 연결을 확인해 주세요'; });
