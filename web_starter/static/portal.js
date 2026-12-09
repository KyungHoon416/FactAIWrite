/* Account-backed workspaces and separate in-tab guest sessions. */
(() => {
  'use strict';
  const portal = document.getElementById('portal-view');
  const editor = document.getElementById('editor-view');
  if (!portal || !editor) return;
  const genres = {general: '일반 문서', resume: '자기소개서', business: '업무 문서', academic: '학술 문서'};
  // Keep owner-supplied publication details empty until the operator provides them.
  const TRAFFIC_OPERATOR = {name: 'HaeDab', contact: 'HaeDab 정보보호팀 · dbwjdals99@gmail.com', effectiveDate: '2026년 12월 12일'};
  const TRAFFIC_NOTICE = [
    ['동의하거나 철회하는 방법', [
      '수집이 활성화된 환경에서 화면 하단의 “이 탭의 이용 통계 제공 (선택)”을 체크하면 그때부터 전송합니다. 동의하지 않아도 편집과 계정 기능을 이용할 수 있습니다.',
      '동의는 현재 탭에 적용됩니다. 같은 체크를 해제하면 이후 전송이 중단되고 이 탭에 저장한 세션 번호가 지워집니다. 문서 보관이나 편집 제안에 대한 피드백 동의는 바뀌지 않습니다.',
      '브라우저의 추적 안 함(Do Not Track) 또는 Global Privacy Control이 켜져 있거나 인증 상태를 확인할 수 없으면 수집하지 않습니다. 관리자 계정의 활동도 집계에서 제외합니다.']],
    ['무엇을 집계하나요?', [
      '화면과 기능을 개선하기 위해 방문 경로(검색·SNS·광고 등), 화면 조회, 버튼·링크 클릭, 편집 제안 검토·선택 적용 단계를 집계합니다. 방문 경로는 정해진 분류만 보내며 출처를 알 수 없는 방문은 직접 방문과 함께 표시합니다.',
      '방문 경로는 세션이 시작될 때, 조회와 클릭은 각 활동이 발생할 때의 로그인 상태를 기준으로 회원·비회원으로 나눕니다. 서버가 로그인 여부를 확인하며, 클릭 자체를 분석 성공으로 세지 않습니다.']],
    ['어떤 정보가 남나요?', [
      '이용 통계 저장소에 문서 원문·제목·입력값, 회원 아이디, 이메일, IP 주소, 전체 URL이나 검색어를 저장하지 않습니다. 서비스 운영을 위한 접속 로그는 이 통계와 별도로 남을 수 있습니다.',
      '중복 집계를 막기 위한 무작위 이벤트·세션 번호는 서버가 받은 시점부터 7일 후 만료됩니다. 한국 시간 기준 일별 합계는 해당 날짜 시작부터 400일 후 만료됩니다. 만료된 기록은 자동 삭제 대상이며 실제 삭제에는 시간이 걸릴 수 있습니다.',
      '이미 반영된 일별 합계에는 개인을 식별하는 정보가 없어 동의를 철회하거나 탈퇴해도 내 활동만 따로 지울 수 없습니다.']]
  ];
  const plans = {
    free: {name: 'Free', tagline: '가볍게 시작하는 문장 정리', monthly: 0, yearly: 0, quota: 20,
      features: ['기본 편집 흐름 살펴보기', '이 탭의 문서 기록 최대 20개', '사용량 화면 체험']},
    plus: {name: 'Plus', tagline: '매일 쓰는 문서에 조금 더 여유를', monthly: 9900, yearly: 94800, quota: 300,
      features: ['월 300회 한도 설계 예시', '플랜 변경·해지 화면 체험', '실제 편집 기능은 Free와 동일']},
    team: {name: 'Team', tagline: '함께 쓰는 작업 공간의 다음 모습', monthly: 29900, yearly: 286800, quota: 1200,
      features: ['월 1,200회 한도 설계 예시', '팀 운영 기능은 별도 준비 중', '팀 초대·공유 기능은 미연결']}
  };
  const titles = {home:'내 문장에 필요한 수정만',about:'서비스 소개',models:'신경망 정보',error:'페이지 안내',privacy:'개인정보 및 동의',help:'이용 안내',support:'고객 지원',settings:'문체 설정',editor: '문서 편집실', login: '로그인 화면 체험', signup: '회원가입 화면 체험',
    pricing: '플랜 둘러보기', billing: '플랜 관리', usage: '사용량', history: '문서 이력',
    account: '내 체험 계정'};
  const realTitles = {login: '로그인', signup: '회원가입', account: '내 계정'};
  const state = {account:null, plan:'free', cycle:'monthly', cancelled:false, pricingCycle:'monthly',
    documents:[], requests:[], reviewCount:0, characters:0, suggestions:0, startedAt:Date.now(),
    query:'', genre:'all', sort:'recent'};
  let sequence = 0, routeName = 'home', activeDialog = null, noticeTimer = null;
  const money = value => value.toLocaleString('ko-KR') + '원';
  const number = value => value.toLocaleString('ko-KR');
  const date = value => new Intl.DateTimeFormat('ko-KR', {month:'short', day:'numeric', hour:'2-digit', minute:'2-digit', timeZone:'Asia/Seoul'}).format(new Date(value));
  const id = prefix => prefix + '-' + Date.now().toString(36) + '-' + (++sequence);
  function node(tag, text, className, attributes) {
    const result = document.createElement(tag);
    if (text !== undefined && text !== null) result.textContent = String(text);
    if (className) result.className = className;
    if (attributes) for (const [key, value] of Object.entries(attributes)) result.setAttribute(key, value);
    return result;
  }
  function add(parent, ...children) { children.flat().filter(Boolean).forEach(child => parent.append(child)); return parent; }
  function button(text, action, className = 'secondary', attributes) {
    const result = node('button', text, className, {type:'button', ...attributes});
    if (action) result.addEventListener('click', action);
    return result;
  }
  function link(text, route, className = 'portal-link') {
    return node('a', text, className, {href:'#' + route});
  }
  const live = node('div', '', 'portal-toast', {id:'portal-live', role:'status', 'aria-live':'polite', 'aria-atomic':'true'});
  live.hidden = true; document.body.append(live);
  function notify(message, error = false) {
    clearTimeout(noticeTimer); live.textContent = message; live.hidden = false;
    live.classList.toggle('is-error', error);
    noticeTimer = setTimeout(() => { live.hidden = true; live.textContent = ''; }, 6500);
  }
  function banner(message, kind = '') {
    return add(node('div', null, 'portal-notice ' + kind),
      node('span', kind === 'warm' ? '설계 예시' : '이 탭에서만', 'portal-pill'),
      node('p', message));
  }
  function heading(eyebrow, title, description, action) {
    const copy = add(node('div'), node('p', eyebrow, 'eyebrow'),
      node('h1', title, 'portal-title', {id:'portal-heading', tabindex:'-1'}), node('p', description, 'portal-lead'));
    return add(node('div', null, 'portal-page-head'), copy, action);
  }
  function card(title, description) {
    const result = node('section', null, 'portal-card');
    if (title) add(result, node('h2', title));
    if (description) add(result, node('p', description, 'portal-muted'));
    return result;
  }
  function stat(label, value, hint, elementId) {
    return add(node('div', null, 'portal-stat'), node('span', label, 'portal-stat-label'),
      node('strong', value, '', elementId ? {id:elementId} : null), node('small', hint));
  }
  function empty(title, description, action) {
    return add(node('div', null, 'portal-empty'), node('span', '—', 'portal-empty-mark', {'aria-hidden':'true'}),
      node('h2', title), node('p', description), action);
  }
  function actions(...children) { return add(node('div', null, 'portal-actions'), ...children); }
  function inputField(labelText, inputId, options = {}) {
    const wrap = node('div', null, 'portal-field');
    const label = node('label', labelText, '', {for:inputId});
    const input = node('input', null, '', {id:inputId, type:options.type || 'text',
      autocomplete:options.autocomplete || 'off', ...options.attributes});
    if (options.value !== undefined) input.value = options.value;
    if (options.placeholder) input.placeholder = options.placeholder;
    if (options.maxLength) input.maxLength = options.maxLength;
    add(wrap, label, input);
    if (options.help) {
      const help = node('small', options.help, 'portal-field-help', {id:inputId + '-help'});
      input.setAttribute('aria-describedby', inputId + '-help'); wrap.append(help);
    }
    return {wrap, input};
  }
  function selectField(label, fieldId, options, selected) {
    const wrap = node('div', null, 'portal-field');
    const select = node('select', null, '', {id:fieldId});
    for (const [value, title] of Object.entries(options)) select.append(node('option', title, '', {value}));
    select.value = selected;
    add(wrap, node('label', label, '', {for:fieldId}), select);
    return {wrap, input:select};
  }
  function openModal(title, description, build, options = {}) {
    if (activeDialog) { const old = activeDialog; activeDialog = null; old.dataset.replacing = "true"; old.close(); old.remove(); }
    const previous = document.activeElement;
    const dialog = node('dialog', null, 'portal-dialog' + (options.wide ? ' is-wide' : ''),
      {id:'portal-dialog', 'aria-labelledby':'portal-dialog-title'});
    if (description) dialog.setAttribute('aria-describedby','portal-dialog-description');
    const top = add(node('div', null, 'portal-dialog-head'),
      node('h2', title, '', {id:'portal-dialog-title'}),
      button('×', () => dialog.close(), 'portal-close', {'aria-label':'대화상자 닫기'}));
    dialog.append(top);
    if (description) dialog.append(node('p', description, 'portal-dialog-description', {id:'portal-dialog-description'}));
    const content = node('div', null, 'portal-dialog-content');
    dialog.append(content);
    build(content, dialog);
    dialog.addEventListener('close', () => {
      if (activeDialog === dialog) activeDialog = null;
      const replaced = dialog.dataset.replacing === 'true';
      dialog.remove();
      if (options.onClose) options.onClose();
      if (!replaced && !activeDialog) {
        if (previous?.isConnected && !previous.closest('[hidden]')) previous.focus();
        else (portal.querySelector('h1') || document.getElementById('page-title'))?.focus();
      }
    }, {once:true});
    document.body.append(dialog); activeDialog = dialog; dialog.showModal();
    const focus = dialog.querySelector('[autofocus]') || dialog.querySelector('input,select,button');
    focus?.focus();
    return dialog;
  }
  function confirmAction(title, description, label, confirmId, action, danger = false) {
    openModal(title, description, (content, dialog) => {
      content.append(actions(button('취소', () => dialog.close()),
        button(label, () => { dialog.close(); action(); }, danger ? 'portal-danger' : '', {id:confirmId})));
    });
  }
  function navigate(route) {
    if (location.hash === '#' + route) renderRoute(true);
    else location.hash = route;
  }
  function updateHeader() {
    const account = document.getElementById('account-link');
    if (account) {
      const real = !localDemo();
      account.textContent = state.account ? (real ? '내 계정' : '내 체험 계정') : (real ? '로그인' : '로그인 체험');
      account.href = state.account ? '#account' : '#login';
      account.setAttribute('aria-label', account.textContent);
      if (['account','login','signup'].includes(routeName)) account.setAttribute('aria-current','page');
      else account.removeAttribute('aria-current');
    }
    const matching = routeName === 'billing' ? 'pricing' : routeName;
    document.querySelectorAll('#workspace-nav a').forEach(anchor => {
      const current = anchor.getAttribute('href') === '#' + matching;
      if (current) anchor.setAttribute('aria-current','page');
      else anchor.removeAttribute('aria-current');
    });
  }
  function resetWorkspace() {
    state.account = null; state.documents = []; state.requests = [];
    state.reviewCount = 0; state.characters = 0; state.suggestions = 0;
    state.plan = 'free'; state.cycle = 'monthly'; state.cancelled = false;
    state.pricingCycle = 'monthly'; state.startedAt = Date.now();
    state.query = ''; state.genre = 'all'; state.sort = 'recent';
    window.HWTEditor?.clear();
  }
  function startDemo(email = 'demo@example.test', name = '체험 사용자') {
    if(!localDemo()){notify('계정 연결을 확인한 뒤 다시 이용해 주세요.',true);return;}
    const switching = !!state.account && state.account.email.toLowerCase() !== email.toLowerCase();
    const begin = () => {
      if (switching) resetWorkspace();
      state.account = {email, name, startedAt:Date.now()};
      updateHeader(); navigate('account');
      notify(switching ? '이전 체험의 문서와 사용량을 지우고 새 체험을 시작했습니다. 실제 인증은 진행하지 않았습니다.' :
        '체험 계정을 시작했습니다. 실제 인증은 진행하지 않았으며 기존 문서와 사용량은 유지됩니다.');
    };
    if (switching) confirmAction('다른 체험 계정으로 바꿀까요?',
      '현재 편집 입력과 저장 문서, 사용량, 플랜을 모두 초기화합니다. 필요한 문서는 먼저 내려받으세요.',
      '초기화하고 전환', 'confirm-account-switch', begin, true);
    else begin();
  }
  function logout() {
    confirmAction('이 탭의 체험을 끝낼까요?',
      '체험 계정, 저장한 문서, 사용량, 플랜 선택과 현재 편집기 입력을 모두 지웁니다. 필요한 문서는 먼저 TXT로 내려받으세요.',
      '체험 종료·초기화', 'confirm-logout', () => {
        resetWorkspace(); navigate('editor'); updateHeader();
        notify('이 탭의 체험 정보와 문서를 초기화했습니다.');
      }, true);
  }

  function renderAuth(signup) {
    if(!localDemo()){renderUnavailable('계정');return;}
    const layout = node('div', null, 'portal-auth-layout');
    const story = add(node('aside', null, 'portal-auth-story'),
      node('p', 'YOUR WORDS, YOUR SPACE', 'eyebrow'),
      node('h2', '좋은 문장은,\n다시 쓰는 순간부터.'),
      node('p', '편집한 문서를 살펴보고,\n당신에게 맞는 작업 흐름을 찾아보세요.'),
      add(node('ol', null, 'portal-auth-points'),
        node('li', '원문을 지키는 선택형 편집'),
        node('li', '직접 저장한 문서만 이력에'),
        node('li', '사용량과 플랜을 한눈에')),
      node('small', '현재는 로컬 화면 체험입니다. 실제 인증 서버·계정 생성·외부 전송은 연결되어 있지 않습니다.'));
    const panel = card();
    add(panel, node('span', '계정 화면 미리보기', 'portal-pill'),
      node('h1', signup ? '나만의 작업 공간을\n살펴보세요.' : '다시 만나 반가워요.', 'portal-title',
        {id:'portal-heading', tabindex:'-1'}),
      node('p', '실제 계정에 쓰는 비밀번호 대신 체험용 문자열을 입력하세요. 입력한 비밀번호는 저장하지 않습니다.', 'portal-muted'));
    const tabs = add(node('div', null, 'portal-auth-tabs'),
      link('로그인 체험','login'), link('회원가입 체험','signup'));
    tabs.children[signup ? 1 : 0].setAttribute('aria-current','page'); panel.append(tabs);
    const form = node('form', null, 'portal-form', {autocomplete:'off'}); form.noValidate = true;
    const fields = {};
    if (signup) {
      fields.name = inputField('이름', 'demo-name', {placeholder:'체험에 사용할 이름', maxLength:40});
      form.append(fields.name.wrap);
    }
    fields.email = inputField('이메일 형식 확인', 'demo-email', {type:'email', value:'demo@example.test', maxLength:120,
      help:'예시 주소를 사용해도 됩니다. 확인 메일은 발송하지 않습니다.'});
    fields.password = inputField('체험용 비밀번호', 'demo-password', {type:'password', placeholder:'8자 이상의 체험용 문자열',
      maxLength:128, attributes:{'aria-describedby':'password-note'}});
    const passwordWrap = node('div', null, 'portal-password-wrap');
    fields.password.input.replaceWith(passwordWrap);
    passwordWrap.append(fields.password.input);
    const toggle = button('보기', () => {
      const show = fields.password.input.type === 'password';
      fields.password.input.type = show ? 'text' : 'password';
      toggle.textContent = show ? '숨기기' : '보기';
      toggle.setAttribute('aria-label', show ? '체험용 비밀번호 숨기기' : '체험용 비밀번호 표시');
      toggle.setAttribute('aria-pressed', String(show));
    }, 'portal-password-toggle', {'data-action':'toggle-password', 'aria-controls':'demo-password','aria-pressed':'false','aria-label':'체험용 비밀번호 표시'});
    passwordWrap.append(toggle);
    add(form, fields.email.wrap, fields.password.wrap, node('small','이 값으로 실제 계정의 비밀번호를 확인하지 않습니다.','portal-field-help',{id:'password-note'}));
    if (signup) {
      fields.confirm = inputField('체험용 비밀번호 확인','demo-confirm-password',{type:'password',maxLength:128});
      const consent = node('input', null, '', {type:'checkbox',id:'demo-consent'});
      fields.consent = {input:consent};
      add(form, fields.confirm.wrap, add(node('label', null, 'portal-check', {for:'demo-consent'}), consent,
        node('span','실제 계정이 만들어지지 않는 화면 체험임을 확인했습니다.')));
    }
    const error = node('p','','portal-form-error',{id:'auth-error',role:'alert'});
    const submit = node('button', signup ? '가입 화면 확인' : '체험 계정 시작', 'portal-full', {type:'submit',id:'auth-submit'});
    add(form, error, submit);
    form.addEventListener('submit', event => {
      event.preventDefault(); error.textContent = '';
      Object.values(fields).forEach(field => field.input.removeAttribute('aria-invalid'));
      const fail = (field, message) => {
        error.textContent = message; field.input.setAttribute('aria-invalid','true');
        field.input.setAttribute('aria-describedby','auth-error'); field.input.focus();
      };
      const email = fields.email.input.value.trim();
      if (signup && !fields.name.input.value.trim()) return fail(fields.name,'체험에 사용할 이름을 입력해 주세요.');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(fields.email,'이메일 형식을 확인해 주세요. 예: demo@example.test');
      if (Array.from(fields.password.input.value).length < 8) return fail(fields.password,'체험용 비밀번호를 8자 이상 입력해 주세요.');
      if (signup && fields.password.input.value !== fields.confirm.input.value) return fail(fields.confirm,'입력한 두 체험용 비밀번호가 다릅니다.');
      if (signup && !fields.consent.input.checked) return fail(fields.consent,'계정이 생성되지 않는 체험임을 확인해 주세요.');
      fields.password.input.value = '';
      if (signup) {
        fields.confirm.input.value = '';
        const name = fields.name.input.value.trim();
        form.replaceChildren(node('div','가입 화면 확인 완료','portal-success-title'),
          node('p','입력 형식을 확인했습니다. 실제 계정은 생성되지 않았고 비밀번호도 저장하지 않았습니다.','portal-muted'),
          button('체험 계정으로 계속', () => startDemo(email,name), 'portal-full', {id:'signup-continue'}));
        form.querySelector('button').focus();
      } else startDemo(email);
    });
    add(panel, form, node('p','또는 계정 입력 없이 화면을 둘러보세요.','portal-divider-copy'),
      button('입력 없이 체험 시작', () => startDemo(), 'secondary portal-full', {id:'start-demo'}),
      link('편집실로 돌아가기','editor','portal-auth-back'));
    add(layout,story,panel); portal.append(layout);
  }

  const realAuth = () => !!window.HWTAuth?.available;
  const localDemo = () => window.HWTAuth?.localDemo === true;
  const realProfile = () => realAuth() ? window.HWTAuth.profile : null;
  function adoptRealProfile() {
    const profile = realProfile();
    if (profile) {
      const email = profile.username || profile.email || '';
      if (state.account && state.account.real && state.account.uid !== profile.uid) resetWorkspace();
      state.account = {email, name: profile.display_name || profile.username || email.split('@')[0] || '회원',
        startedAt: state.account?.uid === profile.uid ? state.account.startedAt : Date.now(), real: true, uid: profile.uid};
    } else if (state.account?.real) {
      resetWorkspace();
    }
  }
  function busyForm(form, busy) {
    form.querySelectorAll('button, input').forEach(element => { element.disabled = busy; });
    form.setAttribute('aria-busy', String(busy));
  }
  function renderRealAuth(signup) {
    if (!window.HWTAuth.ready) { portal.append(empty('로그인 상태를 확인하고 있습니다.', '잠시만 기다려 주세요.')); return; }
    if (realProfile()) { navigate('account'); return; }
    const layout = node('div', null, 'portal-auth-layout');
    const story = add(node('aside', null, 'portal-auth-story'),
      node('p', 'YOUR WORDS, YOUR SPACE', 'eyebrow'),
      node('h2', '좋은 문장은,\n다시 쓰는 순간부터.'),
      node('p', '편집한 문서를 살펴보고,\n당신에게 맞는 작업 흐름을 찾아보세요.'),
      add(node('ol', null, 'portal-auth-points'),
        node('li', '원문을 지키는 선택형 편집'),
        node('li', '직접 저장한 문서만 이력에'),
        node('li', '사용량과 플랜을 한눈에')),
      node('small', '아이디와 비밀번호는 Firebase Authentication이 처리합니다. 동의 후 직접 보관한 문서만 계정에 저장됩니다.'));
    const panel = card();
    add(panel, node('span', signup ? '회원가입' : '로그인', 'portal-pill'),
      node('h1', signup ? '나만의 작업 공간을\n만들어 보세요.' : '다시 만나 반가워요.', 'portal-title',
        {id:'portal-heading', tabindex:'-1'}));
    const tabs = add(node('div', null, 'portal-auth-tabs'), link('로그인','login'), link('회원가입','signup'));
    tabs.children[signup ? 1 : 0].setAttribute('aria-current','page'); panel.append(tabs);
    const form = node('form', null, 'portal-form'); form.noValidate = true;
    const fields = {};
    if (signup) {
      fields.name = inputField('이름', 'auth-name', {placeholder:'화면에 표시할 이름', maxLength:40,
        attributes:{autocomplete:'name'}});
      form.append(fields.name.wrap);
    }
    fields.id = inputField('아이디', 'auth-id', {maxLength:20, placeholder: signup ? '영문 소문자로 시작, 4~20자' : '',
      help: signup ? '영문 소문자·숫자·밑줄(_)만 쓸 수 있습니다. 가입 후 바꿀 수 없습니다.' : '',
      attributes:{autocomplete:'username', autocapitalize:'none', spellcheck:'false'}});
    fields.password = inputField('비밀번호', 'auth-password', {type:'password', maxLength:128,
      placeholder: signup ? '8자 이상' : '', attributes:{autocomplete: signup ? 'new-password' : 'current-password'}});
    add(form, fields.id.wrap, fields.password.wrap);
    if (signup) {
      fields.confirm = inputField('비밀번호 확인', 'auth-confirm-password', {type:'password', maxLength:128,
        attributes:{autocomplete:'new-password'}});
      form.append(fields.confirm.wrap);
    }
    const error = node('p', window.HWTAuth.error || '', 'portal-form-error', {id:'auth-error', role:'alert'});
    const submit = node('button', signup ? '회원가입' : '로그인', 'portal-full', {type:'submit', id:'auth-submit'});
    add(form, error, submit);
    const fail = (field, message) => {
      error.textContent = message;
      if (field) { field.input.setAttribute('aria-invalid','true'); field.input.setAttribute('aria-describedby','auth-error'); field.input.focus(); }
    };
    form.addEventListener('submit', async event => {
      event.preventDefault(); error.textContent = '';
      Object.values(fields).forEach(field => field.input.removeAttribute('aria-invalid'));
      const loginId = fields.id.input.value.trim().toLowerCase();
      const password = fields.password.input.value;
      const name = signup ? fields.name.input.value.trim() : '';
      if (signup && !name) return fail(fields.name, '이름을 입력해 주세요.');
      if (!loginId) return fail(fields.id, '아이디를 입력해 주세요.');
      if (signup && !window.HWTAuth.validId(loginId)) return fail(fields.id, '아이디는 영문 소문자로 시작하는 4~20자의 영문 소문자·숫자·밑줄(_)이어야 합니다.');
      if (!password) return fail(fields.password, '비밀번호를 입력해 주세요.');
      if (signup && Array.from(password).length < 8) return fail(fields.password, '비밀번호를 8자 이상 입력해 주세요.');
      if (signup && password !== fields.confirm.input.value) return fail(fields.confirm, '입력한 두 비밀번호가 다릅니다.');
      busyForm(form, true);
      try {
        if (signup) await window.HWTAuth.signUp(name, loginId, password);
        else await window.HWTAuth.signIn(loginId, password);
        notify(signup ? '가입했습니다. 환영합니다!' : '로그인했습니다.');
      } catch (failure) {
        busyForm(form, false); fail(null, failure.message);
      } finally {
        fields.password.input.value = ''; if (fields.confirm) fields.confirm.input.value = '';
      }
    });
    add(panel, form, node('p', signup ? '' : '비밀번호를 잊었다면 관리자에게 문의해 주세요.', 'portal-muted'));
    panel.append(link('편집실로 돌아가기','editor','portal-auth-back'));
    add(layout, story, panel); portal.append(layout);
  }
  function renderRealAccount() {
    const profile = realProfile();
    if (!window.HWTAuth.ready) { portal.append(empty('로그인 상태를 확인하고 있습니다.', '잠시만 기다려 주세요.')); return; }
    if (!profile) { navigate('login'); return; }
    portal.append(heading('YOUR WORKSPACE','내 계정.', '로그인한 계정의 프로필과 이용 상태입니다.'));
    if (profile.must_change_password) {
      portal.append(add(node('div', null, 'portal-notice', {id:'must-change-notice', role:'alert'}),
        node('span', '비밀번호 변경 필요', 'portal-pill'),
        node('p', '관리자가 발급한 임시 비밀번호로 로그인했습니다. 아래에서 새 비밀번호로 바꿔 주세요.')));
    }
    const grid = node('div', null, 'portal-two-columns'), info = card('프로필'), workspace = card('작업 공간');
    const name = profile.display_name || state.account?.name || '회원';
    add(info, add(node('div', null, 'portal-profile'), node('span', Array.from(name)[0] || 'H', 'portal-avatar', {'aria-hidden':'true'}),
      add(node('div'), node('h2', name, '', {id:'account-name'}), node('p', profile.username ? '아이디 ' + profile.username : (profile.email || ''), 'portal-muted', {id:'account-email'}))),
      add(node('dl', null, 'portal-summary'),
        node('dt','로그인 방식'), node('dd', profile.username ? '아이디·비밀번호' : (profile.sign_in_provider === 'google.com' ? 'Google' : '이메일')),
        node('dt','권한'), node('dd', profile.role === 'admin' ? '관리자' : '회원')),
      actions(button('이름 변경', () => {
        openModal('표시 이름 변경', '화면에 보이는 이름을 바꿉니다.', (body, dialog) => {
          const field = inputField('이름', 'rename-account', {value:name, maxLength:40});
          const form = add(node('form', null, 'portal-form'), field.wrap);
          const error = node('p', '', 'portal-form-error', {role:'alert'});
          add(form, error, node('button', '저장', '', {type:'submit'}));
          form.addEventListener('submit', async event => {
            event.preventDefault();
            const value = field.input.value.trim();
            if (!value) { error.textContent = '이름을 입력해 주세요.'; return; }
            busyForm(form, true);
            try { await window.HWTAuth.updateName(value); dialog.close(); notify('이름을 변경했습니다.'); }
            catch (failure) { busyForm(form, false); error.textContent = failure.message; }
          });
          body.append(form);
        });
      }, 'secondary', {id:'rename-account-open'})));
    add(workspace, add(node('dl', null, 'portal-summary'),
      node('dt','현재 플랜'), node('dd', plans[profile.plan_code]?.name || profile.plan_code || '서버 응답 미제공'),
      node('dt','문서 보관'), node('dd','동의 후 직접 저장')),
      actions(link('문체 설정','settings'),link('내 문서','history'),link('사용량','usage'),link('요금제','pricing')),
      actions(link('개인정보 · 동의 및 탈퇴','privacy'),link('고객 지원','support')));
    add(grid, info, workspace); portal.append(grid);
    if (profile.username) {
      const box = card('비밀번호 변경');
      const form = node('form', null, 'portal-form', {id:'change-password-form'}); form.noValidate = true;
      const current = inputField(profile.must_change_password ? '임시 비밀번호' : '현재 비밀번호', 'current-password',
        {type:'password', maxLength:128, attributes:{autocomplete:'current-password'}});
      const next = inputField('새 비밀번호', 'new-password', {type:'password', maxLength:128, placeholder:'8자 이상',
        attributes:{autocomplete:'new-password'}});
      const again = inputField('새 비밀번호 확인', 'new-password-confirm', {type:'password', maxLength:128,
        attributes:{autocomplete:'new-password'}});
      const error = node('p', '', 'portal-form-error', {id:'change-password-error', role:'alert'});
      add(form, current.wrap, next.wrap, again.wrap, error, node('button', '비밀번호 변경', '', {type:'submit', id:'change-password-submit'}));
      form.addEventListener('submit', async event => {
        event.preventDefault(); error.textContent = '';
        const fail = (field, message) => { error.textContent = message; field?.input.focus(); };
        if (!current.input.value) return fail(current, '현재 비밀번호를 입력해 주세요.');
        if (Array.from(next.input.value).length < 8) return fail(next, '새 비밀번호를 8자 이상 입력해 주세요.');
        if (next.input.value !== again.input.value) return fail(again, '입력한 두 새 비밀번호가 다릅니다.');
        if (next.input.value === current.input.value) return fail(next, '현재와 다른 비밀번호를 입력해 주세요.');
        busyForm(form, true);
        try {
          await window.HWTAuth.changePassword(current.input.value, next.input.value);
          notify('비밀번호를 변경했습니다.');
        } catch (failure) {
          busyForm(form, false); fail(null, failure.message);
        } finally {
          current.input.value = ''; next.input.value = ''; again.input.value = '';
        }
      });
      add(box, form); portal.append(box);
    }
    add(portal, add(card('로그아웃'),
      node('p', '로그아웃하면 이 탭에 보관한 문서와 사용량, 편집기 입력이 지워집니다.', 'portal-muted'),
      actions(
        button('로그아웃', () => confirmAction('로그아웃할까요?', '이 탭의 문서·사용량·편집기 입력을 지웁니다. 필요한 문서는 먼저 TXT로 내려받으세요.',
          '로그아웃', 'confirm-real-logout', async () => {
            try { await window.HWTAuth.signOut(false); navigate('editor'); notify('로그아웃했습니다.'); }
            catch (failure) { notify(failure.message, true); }
          }, true), 'portal-danger-quiet', {id:'logout-session'}),
        button('모든 기기에서 로그아웃', () => confirmAction('모든 기기에서 로그아웃할까요?', '다른 기기의 로그인도 1시간 안에 만료됩니다.',
          '모두 로그아웃', 'confirm-real-logout-all', async () => {
            try { await window.HWTAuth.signOut(true); navigate('editor'); notify('모든 기기에서 로그아웃했습니다.'); }
            catch (failure) { notify(failure.message, true); }
          }, true), 'portal-danger-quiet', {id:'logout-everywhere'}))));
  }

  function renderPricing() {
    if(!localDemo()){renderUnavailable('요금제');return;}
    portal.append(heading('A PLAN FOR YOUR WORDS','쓰는 만큼, 알맞은 여유.',
      '플랜 선택부터 변경까지, 서비스의 다음 모습을 살펴보세요.',link('현재 플랜 관리','billing','portal-button-link secondary')));
    portal.append(banner('아래 가격과 한도는 확정되지 않은 설계 예시입니다. 체험 선택은 이 탭의 표시만 바꾸며 실제 결제·청구·사용 제한은 발생하지 않습니다.','warm'));
    const switcher = node('div', null, 'portal-billing-switch', {role:'group','aria-label':'요금 표시 주기'});
    for (const [value,title] of Object.entries({monthly:'월간',yearly:'연간'})) {
      switcher.append(button(title, () => { state.pricingCycle = value; renderPricingView(); },
        state.pricingCycle === value ? 'is-selected' : '', {'data-cycle':value,'aria-pressed':String(state.pricingCycle === value)}));
    }
    add(portal, switcher);
    const grid = node('div',null,'portal-plan-grid');
    Object.entries(plans).forEach(([key,plan]) => {
      const price = state.pricingCycle === 'yearly' ? plan.yearly : plan.monthly;
      const current = state.plan === key && (key === 'free' || state.cycle === state.pricingCycle);
      const box = node('article',null,'portal-plan-card' + (key === 'plus' ? ' is-featured' : ''));
      add(box, node('div',key === 'plus' ? '개인 작업자를 위한 예시' : '플랜 설계 예시','portal-plan-overline'),
        node('h2',plan.name), node('p',plan.tagline,'portal-muted'),
        add(node('div',null,'portal-plan-price'), node('strong',money(price)), node('span',key === 'free' ? '/ 무료 예시' : state.pricingCycle === 'yearly' ? '/ 연 예시' : '/ 월 예시')),
        node('p',state.pricingCycle === 'yearly' && key !== 'free' ? '월 환산 ' + money(plan.yearly / 12) + ' · 연간 합계 표시' : '실제 청구 금액이 아닙니다.','portal-plan-caption'));
      const list = node('ul',null,'portal-feature-list');
      plan.features.forEach(text => list.append(node('li',text)));
      add(box,list,button(current ? '현재 체험 플랜' : plan.name + ' 체험 선택', () => checkout(key,state.pricingCycle),
        key === 'plus' ? 'portal-full' : 'secondary portal-full', {'data-plan':key}),
        node('small','카드 정보 없이 화면 흐름만 확인합니다.','portal-plan-foot'));
      grid.append(box);
    });
    portal.append(grid);
    portal.append(add(card('플랜을 바꾸면 무엇이 달라지나요?'),
      node('p','현재 연결된 편집 엔진은 모든 체험 플랜에서 동일합니다. 표시되는 한도와 혜택은 기획 예시이며 실제 회원 권한·월별 쿼터·팀 공유 기능과 연결되어 있지 않습니다.','portal-muted'),
      actions(link('사용량 화면 보기','usage'),link('결제 흐름 안내','billing'))));
  }
  function renderPricingView() {
    portal.replaceChildren(); renderPricing();
    portal.querySelector('[data-cycle="' + state.pricingCycle + '"]')?.focus();
  }
  function checkout(planId, cycle) {
    if(!localDemo()){notify('이 환경에서는 체험 플랜을 변경할 수 없습니다.',true);return;}
    const plan = plans[planId]; const amount = cycle === 'yearly' ? plan.yearly : plan.monthly;
    openModal('플랜 선택을 확인하세요','실제 결제 없이 이 탭의 체험 플랜만 변경합니다.',(content,dialog) => {
      const summary = node('dl',null,'portal-summary');
      for (const [key,value] of [['현재 체험 플랜',plans[state.plan].name],['선택 플랜',plan.name],['표시 주기',planId === 'free' ? '무료 예시' : cycle === 'yearly' ? '연간' : '월간'],
        ['설계 예시 금액',money(amount)],['실제 청구','0원 · 결제되지 않음']]) add(summary,node('dt',key),node('dd',value));
      add(content, summary, banner('카드·계좌 정보를 입력하거나 결제 승인 요청을 보내지 않습니다.','warm'),
        actions(button('취소',()=>dialog.close()),button('체험 플랜으로 변경',()=>{
          state.plan=planId; state.cycle=planId === 'free' ? 'monthly' : cycle; state.cancelled=false;
          dialog.close(); navigate('billing'); notify(plan.name + ' 체험 플랜을 선택했습니다. 실제 청구는 없습니다.');
        },'',{id:'confirm-plan'})));
    });
  }
  function renderBilling() {
    if(!localDemo()){renderUnavailable('플랜');return;}
    const plan = plans[state.plan]; const amount = state.cycle === 'yearly' ? plan.yearly : plan.monthly;
    portal.append(heading('YOUR PLAN','내 작업에 맞춘 플랜.',
      '선택한 체험 플랜과 변경 흐름을 한곳에서 확인하세요.',link('플랜 비교','pricing','portal-button-link secondary')));
    portal.append(banner('현재 탭에서만 유지되는 구독 화면 체험입니다. 실제 결제 수단, 청구서, 유료 이용 권한은 연결되어 있지 않습니다.','warm'));
    const grid=node('div',null,'portal-two-columns');
    const current=card('현재 체험 플랜');
    add(current, add(node('div',null,'portal-current-plan'),node('h3',plan.name,'',{id:'current-plan-name'}),
      node('span',state.cancelled ? '해지 예약 체험' : state.plan === 'free' ? '무료 예시' : '체험 이용 중','portal-pill',{id:'billing-status'})),
      node('p',state.plan === 'free' ? '월간·연간 구분 없이 무료 플랜을 살펴보고 있습니다.' :
        '실제 결제 없이 ' + (state.cycle === 'yearly' ? '연간' : '월간') + ' 플랜 화면을 체험하고 있습니다.','portal-muted'));
    const summary=node('dl',null,'portal-summary');
    add(summary,node('dt','표시 주기'),node('dd',state.cycle === 'yearly' ? '연간' : '월간','',{id:'billing-cycle'}),
      node('dt','설계 예시 금액'),node('dd',money(amount)),node('dt','청구 예정'),node('dd','없음 · 실제 결제 미연결'));
    current.append(summary);
    if (state.cancelled) add(current,banner('해지 예약 상태를 체험 중입니다. 실제 종료일은 없으며 플랜 기능도 차단되지 않습니다.'),
      actions(button('해지 예약 체험 취소',()=>confirmAction('체험 플랜을 유지할까요?','이 탭의 해지 예약 표시만 취소합니다.','체험 유지','confirm-resume',()=>{
        state.cancelled=false; renderRoute(false); notify('해지 예약 체험을 취소했습니다.');
      }))));
    else if (state.plan !== 'free') current.append(actions(link('다른 플랜 보기','pricing'),
      button('해지 흐름 체험',()=>confirmAction('플랜 해지 흐름을 확인할까요?',
        '이 탭의 플랜을 해지 예약 상태로 표시합니다. 실제 구독이나 결제는 변경되지 않습니다.',
        '해지 예약 체험','confirm-cancel',()=>{state.cancelled=true;renderRoute(false);notify('해지 예약 상태로 변경했습니다. 실제 구독은 없습니다.');}),
        'text-button',{id:'cancel-plan'})));
    else current.append(link('유료 플랜 화면 살펴보기','pricing'));
    const payment=card('결제 수단과 청구 내역');
    add(payment,node('div','연결된 결제 수단이 없습니다.','portal-neutral-block'),
      node('p','현재 체험에서는 카드 번호를 요청하지 않습니다. 결제 서비스가 연결되기 전까지 청구서도 생성되지 않습니다.','portal-muted'),
      node('h3','플랜 변경 안내'),node('p','플랜 변경과 해지 예약은 화면 동작을 살펴보기 위한 체험입니다. 모든 플랜에서 실제 편집 기능은 같습니다.','portal-muted'));
    add(grid,current,payment); portal.append(grid);
  }

  function renderUsage() {
    const plan = plans[state.plan], count=state.reviewCount, total=plan.quota;
    portal.append(heading('A CLEAR VIEW OF YOUR WORK','오늘의 문장 작업.',
      '이 탭에서 완료한 분석을 집계합니다. 원문은 사용량 목록에 남기지 않습니다.',link('편집실로 이동','editor','portal-button-link secondary')));
    portal.append(banner('서버에서 성공한 review 요청만 집계한 현재 탭의 참고 기록입니다. 월별 사용량 원장이나 실제 과금·한도 판정에 사용되지 않습니다.'));
    const stats=node('div',null,'portal-stats');
    add(stats,stat('성공한 문서 분석',number(count)+'회','선택 적용 요청은 중복 집계하지 않음','usage-count'),
      stat('분석한 글자 수',number(state.characters)+'자','Unicode code point 기준','usage-characters'),
      stat('받아본 편집 제안',number(state.suggestions)+'개','수락률이나 품질 점수가 아님','usage-suggestions'));
    portal.append(stats);
    const quota=card('플랜 한도 표시 미리보기');
    add(quota,add(node('div',null,'portal-row-between'),node('strong',plan.name,'',{id:'current-plan-name'}),
      node('span',number(count)+' / '+number(total)+'회 · 설계 예시','portal-muted')));
    const progress=node('progress',null,'portal-progress',{max:String(total),value:String(Math.min(count,total)),'aria-label':'설계 예시 한도 대비 현재 탭 분석 횟수'});
    add(quota,progress,node('p','이 탭의 누적 횟수를 예시 한도에 대입한 표시입니다. 새로고침하면 초기화되고 실제 편집은 이 표시로 제한되지 않습니다.','portal-muted'),link('플랜 비교하기','pricing'));
    if (localDemo()) portal.append(quota);
    const recent=card('최근 분석 요청','최근 12건을 표시합니다. 날짜는 한국 시간 기준입니다.');
    if (!state.requests.length) recent.append(empty('아직 분석한 문서가 없어요.','편집실에서 문서를 분석하면 여기에 활동이 나타납니다.',link('첫 문서 분석하기','editor','portal-button-link')));
    else {
      const tableWrap=node('div',null,'portal-table-wrap');
      const table=node('table',null,'portal-table',{id:'usage-table'});
      const head=node('tr'); ['분석 시각','문서 유형','글자 수','제안','상태'].forEach(title=>head.append(node('th',title,'',{scope:'col'})));
      table.append(add(node('thead'),head)); const body=node('tbody');
      state.requests.slice(-12).reverse().forEach(request => add(body,add(node('tr'),
        node('td',date(request.at)),node('td',genres[request.genre]),node('td',number(request.characters)+'자'),
        node('td',number(request.suggestions)+'개'),add(node('td'),node('span','분석 완료','portal-pill')))));
      add(table,body); add(tableWrap,table); recent.append(tableWrap);
    }
    portal.append(recent);
  }

  function saveDocument(doc) {
    if(!auth.ready || (auth.user && !realProfile())) {
      notify('계정 상태를 확인한 뒤 다시 저장해 주세요.',true); return;
    }
    if(realProfile()) return cloudSave(doc);
    if (!doc || typeof doc.original !== 'string' || typeof doc.output !== 'string' || !doc.original.trim()) {
      notify('확정된 편집 결과가 있는 문서를 먼저 준비해 주세요.',true); return Promise.resolve(false);
    }
    if (state.documents.length >= 20) {
      notify('이 탭에는 문서를 최대 20개까지 저장할 수 있습니다. 이력에서 필요 없는 문서를 지워 주세요.',true); return Promise.resolve(false);
    }
    const snapshot={original:doc.original,output:doc.output,genre:genres[doc.genre]?doc.genre:'general',
      allow_structure:doc.allow_structure === true,generation_mode:doc.generation_mode === 'suggest'?'suggest':'off',
      required:Array.isArray(doc.required)?doc.required.filter(term=>typeof term === 'string').slice():[]};
    return new Promise(resolve => {
      openModal('문서를 이 탭에 저장','원문과 확정 결과를 현재 탭의 메모리에만 보관합니다. 새로고침하거나 체험을 종료하면 사라집니다.',(content,dialog)=>{
        const field=inputField('문서 제목','document-title-input',{value:genres[snapshot.genre]+' · '+date(Date.now()),maxLength:80,attributes:{autofocus:''}});
        const form=node('form',null,'portal-form'); form.noValidate=true;
        const error=node('p','','portal-form-error',{role:'alert'});
        add(form,field.wrap,node('p','저장 공간 '+state.documents.length+' / 20개 · 서버 저장 안 함','portal-muted'),error,
          actions(button('취소',()=>dialog.close()),node('button','이 탭에 저장','',{type:'submit',id:'confirm-save'})));
        form.addEventListener('submit',event=>{
          event.preventDefault(); const title=field.input.value.trim();
          if (!title) {error.textContent='문서 제목을 입력해 주세요.';field.input.setAttribute('aria-invalid','true');field.input.focus();return;}
          if (state.documents.length>=20) {error.textContent='저장 가능한 문서 수를 초과했습니다.';return;}
          const now=Date.now(); state.documents.push({...snapshot,id:id('doc'),title,createdAt:now,updatedAt:now});
          resolve(true); dialog.close(); if(routeName==='history')renderRoute(false);
          notify('문서를 이 탭에 저장했습니다. 문서 이력에서 다시 열 수 있습니다.');
        }); content.append(form);
      },{onClose:()=>resolve(false)});
    });
  }
  function renderHistory() {
    portal.append(heading('YOUR DOCUMENT SHELF','다시 꺼내 읽을 문장들.',
      '직접 저장한 문서만 모았습니다. 이 탭을 닫기 전 필요한 결과를 내려받으세요.',link('새 문서 편집','editor','portal-button-link secondary')));
    portal.append(banner('저장은 사용자가 직접 누를 때만 실행됩니다. 현재 탭 메모리에 최대 20개를 보관하며 새로고침·체험 종료 시 모두 지워집니다.'));
    const toolbar=node('div',null,'portal-filterbar');
    const search=inputField('문서 검색','history-search',{type:'search',value:state.query,placeholder:'제목이나 문서 내용 검색'});
    const genre=selectField('문서 유형','history-genre',{all:'모든 유형',...genres},state.genre);
    const sort=selectField('정렬','history-sort',{recent:'최근 저장순',oldest:'오래된 순',title:'제목순'},state.sort);
    add(toolbar,search.wrap,genre.wrap,sort.wrap); portal.append(toolbar);
    const results=node('div',null,'portal-history-results',{id:'history-results'});
    portal.append(results);
    function update() {
      results.replaceChildren();
      const query=state.query.trim().toLocaleLowerCase('ko-KR');
      const filtered=state.documents.filter(doc=>(state.genre==='all'||doc.genre===state.genre)&&
        (!query||(doc.title+'\n'+doc.original+'\n'+doc.output).toLocaleLowerCase('ko-KR').includes(query)));
      filtered.sort((a,b)=>state.sort==='oldest'?a.createdAt-b.createdAt:state.sort==='title'?a.title.localeCompare(b.title,'ko'):b.createdAt-a.createdAt);
      results.append(node('p',filtered.length+'개 표시 · 이 탭에 '+state.documents.length+' / 20개 저장','portal-results-count',{role:'status','aria-live':'polite'}));
      if (!filtered.length) {
        results.append(empty(state.documents.length?'찾는 문서가 없어요.':'아직 저장한 문서가 없어요.',
          state.documents.length?'검색어나 문서 유형을 바꿔 보세요.':'편집 결과를 확정한 뒤 “문서 이력에 보관”을 누르면 여기서 볼 수 있습니다.',
          state.documents.length?button('검색 조건 초기화',()=>{state.query='';state.genre='all';search.input.value='';genre.input.value='all';update();}):link('문서 편집 시작','editor','portal-button-link')));
        return;
      }
      const list=node('div',null,'portal-document-grid');
      filtered.forEach(doc=>{
        const item=node('article',null,'portal-document-card',{'data-document-id':doc.id});
        const open=button(doc.title,()=>documentDetail(doc.id),'portal-document-title',{'data-action':'open-document'});
        add(item,add(node('div',null,'portal-row-between'),node('span',genres[doc.genre],'portal-pill'),node('time',date(doc.createdAt),'portal-muted',{datetime:new Date(doc.createdAt).toISOString()})),
          open,node('p',doc.output,'portal-document-excerpt'),
          add(node('div',null,'portal-document-footer'),node('span',number(Array.from(doc.original).length)+'자 · 명시적 저장'),button('상세 보기 ↗',()=>documentDetail(doc.id),'text-button',{'data-action':'open-document'})));
        list.append(item);
      }); results.append(list);
    }
    search.input.addEventListener('input',()=>{state.query=search.input.value;update();});
    genre.input.addEventListener('change',()=>{state.genre=genre.input.value;update();});
    sort.input.addEventListener('change',()=>{state.sort=sort.input.value;update();});
    update();
  }
  function documentDetail(docId) {
    const doc=state.documents.find(item=>item.id===docId); if(!doc)return;
    openModal(doc.title,genres[doc.genre]+' · '+date(doc.createdAt)+' 저장 · 현재 탭에서만 보관',(content,dialog)=>{
      const comparison=node('div',null,'portal-document-comparison');
      for(const [label,text] of [['원본 문서',doc.original],['저장한 확정 결과',doc.output]]) {
        add(comparison,add(node('section'),node('h3',label),node('pre',text,'portal-document-text',{tabindex:'0'})));
      }
      add(content,comparison,actions(button('제목 수정',()=>renameDocument(docId),'secondary',{id:'rename-document'}),
        button('편집기에서 다시 열기',()=>reopenDocument(docId),'',{id:'reopen-document'}),
        button('편집문 TXT 다운로드',()=>downloadDocument(doc),'secondary',{id:'download-document'}),
        button('삭제',()=>confirmAction('저장한 문서를 삭제할까요?','“'+doc.title+'”의 원문과 저장한 결과를 이 탭의 이력에서 지웁니다. 현재 편집기 입력은 바뀌지 않습니다.',
          '문서 삭제','confirm-delete',()=>{state.documents=state.documents.filter(item=>item.id!==docId);renderRoute(false);notify('저장한 문서를 삭제했습니다.');},true),'portal-danger-quiet',{id:'delete-document'})));
    },{wide:true});
  }
  function renameDocument(docId) {
    const doc=state.documents.find(item=>item.id===docId); if(!doc)return;
    openModal('문서 제목 수정','문서 내용과 확정 결과는 그대로 유지합니다.',(content,dialog)=>{
      const field=inputField('문서 제목','document-title-input',{value:doc.title,maxLength:80,attributes:{autofocus:''}});
      const form=node('form',null,'portal-form'); form.noValidate=true;
      const error=node('p','','portal-form-error',{role:'alert'});
      add(form,field.wrap,error,actions(button('취소',()=>dialog.close()),
        node('button','제목 저장','',{type:'submit',id:'confirm-rename'})));
      form.addEventListener('submit',event=>{
        event.preventDefault();const title=field.input.value.trim();
        if(!title){error.textContent='문서 제목을 입력해 주세요.';field.input.focus();return;}
        doc.title=title;doc.updatedAt=Date.now();dialog.close();renderRoute(false);documentDetail(docId);
        notify('문서 제목을 바꿨습니다.');
      });content.append(form);
    });
  }
  function reopenDocument(docId) {
    const doc=state.documents.find(item=>item.id===docId); if(!doc)return;
    const open=()=>{
      if(typeof window.HWTEditor?.load!=='function'){notify('편집기를 아직 연결하지 못했습니다.',true);return;}
      if(activeDialog)activeDialog.close();
      window.HWTEditor.load({...doc,required:doc.required.slice()});navigate('editor');
      requestAnimationFrame(()=>document.getElementById('source')?.focus());
      notify('저장한 원문과 설정을 불러왔습니다. 다시 분석해 새 제안을 확인하세요.');
    };
    const current=document.getElementById('source')?.value || '';
    if(current.trim()&&current!==doc.original)
      confirmAction('저장한 원문으로 다시 열까요?','현재 편집기의 입력과 선택을 저장한 원문·설정으로 바꿉니다. 문서 이력의 기록은 유지됩니다.',
        '원문 불러오기','confirm-reopen',open);
    else open();
  }
  function downloadDocument(doc) {
    const url=URL.createObjectURL(new Blob([doc.output],{type:'text/plain;charset=utf-8'}));
    const anchor=node('a',null,'',{href:url,download:(doc.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').slice(0,80)||'FactAIwrite-문서')+'.txt'});
    document.body.append(anchor);anchor.click();anchor.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
    notify('저장한 편집문의 TXT 다운로드를 요청했습니다.');
  }

  function renderAccount() {
    if(!localDemo()){renderUnavailable('계정');return;}
    portal.append(heading('YOUR WORKSPACE','내 체험 계정.',
      '현재 탭에서 사용 중인 프로필과 문서 보관 상태입니다.'));
    if(!state.account) {
      portal.append(empty('아직 체험 계정을 시작하지 않았어요.','로그인 서버 연결 없이 계정 화면을 둘러볼 수 있습니다. 현재 편집 중인 문서는 그대로 유지됩니다.',
        actions(link('로그인 화면 체험','login','portal-button-link'),button('입력 없이 체험 시작',()=>startDemo(),'secondary',{id:'start-demo'}))));
      return;
    }
    portal.append(banner('표시된 프로필은 실제 인증된 회원 정보가 아닙니다. 비밀번호는 보관하지 않으며 체험 종료 시 이 탭의 모든 상태를 초기화합니다.'));
    const grid=node('div',null,'portal-two-columns'),profile=card('체험 프로필'),workspace=card('작업 공간');
    add(profile,add(node('div',null,'portal-profile'),node('span',Array.from(state.account.name)[0]||'H','portal-avatar',{'aria-hidden':'true'}),
      add(node('div'),node('h2',state.account.name,'',{id:'account-name'}),node('p',state.account.email,'portal-muted',{id:'account-email'}))),
      node('p','프로필 시작 '+date(state.account.startedAt),'portal-muted'),
      node('p','실제 인증 · 계정 생성 · 이메일 발송 없음','portal-account-caption'));
    add(workspace,add(node('dl',null,'portal-summary'),node('dt','체험 플랜'),node('dd',plans[state.plan].name),
      node('dt','이 탭에 저장한 문서'),node('dd',state.documents.length+' / 20개'),node('dt','성공한 분석'),node('dd',state.reviewCount+'회')),
      actions(link('플랜 관리','billing'),link('문서 이력','history'),link('사용량 보기','usage')));
    add(grid,profile,workspace);portal.append(grid);
    add(portal,add(card('체험을 종료할 때'),node('p','필요한 문서는 문서 이력에서 TXT로 내려받으세요. 체험 종료는 프로필·문서·사용량과 현재 편집 입력을 모두 초기화합니다.','portal-muted'),
      button('체험 종료·초기화',logout,'portal-danger-quiet',{id:'logout-session'})));
  }

  // Same-origin Firebase member actions. A response must belong to the active account.
  const auth = window.HWTAuth;
  async function memberApi(path, body, method = body ? 'POST' : 'GET') {
    const uid = realProfile()?.uid;
    if (!uid || uid !== auth.user?.uid) throw new Error('다시 로그인해 주세요.');
    let result;
    try { result = await auth.api(path, body, method); }
    catch (err) {
      throw new Error(typeof err.detail === 'string' ? err.detail : '요청에 실패했습니다. 연결 상태를 확인해 주세요.');
    }
    if (uid !== realProfile()?.uid || uid !== auth.user?.uid) throw new Error('계정이 변경되었습니다.');
    return result;
  }
  function runButton(label, fn, style='secondary') {
    const uid = realProfile()?.uid;
    const b = button(label, async () => {
      if (b.disabled || uid !== realProfile()?.uid) return;
      b.disabled = true;
      const dialog = b.closest('dialog');
      const error = dialog?.querySelector('.action-error');
      error?.remove();
      try { await fn(b); }
      catch (e) {
        if (dialog?.open) dialog.append(node('p',e.message,'action-error',{role:'alert'}));
        else notify(e.message,true);
      } finally { b.disabled = false; }
    },style);
    return b;
  }
  function showPage(render, requireMember=true) {
    const root = node('div',null,'member-page');
    portal.append(root);
    if (requireMember && !realProfile()) {
      root.append(empty('로그인 후 이용할 수 있어요.', '편집실은 비회원도 사용할 수 있습니다.',link('로그인','login')));
      return;
    }
    const busy = node('p','불러오는 중…','portal-muted',{role:'status'});
    root.append(busy);
    Promise.resolve().then(()=>render(root)).catch(e=>{
      if (!root.isConnected) return;
      root.append(empty('불러오지 못했습니다.',e.message,button('다시 시도',()=>renderRoute(false))));
    }).finally(()=>busy.remove());
  }

  function renderUnavailable(feature) {
    const status=node('p','','portal-muted',{role:'status','aria-live':'polite'});
    const retry=button('연결 다시 확인',async()=>{
      if(retry.disabled)return;
      retry.disabled=true;status.textContent='서비스 연결을 다시 확인하고 있습니다.';
      try {
        if(typeof auth.retryInit!=='function')throw new Error('재연결 기능을 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.');
        await auth.retryInit();
        if(!retry.isConnected)return;
        if(realAuth()||localDemo())renderRoute(false);
        else status.textContent='연결을 확인하지 못했습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.';
      } catch (_) {
        if(status.isConnected)status.textContent='연결을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.';
      } finally {retry.disabled=false;}
    });
    add(portal,heading('CONNECTION REQUIRED',feature+' 연결을 확인하지 못했어요.',
      '현재 서비스 연결을 확인할 수 없어 이 기능을 표시하지 않습니다. 작성 중인 문서는 그대로 두고 편집실을 이용할 수 있습니다.'),
      add(card('다시 연결하려면','네트워크 상태를 확인한 뒤 연결을 다시 확인하세요. 현재 입력과 이 탭의 문서 이력을 유지한 채 재시도합니다.'),
        status,actions(retry,link('편집실로 돌아가기','editor','portal-button-link'),link('도움말','help'))));
  }

  function billingPage(root) {
    const profile=realProfile();
    add(root,heading('YOUR PLAN','플랜과 결제 안내',
      '서버에서 확인한 계정 플랜과 현재 이용할 수 있는 기능을 안내합니다.',link('등록된 요금제 보기','pricing')),
      add(card('현재 계정 플랜'),profile
        ? add(node('dl',null,'portal-summary'),node('dt','플랜 코드'),node('dd',profile.plan_code || '서버 응답 미제공','',{id:'current-plan-name'}))
        : node('p','로그인하면 계정의 현재 플랜과 사용량을 확인할 수 있습니다.','portal-muted'),
        actions(link(profile?'내 사용량 확인':'로그인',profile?'usage':'login'))),
      card('결제 기능 안내','현재는 등록된 요금제와 계정 사용량을 확인할 수 있습니다. 결제 수단 등록, 청구 내역 조회, 구독 변경은 제공하지 않습니다. 플랜 이용 관련 문의는 고객 지원에서 접수해 주세요.'),
      actions(link('고객 지원','support'),link('편집실','editor')));
  }

  function homePage(root) {
    root.classList.add('public-page','home-page');
    const hero=node('section',null,'home-hero');
    const copy=heading('FACTAIWRITE  /  YOUR WORDS, A LITTLE CLEARER','하고 싶은 말은 그대로.\n표현은 조금 더 명확하게.',
      '내 문장을 읽고, 제안을 비교하고, 필요한 수정만 골라 보세요. 마지막 결정은 언제나 작성자의 몫입니다.');
    add(copy,actions(link('문서 편집 시작 →','editor','portal-button-link'),link('사용 방법 살펴보기','help','portal-button-link secondary')),
      node('p','회원가입 없이 시작 · 원문과 제안을 나란히 비교','home-caption'));
    const sample=node('aside',null,'home-sample',{'aria-label':'편집 흐름을 설명하기 위한 예시'});
    add(sample,add(node('div',null,'home-sample-head'),node('span','A SMALL EDIT, YOUR CHOICE','eyebrow'),node('span','설명용 예시','portal-pill')),
      node('p','문장은 이렇게 살펴봅니다.','home-sample-title'),
      add(node('div',null,'home-sample-source'),node('span','원문','home-sample-label'),node('p','자료 검토를 진행했습니다.')),
      add(node('div',null,'home-sample-change'),node('span','표현을 간결하게','home-sample-label'),node('p','자료를 검토했습니다.')),
      add(node('div',null,'home-sample-reason'),node('span','01','home-small-number'),node('p','수정 이유를 읽고, 내 문맥에 맞는지 확인한 뒤 선택합니다.')),
      node('p','이 카드는 편집 과정을 설명하는 고정 예시입니다. 현재 문서를 분석한 결과가 아닙니다.','home-sample-note'));
    add(hero,copy,sample);root.append(hero);
    const steps=node('section',null,'home-process',{'aria-labelledby':'home-process-title'});
    add(steps,add(node('div',null,'public-section-head'),node('p','WRITE. REVIEW. DECIDE.','eyebrow'),node('h2','세 단계로, 내 문장에 맞게.', '',{id:'home-process-title'})),
      add(node('ol',null,'home-step-grid'),...[
        ['01','원문을 준비해요','직접 쓰거나 TXT·DOCX·PDF에서 글자를 가져오세요. 그대로 둘 표현도 지정할 수 있어요.'],
        ['02','제안을 비교해요','원문과 수정안, 변경 이유를 함께 읽으세요. 신경망 제안은 별도로 골라 선택합니다.'],
        ['03','확인하고 사용해요','선택한 수정만 서버에서 다시 검증합니다. 확정된 결과를 복사하거나 직접 보관하세요.']
      ].map(([step,title,description])=>add(node('li'),node('span',step,'home-step-number'),node('h3',title),node('p',description)))));
    root.append(steps);
    const features=node('section',null,'home-features',{'aria-labelledby':'home-features-title'});
    add(features,add(node('div',null,'public-section-head'),node('p','A WORKSPACE FOR YOUR WORDS','eyebrow'),node('h2','문서 작업에 필요한 흐름을 한곳에.', '',{id:'home-features-title'})),
      add(node('div',null,'public-feature-grid'),
        add(card('문서에 맞춰 검토','일반 문서, 자기소개서, 업무 문서, 학술 문서를 선택하고 표현과 문서 진단을 살펴보세요.'),link('편집실 열기','editor')),
        add(card('직접 고르는 보관','비회원은 이 탭에서, 회원은 보관 동의 후 계정에서 직접 저장한 문서를 다시 열 수 있어요.'),link('문서 이력 보기','history')),
        add(card('사용한 정보 확인','이번 분석의 생성 요약과 검증 상태를 확인하세요. 서비스가 제공하지 않는 정보도 구분해 표시합니다.'),link('신경망 정보 보기','models'))));
    root.append(features);
    add(root,add(node('section',null,'home-trust'),
      add(node('div'),node('p','YOUR DOCUMENT, YOUR DECISION','eyebrow'),node('h2','저장은 선택하고,\n결과는 직접 확인하세요.'),node('p','분석을 위해 원문과 설정을 서버로 전송합니다. 분석만으로 문서를 계정에 보관하지 않으며, 의미와 사실의 최종 확인은 작성자에게 필요합니다.','portal-muted')),
      actions(link('개인정보와 동의','privacy','portal-button-link secondary'),link('서비스 소개','about'))));
  }

  function aboutPage(root) {
    root.classList.add('public-page');
    add(root,heading('ABOUT FACTAIWRITE','다시 쓰기 전에,\n함께 읽는 편집실.',
      'FactAIwrite는 한국어 문서의 표현을 검토하고, 작성자가 필요한 변경을 선택하도록 돕습니다.',link('내 문장 편집하기','editor','portal-button-link')),
      add(node('section',null,'public-statement'),node('p','제안은 도구가, 선택은 작성자가.'),node('span','원문을 기준으로 읽고 판단할 수 있는 편집 흐름을 지향합니다.')));
    const grid=node('div',null,'public-feature-grid');
    add(grid,card('표현과 문서의 흐름','기본 편집 제안과 규칙 기반 문서 진단을 함께 살펴봅니다. 반복 표현과 문장 패턴 같은 진단은 자동으로 원문을 고치지 않습니다.'),
      card('새 표현은 신중하게','신경망 문장 제안은 실험 기능입니다. 길이·보호 표현·검증 조건에 따라 제안이 생략될 수 있으며, 생성 제안은 직접 선택해야 합니다.'),
      card('내가 확정하는 결과','제안을 선택하고 적용하면 서버가 다시 검사합니다. 검증 실패 시 원문을 유지할 수 있으며, 성공한 결과도 의미와 사실을 직접 확인해야 합니다.'));
    add(root,grid,add(node('div',null,'portal-two-columns'),
      add(card('문서와 계정','비회원은 편집기와 현재 탭의 문서 이력을 사용할 수 있습니다. 회원은 계정 문서 보관, 사용량, 문체 설정, 동의 관리와 문의 기능을 이용할 수 있습니다.'),actions(link('내 계정','account'),link('개인정보 관리','privacy'))),
      add(card('할 수 있는 일과 한계','맞춤법·문법·의미의 완전한 교정이나 사실 확인을 보증하지 않습니다. 제안이 없다고 문서가 완벽하다는 뜻은 아닙니다. 제출할 문서는 맥락과 수치, 이름을 다시 읽어 주세요.'),actions(link('이용 안내','help'),link('실행 정보 확인','models')))));
  }

  function helpPage(root) {
    root.classList.add('public-page');
    root.append(heading('WRITING GUIDE','처음부터, 차근차근.',
      '원문을 준비하는 순간부터 결과를 보관하기까지. 처음이라면 편집실의 예문으로 시작해 보세요.',link('편집실 열기','editor','portal-button-link')));
    const flow=node('div',null,'public-feature-grid');
    add(flow,card('01　원문 준비','직접 입력하거나 TXT, DOCX, PDF에서 글자를 가져오세요. 이미지로만 구성된 PDF는 지원하지 않습니다.'),
      card('02　제안 검토','문서 유형과 옵션을 고르고, 바꾸지 않을 표현을 한 줄씩 입력하세요. 분석 후 원문·수정안·변경 이유를 비교하세요.'),
      card('03　결과 확정','신경망 제안은 직접 선택하세요. 적용 후 서버 검증을 통과한 결과를 복사하거나 문서 이력에 보관할 수 있어요.'));
    const faq=card('자주 묻는 질문');
    const questions=node('div',null,'public-faq');
    const entries=[
      ['파일을 열면 바로 서버로 보내나요?','파일의 글자는 브라우저에서 읽습니다. 분석 버튼을 누르면 원문과 설정을 서버로 전송합니다. PDF와 DOCX는 본문 추출 과정에서 줄바꿈이나 표의 순서가 달라질 수 있으니 먼저 확인하세요.'],
      ['원문을 바꾸면 이전 결과를 사용할 수 있나요?','원문이나 문서 유형, 보호 표현 등 설정이 달라지면 다시 분석해야 합니다. 이전 선택과 확정 결과는 초기화됩니다. 화면 메뉴를 이동하는 것만으로 현재 편집 입력이 지워지지는 않습니다.'],
      ['신경망 제안은 왜 자동으로 선택되지 않나요?','새 표현이 문맥과 의도를 바꿀 수 있기 때문입니다. 생성 제안은 의미와 사실을 읽고 직접 선택하세요. 같은 구간에 겹치는 제안은 함께 적용할 수 없습니다.'],
      ['제안이 없거나 일부 문장이 생략됐어요.','원문 유지, 기존 제안과 중복, 보호 표현, 문장 길이와 처리 한도에 따라 제안이 없을 수 있습니다. 신경망 정보 화면에서 현재 분석의 생성 요약을 확인할 수 있습니다.'],
      ['문서는 어디에 저장되나요?','비회원 문서 이력은 이 탭의 메모리에만 있으며 새로고침하면 사라집니다. 회원은 문서 보관에 동의하고 직접 저장한 원문과 결과만 계정에 보관합니다. 분석만으로 문서를 저장하지 않습니다.'],
      ['연결 오류나 검증 실패가 나오면 어떻게 하나요?','원문이 그대로 있는지 확인하고 연결 상태를 점검한 뒤 다시 시도하세요. 결과가 확정되지 않았다면 복사를 사용할 수 없습니다. 문제가 반복되면 고객 지원에 오류 상황을 알려 주세요.']
    ];
    for(const [question,answer] of entries)questions.append(add(node('details'),node('summary',question),node('p',answer)));
    add(faq,questions);add(root,flow,faq,add(card('다음으로 살펴볼 곳'),
      actions(link('문체 설정','settings'),link('신경망 정보','models'),link('개인정보 안내','privacy'),link('문의하기','support'))));
  }

  function readInsights() {
    try { return window.HWTInsights?.read() || null; } catch (_) { return null; }
  }
  function modelsPage(root) {
    root.classList.add('public-page');
    add(root,heading('MODEL & EXECUTION','어떤 정보로\n문장을 살펴봤을까요?',
      '현재 편집기의 실행 요약을 확인합니다. 문서 본문과 개별 제안은 이 화면에 표시하지 않습니다.',link('편집실 돌아가기','editor','portal-button-link secondary')),
      add(node('div',null,'model-overview'),node('span','현재 편집 상태','portal-pill'),node('p','아래 값은 이번 편집 상태에서 확인한 응답 요약입니다. 서비스 전체 사용량이나 모델의 성능 점수가 아닙니다.')),
      node('div',null,'model-current',{id:'models-summary'}));
    updateModelsSummary();
    const disclosure=card('확인한 정보와 아직 제공되지 않는 정보','파일을 보유한 것, 기능이 활성화된 것, 메모리에 모델을 올린 것, 실제 추론을 실행한 것은 서로 다른 상태입니다. 하나의 상태로 다른 상태를 추정하지 않습니다.');
    const rows=[
      ['보유 모델 목록','이 API에서 미제공','서버에 어떤 모델 파일을 보관하는지 전체 목록을 제공하지 않습니다.'],
      ['활성 모델 목록','이 API에서 미제공','편집 옵션의 사용 여부가 모든 모델의 활성 상태를 뜻하지 않습니다.'],
      ['메모리 로드 상태','이 API에서 미제공','생성 모듈 버전이 응답에 있어도 메모리 로드가 완료됐다는 뜻은 아닙니다.'],
      ['모델별 실제 추론 호출 수','이 API에서 미제공','생성 시도 문장 수를 개별 모델의 추론 호출 수로 환산하지 않습니다.'],
      ['모델 파라미터 수','이 API에서 미제공','고정된 추정 수치로 채우지 않습니다.']
    ];
    const list=node('dl',null,'model-disclosures');
    for(const [label,status,description] of rows)add(list,node('dt',label),add(node('dd'),node('strong',status),node('p',description)));
    add(disclosure,list);add(root,disclosure,add(card('생성 요약을 읽을 때','생성 제안이 없더라도 생성 시도가 없었다고 단정할 수 없습니다. 보호 조건이나 중복, 검증 실패로 제안이 보류될 수 있습니다. 검증 통과는 의미나 사실의 정확성을 보증하지 않습니다.'),
      actions(link('제안 선택 방법','help'),link('편집기로 이동','editor'))));
  }
  function updateModelsSummary() {
    const target=document.getElementById('models-summary');if(!target || routeName!=='models')return;
    const data=readInsights(),g=data?.generation;
    target.replaceChildren();
    const states={input:'분석 전',idle:'분석 전',reviewing:'분석 요청 중',review:'제안 검토',reviewed:'제안 검토',applying:'선택 적용 중',accepting:'선택 적용 중',confirmed:'결과 확정',rolled_back:'원문 유지 · 적용 보류',error:'요청 오류',cancelled:'요청 취소'};
    const current=states[data?.state] || (data?.state ? '현재 편집기 상태 확인' : '아직 확인한 실행 정보가 없습니다.');
    const status=add(node('div',null,'model-status'),node('span','이번 편집','eyebrow'),node('h2',current,'',{id:'models-status'}));
    status.append(node('p',data?.review ? '현재 편집 상태에 연결된 분석 응답 요약입니다. 원문이나 설정을 바꾸면 다시 분석해야 합니다.' : '편집실에서 문서를 분석하면 제공된 응답 요약이 여기에 표시됩니다.','portal-muted'));
    target.append(status);
    const metrics=node('div',null,'portal-stats model-metrics');
    const value=(v,unit='')=>typeof v==='number'&&Number.isFinite(v)&&v>=0?number(v)+unit:'미제공';
    add(metrics,stat('분석 응답의 제안',data?.review?value(data.review.editCount,'개'):'분석 전','현재 응답에 포함된 전체 제안','models-edit-count'),
      stat('생성 시도 문장',g?value(g.attempted,'개'):'미확인','추론 호출 수와 다른 값','models-attempted'),
      stat('생성 제안',g?value(g.suggested,'개'):'미확인','검사 후 추가된 생성 제안','models-suggested'));
    target.append(metrics);
    const grid=node('div',null,'portal-two-columns');
    const response=card('응답에서 확인한 정보');
    const details=node('dl',null,'portal-summary');
    const genStates={off:'사용 안 함',disabled:'사용 안 함',complete:'처리 완료',completed:'처리 완료',ok:'처리 완료',partial:'일부 처리',limited:'일부 처리',budget_exceeded:'처리 한도 도달',unavailable:'사용 불가',ready:'요약 준비'};
    const failures={timeout:'생성 처리 시간 초과',busy:'생성 처리 중 · 사용 불가',model_unavailable:'생성 모델 사용 불가'};
    const fields=[['엔진 버전',data?.engineVersion || '응답 확인 전'],['서비스 버전',data?.serviceVersion || '응답 확인 전'],
      ['생성 요약 기준',g?.phase==='accept'?'선택 적용 응답':g?.phase==='review'?'분석 응답':'응답 확인 전'],
      ['생성 옵션',g?.mode==='suggest'?'사용 요청':g?.mode==='off'?'사용 안 함':'응답 확인 전'],
      ['생성 상태',g?.status?(genStates[g.status] || g.status):'응답 확인 전'],
      ['생성 실패 사유',g?.failure===null?'실패 보고 없음':failures[g?.failure] || (typeof g?.failure==='string'?g.failure:'미제공'),'models-generation-failure'],
      ['생성 모듈 버전',g?.modelVersion || '미제공'],['생성 보류',g?value(g.rejected,'개'):'미확인'],['생성 생략',g?value(g.skipped,'개'):'미확인']];
    for(const [label,text,id] of fields)add(details,node('dt',label),node('dd',text,'',id?{id}:null));
    add(response,details,node('p','모듈 버전은 응답 메타데이터입니다. 모델 보유 수·로드 여부·추론 성공 여부를 증명하지 않습니다.','portal-muted'));
    const confirmation=card('검증과 확정');
    const checks=Array.isArray(data?.checks)?data.checks:[];
    const failed=checks.filter(check=>check.passed===false).length,passed=checks.filter(check=>check.passed===true).length;
    const rows=node('dl',null,'portal-summary');
    for(const [label,text,id] of [
      ['확정 결과',data?.result?.confirmed===true?'확정됨':'아직 확정되지 않음'],
      ['확정한 생성 제안',data?.result?.confirmed===true?value(data.result.generatedApplied,'개'):'확정 전','models-generated-applied'],
      ['검증 항목',checks.length?passed+'개 통과 · '+failed+'개 실패':'검증 응답 없음'],
      ['분석 왕복 시간',data?.review?value(data.review.roundTripMs,' ms'):'미확인'],
      ['적용 왕복 시간',data?.accept?value(data.accept.roundTripMs,' ms'):'미확인']
    ])add(rows,node('dt',label),node('dd',text,'',id?{id}:null));
    add(confirmation,rows,node('p','생성 제안 반영 수는 확정 응답 기준이며 선택 개수와 다를 수 있습니다. 왕복 시간에는 통신과 서버 대기 시간이 포함되며 순수 추론 시간이나 품질 점수가 아닙니다.','portal-muted'));
    add(grid,response,confirmation);target.append(grid);
  }
  function errorPage(root) {
    root.classList.add('public-page','public-error');
    add(root,heading('PAGE NOT FOUND','이 페이지를 찾을 수 없어요.',
      '주소가 바뀌었거나 지원하지 않는 경로입니다. 작성 중이던 편집 입력은 그대로 유지됩니다.'),
      add(node('div',null,'public-error-mark',{'aria-hidden':'true'}),node('span','?')),
      actions(link('홈으로 이동','home','portal-button-link'),link('편집실로 돌아가기','editor','portal-button-link secondary'),link('도움말','help')));
  }

  async function settingsPage(root) {
    root.append(heading('EDITOR PREFERENCES','내 문체 설정','문서 유형과 편집 방식을 저장해 다음 편집에도 사용하세요.'));
    const prefs = await memberApi('/api/account/preferences');
    const genre=selectField('기본 문서 유형','pref-genre',genres,prefs.default_genre);
    const structure=selectField('문장 구조 변경','pref-structure',{yes:'허용',no:'유지'},prefs.allow_structure?'yes':'no');
    const gen=selectField('신경망 제안','pref-generator',{suggest:'사용',off:'사용 안 함'},prefs.generation_mode);
    const terms=node('textarea',prefs.protected_terms.join('\n'),'',{id:'pref-terms',rows:5,placeholder:'예) 회사명, 제품명 등을 한 줄씩 입력'});
    const form=card('편집 기본값','저장 시 현재 원문은 유지되고 기존 제안은 초기화됩니다. 플랜에서 허용하는 기능만 적용됩니다.');
    const save=runButton('저장하고 적용',async()=>{
      if (!document.getElementById('copy').disabled || document.getElementById('total').textContent !== '0') {
        if (!confirm('설정을 적용하면 현재 편집 제안과 확정 결과가 초기화됩니다. 계속할까요?')) return;
      }
      const list = [...new Set(terms.value.split(/\r?\n/).map(v=>v.trim()).filter(Boolean))];
      if (list.length>20 || list.some(t=>Array.from(t).length>40)) throw new Error('표현은 20개까지, 각각 40자 이내로 입력하세요.');
      const saved=await memberApi('/api/account/preferences',{
        default_genre:genre.input.value,allow_structure:structure.input.value==='yes',
        generation_mode:gen.input.value,protected_terms:list
      },'PUT');
      if (!root.isConnected) return;
      window.HWTEditor.preferences(saved,true);
      navigate('editor');notify('기본 설정을 저장했습니다.');
    },'');
    form.append(add(node('div',null,'portal-form'),genre.wrap,structure.wrap,gen.wrap,
      add(node('div',null,'portal-field'),node('label','항상 보호할 표현 · 한 줄에 하나, 최대 20개','',{for:'pref-terms'}),terms,
        node('small','계정에 저장되며 원문에 있는 표현만 분석에 사용합니다.','portal-muted')),
      actions(link('돌아가기','editor'),save)));
    root.append(form);
  }

  let quotaRequest=0, resetTimer;
  async function refreshQuota() {
    const seq=++quotaRequest;
    clearTimeout(resetTimer);
    const note=document.getElementById('allowance');
    if (!realProfile()) {
      note.hidden=true;
      window.HWTEditor.quota(null);
      return;
    }
    const u=await memberApi('/api/usage');
    if(seq!==quotaRequest) return u;
    const delay=Date.parse(u.reset_at)-Date.now();
    if (delay>0) resetTimer=setTimeout(()=>routeName==='usage'?renderRoute(false):syncUsage(),Math.min(delay+1000,2147483647));
    const l=u.limits;
    const left=Math.max(0,l.monthlyReviews-u.review_count-u.reserved_count);
    const chars=Math.max(0,l.monthlyChars-u.chars);
    note.hidden=false;
    note.textContent=u.limits_enforced ?
      (left && chars ? '이번 달 잔여 '+number(left)+'회 · '+number(chars)+'자' : '이번 달 분석 한도를 모두 사용했습니다.')+
      (l.generation?'':' · 규칙 제안만 이용 가능') :
      '무료 베타 · 월 분석 한도 없이 이용 중입니다. 한 번에 최대 20,000자까지 입력하세요.';
    note.append('　',link('사용량 보기','usage'));
    window.HWTEditor.quota(u);
    return u;
  }
  function syncUsage(){
    refreshQuota().catch(()=>notify('사용량을 갱신하지 못했습니다. 사용량 화면에서 다시 시도하세요.',true));
  }
  async function memberUsage(root){
    const u=await refreshQuota(),l=u.limits;
    const remaining=(limit,used,suffix)=>u.limits_enforced ?
      '남은 '+number(Math.max(0,limit-used))+suffix+' / 총 '+number(limit)+suffix : '무료 베타 · 제한 없음';
    root.append(heading('MONTHLY USAGE','이번 달 사용량',u.period+' · '+u.plan_code+' · 다음 집계 시작 '+date(u.reset_at),link('요금제','pricing')));
    const stats=node('div',null,'portal-stats');
    add(stats, stat('분석 완료',number(u.review_count)+'회',remaining(l.monthlyReviews,u.review_count+u.reserved_count,'회')),
      stat('분석 글자 수',number(u.chars)+'자',remaining(l.monthlyChars,u.chars,'자')),
      stat('문서 보관 한도',number(l.maxDocuments)+'개','베타 기간에도 적용'));
    add(root,stats,card('이용 중인 기능',
      (u.limits_enforced?'한 번에 최대 '+number(l.maxCharsPerReview)+'자 · '+(l.generation?'신경망 사용 가능':'규칙 제안만 가능'):'무료 베타 기간에는 분석 횟수와 월 글자 수 제한이 없습니다.')+
      ' 현재 처리 중인 분석 '+u.reserved_count+'회. 처리 중인 글자 수는 완료 후 반영됩니다.'),
      actions(button('새로고침',()=>renderRoute(false)),link('편집실','editor')));
  }
  async function catalogue(root){
    const list=await auth.plans();
    if(!list?.length) throw new Error('등록된 요금제가 없습니다.');
    const beta=auth.betaFree;
    root.append(heading('PLANS','요금제 안내',beta?'무료 베타 기간에는 분석 한도가 적용되지 않습니다. 문서 보관 한도는 유지됩니다.':'계정별 실제 잔여량은 사용량에서 확인하세요.',link('사용량','usage')));
    const grid=node('div',null,'portal-plan-grid');
    for(const p of list){
      const box=card(p.name,p.description);
      const price=value=>Number.isFinite(value)?new Intl.NumberFormat('ko-KR',{style:'currency',currency:p.currency||'KRW'}).format(value):'미정';
      const l=p.limits;
      add(box,node('span',p.example===false?'등록 가격':'예시 가격','portal-pill'),
        node('h3','월 '+price(p.prices?.monthly)+' · 연 '+price(p.prices?.yearly)),
        node('p','문서 보관 '+number(l.maxDocuments)+'개'),
        node('p',(beta?'베타 중 미적용 · ':'')+'월 '+number(l.monthlyReviews)+'회 / '+number(l.monthlyChars)+'자'),
        node('p',beta||l.generation?'신경망 제안 가능':'규칙 제안만 가능'));
      grid.append(box);
    }
    root.append(grid);
  }

  document.getElementById('share-stats').addEventListener('click',()=>{
    const snapshot=window.HWTEditor.feedback();
    if(!snapshot || !realProfile()) return;
    openModal('선택 통계를 보낼까요?','원문과 결과 문장은 보내지 않습니다. 규칙 이름, 제안 유형, 채택 여부, 엔진 버전을 계정에 기록합니다.',(content,dialog)=>{
      const events=snapshot.events.slice(0,50);
      add(content,node('p','제안 '+snapshot.events.length+'개 중 앞에서부터 '+events.length+'개를 전송합니다.'),
        actions(link('통계 제공 동의 관리','privacy'),runButton('통계 전송',async()=>{
          if(!snapshot.active()) throw new Error('편집 결과가 변경되었습니다.');
          const response=await memberApi('/api/feedback',{engine_version:snapshot.version,events});
          snapshot.done();dialog.close();notify(response.stored+'개 선택을 전달했습니다.');
        },'')));
    });
  });

  // Document mutations stay in a modal so conflicts and quota errors are visible.
  function documentForm({uid, title, description, initial, label, submitId, commit}) {
    const deleting = initial === undefined;
    openModal(title, description, (content, dialog) => {
      const form = node('form', null, 'portal-form');
      const field = deleting ? null : inputField('문서 제목', 'document-title-input',
        {value: initial, maxLength: 100, attributes: {autofocus:'', required:''}});
      const error = node('p', '', 'portal-form-error', {role:'alert'});
      const submit = node('button', label, deleting ? 'portal-danger' : '', {type:'submit', id:submitId});
      const cancel = button('취소', () => dialog.close());
      const close = dialog.querySelector('.portal-close');
      add(form, field?.wrap, error, actions(cancel, submit));
      if (submitId === 'confirm-save') form.append(link('문서 보관 동의 관리', 'privacy'));
      content.append(form);
      dialog.addEventListener('cancel', event => { if (submit.disabled) event.preventDefault(); });
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (submit.disabled || uid !== realProfile()?.uid || !dialog.open) return;
        const value = field?.input.value.trim();
        if (field && !value) {
          error.textContent = '문서 제목을 입력해 주세요.';
          field.input.focus();
          return;
        }
        submit.disabled = cancel.disabled = close.disabled = true;
        if (field) field.input.readOnly = true;
        error.textContent = '';
        try {
          const message = await commit(value);
          if (uid !== realProfile()?.uid || !dialog.open) return;
          dialog.close();
          if (routeName === 'history') renderRoute(false);
          notify(message);
        } catch (err) {
          error.textContent = err.message || '문서를 처리하지 못했습니다. 다시 시도해 주세요.';
        } finally {
          submit.disabled = cancel.disabled = close.disabled = false;
          if (field) field.input.readOnly = false;
        }
      });
    });
  }

  function cloudSave(doc) {
    const uid = realProfile()?.uid;
    if (!uid) return;
    documentForm({
      uid, title:'내 계정에 문서 저장', label:'계정에 저장', submitId:'confirm-save',
      description:'보관에 동의한 계정에 원문, 설정과 서버가 다시 검증한 결과를 저장합니다. 다시 편집한 문서는 새 항목으로 추가됩니다.',
      initial: genres[doc.genre] + ' · ' + date(Date.now()),
      async commit(title) {
        const saved = await memberApi('/api/documents', {
          title, text:doc.original, genre:doc.genre, allow_structure:doc.allow_structure,
          required:doc.required, generation_mode:doc.generation_mode,
          source_sha256:doc.source_sha256, selected_ids:doc.selected_ids
        });
        return saved.result_text === doc.output ? '내 계정에 저장했습니다. 문서 이력에서 다시 열 수 있어요.' :
          '재검증 결과가 달라졌습니다. 문서 이력에서 저장된 결과를 확인해 주세요.';
      }
    });
  }

  async function cloudHistory(root) {
    const uid = realProfile()?.uid;
    const current = () => uid && uid === realProfile()?.uid && routeName === 'history';
    const search = inputField('불러온 문서 검색', 'history-search', {type:'search', placeholder:'제목 또는 미리보기 내용'});
    const genre = selectField('문서 유형', 'history-genre', {all:'모든 유형', ...genres}, 'all');
    const sort = selectField('정렬', 'history-sort', {recent:'최근 수정순', oldest:'오래된 순', title:'제목순'}, 'recent');
    const results = node('div', null, 'portal-history-results', {id:'history-results'});
    const more = runButton('문서 더 보기', loadPage);
    const docs = new Map();
    let cursor = '', view = 0;
    async function loadPage() {
      if (!current()) return;
      const page = await memberApi('/api/documents?limit=20' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
      if (!current()) return;
      for (const row of page.documents) docs.set(row.id, row);
      cursor = page.next_cursor;
      more.hidden = !cursor;
      drawList();
    }
    function drawList() {
      const q = search.input.value.trim().toLocaleLowerCase('ko-KR');
      const rows = Array.from(docs.values()).filter(d =>
        (genre.input.value === 'all' || genre.input.value === d.genre) &&
        (d.title + '\n' + d.preview).toLocaleLowerCase('ko-KR').includes(q));
      rows.sort((a,b) => sort.input.value === 'title' ? a.title.localeCompare(b.title, 'ko') :
        (sort.input.value === 'oldest' ? 1 : -1) * (Date.parse(a.updated_at) - Date.parse(b.updated_at)));
      results.replaceChildren(node('p', rows.length + '개 표시 · ' + docs.size + '개 불러옴',
        'portal-results-count', {role:'status'}));
      if (!rows.length) {
        results.append(docs.size ? empty('검색 결과가 없습니다.', '조건을 바꾸거나 다음 문서를 불러오세요.') :
          empty('저장한 문서가 없습니다.', '편집 결과를 확정한 뒤 문서 이력에 보관해 보세요.',
            link('보관 동의 관리', 'privacy')));
        return;
      }
      const list = node('div', null, 'portal-document-grid');
      for (const d of rows) {
        const open = runButton(d.title, () => detail(d.id), 'portal-document-title');
        open.dataset.action = 'open-document';
        list.append(add(node('article', null, 'portal-document-card', {'data-document-id':d.id}),
          add(node('div', null, 'portal-row-between'), node('span', genres[d.genre], 'portal-pill'),
            node('time', date(d.updated_at), 'portal-muted', {datetime:d.updated_at})),
          open, node('p', d.preview, 'portal-document-excerpt'),
          add(node('div', null, 'portal-document-footer'), node('span', number(d.char_count) + '자'),
            runButton('상세 보기 ↗', () => detail(d.id), 'text-button'))));
      }
      results.append(list);
    }
    async function detail(docId) {
      if (!current()) return;
      const path = '/api/documents/' + encodeURIComponent(docId);
      const key = ++view;
      const d = await memberApi(path);
      if (!current() || !results.isConnected || key !== view) return;
      function reopen() {
        if (!current()) return;
        activeDialog?.close();
        const opts = d.options;
        window.HWTEditor.load({original:d.source_text, genre:opts.genre,
          allow_structure:opts.allowStructure, required:opts.required,
          generation_mode:document.getElementById('generator').disabled ? 'off' : opts.generationMode});
      }
      openModal(d.title, genres[d.genre] + ' · ' + date(d.created_at) + ' 저장', (content, dialog) => {
        const compare = node('div', null, 'portal-document-comparison');
        for (const [label, text] of [['원본 문서', d.source_text], ['저장한 확정 결과', d.result_text]]) {
          compare.append(add(node('section'), node('h3', label), node('pre', text, 'portal-document-text', {tabindex:'0'})));
        }
        add(content, compare, actions(
          button('제목 수정', () => documentForm({uid, title:'문서 제목 수정', initial:d.title,
            description:'원문과 확정 결과는 유지됩니다.', label:'제목 저장', submitId:'confirm-rename',
            async commit(title) {
              await memberApi(path, {title, expected_version:d.version}, 'PATCH');
              return '문서 제목을 변경했습니다.';
            }}), 'secondary', {id:'rename-document'}),
          button('편집기에서 다시 열기', () => {
            if (document.getElementById('source').value.trim()) {
              confirmAction('원문을 다시 열까요?', '편집 중인 원문과 설정, 분석 결과를 교체합니다.',
                '원문 불러오기', 'confirm-reopen', reopen);
            } else reopen();
          }, '', {id:'reopen-document'}),
          button('편집문 TXT 다운로드', () => {
            if (current()) downloadDocument({title:d.title, output:d.result_text});
          }, 'secondary', {id:'download-document'}),
          button('삭제', () => documentForm({uid, title:'문서를 삭제할까요?', label:'문서 삭제',
            description:'“' + d.title + '”의 원문과 확정 결과를 계정에서 삭제합니다. 복구할 수 없습니다.',
            submitId:'confirm-delete', async commit() {
              await memberApi(path, undefined, 'DELETE');
              return '계정에서 문서를 삭제했습니다.';
            }}), 'portal-danger-quiet', {id:'delete-document'})));
      }, {wide:true});
    }
    search.input.addEventListener('input', drawList);
    genre.input.addEventListener('change', drawList);
    sort.input.addEventListener('change', drawList);
    await loadPage();
    if (!current()) return;
    add(root, heading('DOCUMENTS', '내 문서 이력', '계정에 직접 저장한 문서를 다시 열고 편집할 수 있습니다.',
      link('편집실로 이동', 'editor', 'portal-button-link secondary')),
      add(node('div', null, 'portal-filterbar'), search.wrap, genre.wrap, sort.wrap),
      results, actions(more));
  }


  const consentLabels = {document_storage:'문서 보관', feedback_stats:'편집 선택 통계 제공'};
  function sameMember(uid) {
    return !!uid && realProfile()?.uid === uid && window.HWTAuth.user?.uid === uid;
  }

  function consentDialog(uid, purpose, entry) {
    const title = consentLabels[purpose], revoke = entry.granted;
    const scope = purpose === 'document_storage' ? '계정에 저장한 모든 문서' : '이미 보낸 편집 선택 통계';
    const description = revoke
      ? scope + '가 삭제되며 복구할 수 없습니다. 동의·철회 이력은 남습니다.'
      : purpose === 'document_storage'
        ? '직접 보관한 문서의 원문, 결과, 제목, 편집 옵션과 선택 ID를 계정에 저장합니다. 문서 삭제, 동의 철회 또는 회원 탈퇴 시 삭제됩니다.'
        : '직접 전송 시 계정 식별자와 규칙, 제안 유형, 선택 여부, 엔진 버전, 시각을 수집합니다. 보관 기한은 365일이며 원문과 편집문은 보내지 않습니다.';
    openModal(title + (revoke ? ' 동의를 철회할까요?' : '에 동의할까요?'),description,(body,dialog)=>{
      const error = node('p','','portal-form-error',{role:'alert'});
      const confirm = runButton(revoke ? '삭제하고 철회' : '동의하기',async()=>{
        try {
          if (!sameMember(uid)) throw new Error('로그인 상태를 확인해 주세요.');
          await memberApi('/api/account/consents', {
            purpose, policy_version:entry.current_policy_version, decision:revoke?'withdrawn':'granted'
          });
          if (!sameMember(uid)) return;
          dialog.close();
          if (routeName==='privacy') renderRoute(false);
          notify(title + (revoke ? ' 동의를 철회했습니다.' : '에 동의했습니다.'));
        } catch (failure) {
          if (dialog.open) error.textContent = failure.message;
          else notify(failure.message,true);
        }
      },revoke?'portal-danger':'');
      add(body,node('p','안내 버전 '+entry.current_policy_version,'portal-muted'),error,
        actions(button('취소',()=>dialog.close()),confirm));
    });
  }

  function leaveAccount(uid) {
    openModal('계정과 저장 데이터를 삭제할까요?',
      '계정, 문서, 사용량, 편집 통계와 문의 내역이 삭제되며 복원할 수 없습니다. 동의·철회 이력은 남습니다.',
      (body,dialog)=>{
        const form = node('form',null,'portal-form');
        const password = inputField('현재 비밀번호','leave-password',{type:'password',autocomplete:'current-password',attributes:{required:''}});
        const phrase = inputField('확인을 위해 “회원 탈퇴”를 입력하세요','leave-confirm',{attributes:{required:''}});
        const error = node('p','','portal-form-error',{role:'alert'});
        const submit = node('button','영구 삭제 및 탈퇴','portal-danger',{type:'submit'});
        add(form,password.wrap,phrase.wrap,error,actions(button('취소',()=>dialog.close()),submit));
        body.append(form);
        dialog.addEventListener('close',()=>{password.input.value='';},{once:true});
        form.addEventListener('submit',async event=>{
          event.preventDefault();
          if (submit.disabled || !sameMember(uid)) return;
          if (phrase.input.value !== '회원 탈퇴') {
            error.textContent = '띄어쓰기를 포함해 회원 탈퇴를 정확히 입력해 주세요.';
            phrase.input.focus(); return;
          }
          error.textContent=''; busyForm(form,true);
          try {
            await window.HWTAuth.reauthenticate(password.input.value);
            if (!dialog.open || !sameMember(uid)) return;
            const result = await memberApi('/api/account',{confirm:'회원 탈퇴'},'DELETE');
            if (!result?.deleted) throw new Error('삭제 결과를 확인할 수 없습니다. 고객 지원에 문의해 주세요.');
            if (window.HWTAuth.user && window.HWTAuth.user.uid !== uid) return;
            dialog.close();
            resetWorkspace();
            navigate('editor');
            try {
              await window.HWTAuth.signOut(false);
              notify('계정과 저장 데이터를 삭제했습니다.');
            } catch {
              notify('계정을 삭제했습니다. 로그아웃을 마치려면 화면을 새로고침해 주세요.',true);
            }
          } catch (failure) {
            if (dialog.open) error.textContent=failure.message;
            else notify(failure.message,true);
          } finally { password.input.value=''; busyForm(form,false); }
        });
      });
  }

  function trafficNoticeCard() {
    const notice = card('이용 통계 (선택)', '방문 경로와 화면 이용 횟수를 집계하는 방법을 안내합니다. 이 안내를 읽는 것만으로 동의 처리되지는 않습니다.');
    notice.id = 'traffic-notice';
    const fields = [['운영 주체', TRAFFIC_OPERATOR.name], ['문의처', TRAFFIC_OPERATOR.contact], ['시행일', TRAFFIC_OPERATOR.effectiveDate]];
    const ready = fields.every(([, value]) => value.trim() && !value.trim().startsWith('['));
    if (!ready) notice.append(node('p', '검토용 초안 · 운영 정보와 시행일 확정 전', 'portal-pill'));
    for (const [title, items] of TRAFFIC_NOTICE) {
      const list = node('ul');
      for (const item of items) list.append(node('li', item));
      add(notice, node('h3', title), list);
    }
    if (ready) {
      const info = node('dl');
      for (const [label, value] of fields) add(info, node('dt', label), node('dd', value));
      add(notice, node('h3', '운영 정보'), info);
    }
    return notice;
  }
  async function privacyPage(root) {
    const uid = realProfile()?.uid;
    add(root,heading('PRIVACY','개인정보와 동의','문서 보관, 편집 제안 피드백, 이 탭의 이용 통계는 각각 선택할 수 있습니다.',link('도움말','help')),
      card('문서 분석과 계정 정보','업로드한 파일의 글자를 브라우저에서 읽습니다. 분석할 때 원문과 설정을 서버로 전송하며 분석만으로는 문서를 보관하지 않습니다. 비회원의 문서 이력은 이 탭에서 새로고침하면 사라집니다. 회원은 Firebase 인증을 사용하며 계정 정보, 편집 기본 설정, 분석 횟수와 글자 수 등을 서버에 기록합니다.'),
      add(card('학습 데이터 제공','현재 원문과 편집문을 모델 학습용으로 수집하지 않습니다. 아래 선택 통계 동의는 학습용 문서 제공 동의와 별개입니다.'),node('span','제공 안 함 · 학습용 원문 수집 미지원','portal-pill')),
      trafficNoticeCard());
    if (!uid) {
      root.append(empty('계정의 개인정보 관리','로그인 후 동의 변경, 개인정보 삭제 요청, 회원 탈퇴를 진행할 수 있습니다.',link('로그인','login')));
      return;
    }
    const grid = node('div',null,'portal-two-columns');
    const manage = card('개인정보 삭제 및 탈퇴','일부 정보만 지우려면 고객 지원에 삭제 범위를 알려 주세요. 탈퇴 시 계정과 보관 문서, 사용량, 계정에 연결된 피드백 통계, 문의 내역을 삭제합니다. 동의·철회 이력은 유지합니다.');
    add(manage,actions(link('개인정보 삭제 요청','support?delete'),button('회원 탈퇴',()=>leaveAccount(uid),'portal-danger-quiet')));
    add(root,grid,manage);
    const {consents,history:records=[]} = await memberApi('/api/account/consents');
    if (!sameMember(uid) || !grid.isConnected) return;
    for (const [purpose,title] of Object.entries(consentLabels)) {
      const entry = consents[purpose];
      const copy = purpose==='document_storage'
        ? '직접 저장한 원문과 결과를 다른 기기에서도 열 수 있습니다. 철회하면 보관한 문서가 모두 삭제됩니다.'
        : '확정 후 직접 보낸 선택·제외 통계만 수집합니다. 철회하면 기존 통계도 삭제됩니다.';
      const panel = card(title,copy);
      add(panel,actions(node('span',entry.granted?'동의함':entry.decision==='withdrawn'?'철회함':'동의 안 함','portal-pill'),
        button(entry.granted?'동의 철회':'동의 안내 보기',()=>consentDialog(uid,purpose,entry),
          entry.granted?'portal-danger-quiet':'secondary',{id:'consent-'+purpose})));
      grid.append(panel);
    }
    if (records.length) {
      const list = add(node('details'),node('summary','최근 동의 및 철회 이력'));
      for (const r of records) list.append(node('p',[
        r.recorded_at ? date(r.recorded_at) : '',consentLabels[r.purpose] || r.purpose,
        r.decision==='granted'?'동의':'철회',r.policy_version
      ].join(' · '),'portal-muted'));
      root.append(add(card(),list));
    }
  }

  async function supportPage(root) {
    const uid = realProfile()?.uid, deletion = location.hash === '#support?delete';
    add(root,heading('SUPPORT',deletion?'개인정보 삭제 요청':'고객 지원',
      deletion?'담당자가 확인할 수 있도록 삭제할 항목을 적어 주세요. 요청 접수 후 처리 상태는 내 문의에서 확인할 수 있습니다.':'문의는 하루 5건까지 접수할 수 있습니다. 답변은 내 문의에서 확인하세요.',link('개인정보 관리','privacy')));
    if (!uid) {
      root.append(empty('로그인이 필요합니다.','본인 계정으로 문의를 접수하고 답변을 확인할 수 있습니다.',link('로그인','login')));
      return;
    }
    const form = node('form',null,'portal-form');
    const category = selectField('유형','ticket-category',{account:'계정 및 개인정보',bug:'기능 오류',quality:'편집 품질',other:'기타'},deletion?'account':'other');
    const subject = inputField('제목','ticket-subject',{maxLength:100,value:deletion?'개인정보 삭제 요청':'',attributes:{required:''}});
    const email = inputField('연락 이메일 (선택)','ticket-email',{type:'email',maxLength:120,autocomplete:'email',help:'담당자의 추가 연락이 필요한 경우에만 입력하세요.'});
    const message = node('textarea',null,'',{id:'ticket-message',required:'',maxlength:2000,rows:6,placeholder:deletion?'삭제를 원하는 정보와 범위를 입력해 주세요.':'어떤 도움이 필요하신가요?'});
    const error = node('p','','portal-form-error',{role:'alert'});
    const submit = node('button',deletion?'삭제 요청 접수':'문의 접수','',{type:'submit'});
    if (!deletion) form.append(category.wrap);
    add(form,subject.wrap,add(node('div',null,'portal-field'),node('label','내용 (최대 2,000자)','',{for:'ticket-message'}),message),
      email.wrap,error,actions(submit));
    const list = card('내 문의');
    const grid = node('div',null,'portal-two-columns');
    add(grid,add(card('문의 작성','계정과 함께 문의 내용을 저장합니다. 비밀번호, 민감한 개인정보, 문서 원문은 입력하지 마세요.'),form),list);
    root.append(grid);
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      if (submit.disabled || !sameMember(uid)) return;
      const data = {category:category.input.value,subject:subject.input.value.trim(),message:message.value.trim()};
      if (email.input.value.trim()) data.contact_email=email.input.value.trim();
      if (!data.subject || !data.message) {
        error.textContent='제목과 내용을 모두 입력해 주세요.';
        (data.subject ? message : subject.input).focus(); return;
      }
      error.textContent=''; busyForm(form,true); message.disabled=category.input.disabled=true;
      try {
        await memberApi('/api/support/tickets',data);
        if (!sameMember(uid) || !form.isConnected) return;
        notify(deletion?'개인정보 삭제 요청을 접수했습니다.':'문의를 접수했습니다.');
        navigate('support');
      } catch (failure) { error.textContent=failure.message; }
      finally { busyForm(form,false); message.disabled=category.input.disabled=false; }
    });
    const status = node('p','문의를 불러오고 있습니다.','portal-muted',{role:'status'});
    list.append(status);
    try {
      const {tickets} = await memberApi('/api/support/tickets');
      if (!sameMember(uid) || !list.isConnected) return;
      status.textContent=tickets.length?'최근 '+tickets.length+'건':'아직 접수한 문의가 없습니다.';
      for (const ticket of tickets) {
        const label = {open:'접수',answered:'답변 완료',closed:'종료'}[ticket.status] || ticket.status;
        const detail = add(node('details',null,'ticket-detail'),
          add(node('summary'),node('span',label,'portal-pill'),document.createTextNode(' '+ticket.subject)),
          node('small',date(ticket.created_at),'portal-muted'),node('p',ticket.message,'portal-muted'));
        for (const reply of ticket.replies || []) {
          add(detail,node('strong','담당자 답변 · '+date(reply.at)),node('p',reply.message,'portal-muted'));
        }
        list.append(detail);
      }
    } catch (failure) { status.textContent=failure.message; }
  }

  const renderers={
    home:()=>showPage(homePage,false),about:()=>showPage(aboutPage,false),models:()=>showPage(modelsPage,false),error:()=>showPage(errorPage,false),
    settings:()=>showPage(settingsPage),privacy:()=>showPage(privacyPage,false),
    support:()=>showPage(supportPage,false),help:()=>showPage(helpPage,false),
    login:()=>realAuth()?renderRealAuth(false):localDemo()?renderAuth(false):renderUnavailable('계정'),
    signup:()=>realAuth()?renderRealAuth(true):localDemo()?renderAuth(true):renderUnavailable('계정'),
    pricing:()=>realAuth()?showPage(catalogue,false):localDemo()?renderPricing():renderUnavailable('요금제'),
    billing:()=>realAuth()?showPage(billingPage,false):localDemo()?renderBilling():renderUnavailable('플랜'),
    usage:()=>realProfile()?showPage(memberUsage):renderUsage(),history:()=>realProfile()?showPage(cloudHistory):renderHistory(),account:()=>realAuth()?renderRealAccount():renderAccount()};
  function focusEditorAnchor(hash) {
    if(hash==='source'||hash==='analysis'){
      const source=document.getElementById('source');source?.focus({preventScroll:true});source?.scrollIntoView({block:'center'});return true;
    }
    if(hash==='result'){
      const result=document.getElementById('preview');result?.focus({preventScroll:true});result?.scrollIntoView({block:'center'});return true;
    }
    if(hash==='guide'){
      const guide=document.getElementById('guide');guide?.scrollIntoView({block:'start'});
      const title=guide?.querySelector('h2');if(title){title.tabIndex=-1;title.focus({preventScroll:true});}return true;
    }
    return false;
  }
  function renderRoute(focus = true) {
    let hash=window.FactSEO?.entry() || location.hash.slice(1).split('?')[0];
    if(hash==='admin'){
      history.replaceState(null,'',location.pathname+location.search+'#editor');
      hash='editor';
    }
    const editorAliases=['source','guide','analysis','result'];
    routeName=!hash?'home':editorAliases.includes(hash)?'editor':Object.hasOwn(titles,hash)?hash:'error';
    if(activeDialog){const old=activeDialog;activeDialog=null;old.dataset.replacing="true";old.close();old.remove();}
    editor.hidden=routeName!=='editor';portal.hidden=routeName==='editor';
    portal.replaceChildren();updateHeader();
    if(window.FactSEO)window.FactSEO.update(hash);
    else document.title=(!localDemo()&&realTitles[routeName]||titles[routeName])+' · FactAIwrite';
    if(routeName!=='editor') {
      if (!auth.ready && !['home','about','models','error','help','privacy'].includes(routeName)) portal.append(node('p','계정을 확인하고 있습니다…','portal-muted'));
      else renderers[routeName]();
    }
    if(!focus)return;
    requestAnimationFrame(()=>{
      if((window.FactSEO?.entry() || location.hash.slice(1).split('?')[0])!==hash)return;
      if(focusEditorAnchor(hash))return;
      const title=routeName==='editor'?document.getElementById('page-title'):portal.querySelector('h1');
      if(title){title.tabIndex=-1;title.focus();}
      window.scrollTo({top:0,behavior:'instant'});
    });
  }
  function recordReview(details) {
    if(realProfile()) {
      if(routeName==='usage') renderRoute(false);
      else syncUsage();
      return;
    }
    const characters=Math.max(0,Math.floor(Number(details?.characters)||0));
    const suggestions=Math.max(0,Math.floor(Number(details?.suggestions)||0));
    const genre=genres[details?.genre]?details.genre:'general';
    state.reviewCount++;state.characters+=characters;state.suggestions+=suggestions;
    state.requests.push({at:Date.now(),characters,suggestions,genre});
    if(state.requests.length>100)state.requests.shift();
    if(routeName==='usage')renderRoute(false);
  }
  window.HWTPortal=Object.freeze({recordReview,saveDocument,navigate,syncUsage});
  window.addEventListener('hashchange',()=>renderRoute(true));
  window.addEventListener('hwt-insights',()=>{if(routeName==='models')updateModelsSummary();});
  let accountKey;
  function sessionChanged() {
    adoptRealProfile();updateHeader();
    const profile=realProfile();
    const key=profile?.uid || (realAuth()?'guest':'local');
    const switched=key!==accountKey;
    accountKey=key;
    if(switched){
      document.querySelector('.history-save-row p').textContent=profile ?
        '보관에 동의하면 원문과 확정 결과를 내 계정에 저장할 수 있습니다.' :
        '이 탭에만 보관합니다. 새로고침하거나 로그아웃하면 사라집니다.';
      document.getElementById('save-history').textContent=profile?'내 계정에 저장':'문서 이력에 보관';
      window.HWTEditor.quota(null);
      syncUsage();
      if(profile) memberApi('/api/account/preferences')
        .then(p=>window.HWTEditor.preferences(p,false))
        .catch(()=>notify('편집 기본 설정을 불러오지 못했습니다.',true));
    }
    if(profile?.must_change_password&&['login','signup'].includes(routeName)){navigate('account');return;}
    if(switched || ['login','signup','account'].includes(routeName))renderRoute(false);
  }
  // Refresh on return from another tab and at the start of a new quota period.
  document.addEventListener('visibilitychange',()=>{
    if (!document.hidden && realProfile()) {
      if (routeName==='usage') renderRoute(false);
      else syncUsage();
    }
  });
  auth.onChange(sessionChanged);
  if(auth.ready)sessionChanged(); else renderRoute(false);
  const initialAnchor=window.FactSEO?.entry() || location.hash.slice(1).split('?')[0];
  if(['source','guide','analysis','result'].includes(initialAnchor))requestAnimationFrame(()=>{
    if((window.FactSEO?.entry() || location.hash.slice(1).split('?')[0])===initialAnchor)focusEditorAnchor(initialAnchor);
  });
})();
