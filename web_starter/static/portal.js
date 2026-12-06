/* HWT service preview. Session data exists only in this JavaScript closure. */
(() => {
  'use strict';
  const portal = document.getElementById('portal-view');
  const editor = document.getElementById('editor-view');
  if (!portal || !editor) return;
  const genres = {general: '일반 문서', resume: '자기소개서', business: '업무 문서', academic: '학술 문서'};
  const plans = {
    free: {name: 'Free', tagline: '가볍게 시작하는 문장 정리', monthly: 0, yearly: 0, quota: 20,
      features: ['기본 편집 흐름 살펴보기', '이 탭의 문서 기록 최대 20개', '사용량 화면 체험']},
    plus: {name: 'Plus', tagline: '매일 쓰는 문서에 조금 더 여유를', monthly: 9900, yearly: 94800, quota: 300,
      features: ['월 300회 한도 설계 예시', '플랜 변경·해지 화면 체험', '실제 편집 기능은 Free와 동일']},
    team: {name: 'Team', tagline: '함께 쓰는 작업 공간의 다음 모습', monthly: 29900, yearly: 286800, quota: 1200,
      features: ['월 1,200회 한도 설계 예시', '팀 운영 기능은 별도 준비 중', '팀 초대·공유 기능은 미연결']}
  };
  const titles = {editor: '문서 편집실', login: '로그인 화면 체험', signup: '회원가입 화면 체험',
    pricing: '플랜 둘러보기', billing: '플랜 관리', usage: '사용량', history: '문서 이력',
    account: '내 체험 계정'};
  const realTitles = {login: '로그인', signup: '회원가입', account: '내 계정'};
  const state = {account:null, plan:'free', cycle:'monthly', cancelled:false, pricingCycle:'monthly',
    documents:[], requests:[], reviewCount:0, characters:0, suggestions:0, startedAt:Date.now(),
    query:'', genre:'all', sort:'recent'};
  let sequence = 0, routeName = 'editor', activeDialog = null, noticeTimer = null;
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
    if (activeDialog) { activeDialog.dataset.replacing = 'true'; activeDialog.close(); activeDialog.remove(); activeDialog = null; }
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
      const real = realAuth();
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
      node('small', '아이디와 비밀번호는 Firebase Authentication이 처리합니다. 문서 원문은 계정에 저장하지 않습니다.'));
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
      node('dt','현재 플랜'), node('dd', (plans[profile.plan_code] || plans.free).name),
      node('dt','이 탭에 저장한 문서'), node('dd', state.documents.length + ' / 20개'),
      node('dt','이 탭에서 성공한 분석'), node('dd', state.reviewCount + '회')),
      node('p', '문서 이력·사용량·결제는 아직 이 탭의 체험 화면입니다. 서버 저장은 다음 단계에서 연결합니다.', 'portal-muted'),
      actions(link('플랜 보기','pricing'), link('문서 이력','history'), link('사용량 보기','usage')));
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
    portal.append(quota);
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

  const renderers={login:()=>realAuth()?renderRealAuth(false):renderAuth(false),signup:()=>realAuth()?renderRealAuth(true):renderAuth(true),pricing:renderPricing,billing:renderBilling,
    usage:renderUsage,history:renderHistory,account:()=>realAuth()?renderRealAccount():renderAccount()};
  function renderRoute(focus = true) {
    let hash=location.hash.slice(1).split('?')[0];
    if(hash==='admin'){
      history.replaceState(null,'',location.pathname+location.search+'#editor');
      hash='editor';
    }
    routeName=Object.hasOwn(titles,hash)?hash:'editor';
    if(activeDialog){activeDialog.dataset.replacing='true';activeDialog.close();activeDialog.remove();activeDialog=null;}
    editor.hidden=routeName!=='editor';portal.hidden=routeName==='editor';
    portal.replaceChildren();updateHeader();document.title=(realAuth()&&realTitles[routeName]||titles[routeName])+' · FactAIwrite';
    if(routeName!=='editor')renderers[routeName]();
    if(!focus)return;
    requestAnimationFrame(()=>{
      if(hash==='source')document.getElementById('source')?.focus();
      else if(hash==='guide'){
        const guide=document.getElementById('guide');guide?.scrollIntoView({block:'start'});
        const title=guide?.querySelector('h2');if(title){title.tabIndex=-1;title.focus({preventScroll:true});}
      } else {
        const title=routeName==='editor'?document.getElementById('page-title'):portal.querySelector('h1');
        if(title){title.tabIndex=-1;title.focus();}
        window.scrollTo({top:0,behavior:'instant'});
      }
    });
  }
  function recordReview(details) {
    const characters=Math.max(0,Math.floor(Number(details?.characters)||0));
    const suggestions=Math.max(0,Math.floor(Number(details?.suggestions)||0));
    const genre=genres[details?.genre]?details.genre:'general';
    state.reviewCount++;state.characters+=characters;state.suggestions+=suggestions;
    state.requests.push({at:Date.now(),characters,suggestions,genre});
    if(state.requests.length>100)state.requests.shift();
    if(routeName==='usage')renderRoute(false);
  }
  window.HWTPortal=Object.freeze({recordReview,saveDocument,navigate});
  window.addEventListener('hashchange',()=>renderRoute(true));
  window.HWTAuth?.onChange(()=>{
    adoptRealProfile();updateHeader();
    if(realProfile()?.must_change_password&&['login','signup'].includes(routeName)){navigate('account');return;}
    if(['login','signup','account'].includes(routeName))renderRoute(false);
  });
  renderRoute(false);
})();
