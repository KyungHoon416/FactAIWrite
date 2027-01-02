/* Account-backed workspaces and separate in-tab guest sessions. */
(() => {
  'use strict';
  const portal = document.getElementById('portal-view');
  const editor = document.getElementById('editor-view');
  if (!portal || !editor) return;
  const editorGenres = {general:'일반 문서', blog:'블로그', cv:'이력서', business:'업무 문서'};
  // Retain labels and filters for documents saved with earlier document types.
  const genres = {...editorGenres, resume:'자기소개서', report:'보고서', academic:'학술 문서'};
  // Keep owner-supplied publication details empty until the operator provides them.
  const TRAFFIC_OPERATOR = {name: 'HaeDab', contact: 'HaeDab 정보보호팀 · dbwjdals99@gmail.com', effectiveDate: '2026년 12월 19일'};
  const trafficConsent = document.getElementById('traffic-consent');
  const TRAFFIC_NOTICE = [
    ['동의하거나 철회하는 방법', [
      '통계 수집이 활성화된 환경에서 이용 통계 제공에 동의하면 그때부터 전송합니다. 동의하지 않아도 편집과 계정 기능을 이용할 수 있습니다.',
      '동의는 현재 탭에 적용됩니다. 같은 체크를 해제하면 이후 전송이 중단되고 이 탭에 저장한 세션 번호가 지워집니다. 교정 제안에 대한 피드백 동의는 바뀌지 않습니다.',
      '브라우저의 추적 안 함(Do Not Track) 또는 Global Privacy Control이 켜져 있거나 인증 상태를 확인할 수 없으면 수집하지 않습니다. 관리자 계정의 활동도 집계에서 제외합니다.']],
    ['무엇을 집계하나요?', [
      '화면과 기능을 개선하기 위해 방문 경로(검색·SNS·광고 등), 화면 조회, 버튼·링크 클릭, 교정 제안 검토·선택 적용 단계를 집계합니다. 방문 경로는 정해진 분류만 보내며 출처를 알 수 없는 방문은 직접 방문과 함께 표시합니다.',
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
  const titles = {home:'AI가 쓴 글도, 내가 쓴 것처럼',about:'서비스 소개',models:'신경망 정보',error:'페이지 안내',privacy:'개인정보 및 동의',help:'이용 안내',support:'고객 지원',settings:'문체 설정',editor: '문서 편집실', login: '로그인 화면 체험', signup: '회원가입 화면 체험',
    pricing: '플랜 둘러보기', billing: '플랜 관리', usage: '사용량',
    account: '내 체험 계정'};
  const realTitles = {login: '로그인', signup: '회원가입', account: '마이페이지'};
  const state = {account:null, plan:'free', cycle:'monthly', cancelled:false, pricingCycle:'monthly',
    requests:[], reviewCount:0, characters:0, suggestions:0, startedAt:Date.now()};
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
  function lineIcon(pathData) {
    const icon = document.createElementNS('http://www.w3.org/2000/svg','svg');
    icon.setAttribute('viewBox','0 0 24 24');
    icon.setAttribute('aria-hidden','true');
    const path = document.createElementNS('http://www.w3.org/2000/svg','path');
    path.setAttribute('d',pathData);
    icon.append(path);
    return icon;
  }
  function passwordControl(input, label) {
    input.spellcheck = false;
    input.setAttribute('autocapitalize','none');
    input.setAttribute('autocorrect','off');
    const toggle = button(null, () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      toggle.setAttribute('aria-label',label + (show ? ' 숨기기' : ' 표시'));
      toggle.setAttribute('aria-pressed',String(show));
    }, 'portal-password-toggle', {
      'data-action':'toggle-password', 'aria-controls':input.id,
      'aria-pressed':'false', 'aria-label':label + ' 표시'
    });
    toggle.append(lineIcon('M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z'));
    toggle.addEventListener('mousedown', event => {
      if (document.activeElement === input) event.preventDefault();
    });
    return add(node('div',null,'portal-password-wrap'),input,toggle);
  }
  function inputField(labelText, inputId, options = {}) {
    const wrap = node('div', null, 'portal-field');
    const label = node('label', labelText, '', {for:inputId});
    const input = node('input', null, '', {id:inputId, type:options.type || 'text',
      autocomplete:options.autocomplete || 'off', ...options.attributes});
    if (options.value !== undefined) input.value = options.value;
    if (options.placeholder) input.placeholder = options.placeholder;
    if (options.maxLength) input.maxLength = options.maxLength;
    add(wrap, label, options.revealable ? passwordControl(input,labelText) : input);
    if (options.help) {
      const help = node('small', options.help, 'portal-field-help', {id:inputId + '-help'});
      input.setAttribute('aria-describedby', inputId + '-help'); wrap.append(help);
    }
    return {wrap, input};
  }
  function watchDisplayName({input, wrap}) {
    const error = node('small', '', 'portal-form-error', {id:input.id+'-error', 'aria-live':'polite'});
    wrap.append(error);
    input.setAttribute('aria-describedby', error.id);
    function validate() {
      const message = auth.signupNameError(input.value);
      if (error.textContent !== message) error.textContent = message;
      if (message) input.setAttribute('aria-invalid','true');
      else input.removeAttribute('aria-invalid');
      return !message;
    }
    input.addEventListener('input', event => {
      if (!event.isComposing) validate();
    });
    input.addEventListener('compositionend', validate);
    return validate;
  }
  function watchSignupPassword({input, wrap}) {
    const error = node('small', '', 'portal-form-error', {id:input.id+'-error', 'aria-live':'polite'});
    wrap.append(error);
    input.setAttribute('aria-describedby', error.id);
    let rejectedPaste = false;
    function validate() {
      const message = rejectedPaste || /\s/u.test(input.value) ? '비밀번호에 공백을 사용할 수 없습니다.' :
        Array.from(input.value).length < 8 ? '비밀번호를 8자 이상 입력해 주세요.' : '';
      if (error.textContent !== message) error.textContent = message;
      if (message) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
      return !message;
    }
    input.addEventListener('input', () => {
      rejectedPaste = false;
      validate();
    });
    // Single-line inputs discard line breaks before the input event.
    input.addEventListener('paste', event => {
      const text = event.clipboardData?.getData('text/plain') || '';
      const room = input.maxLength - input.value.length + input.selectionEnd - input.selectionStart;
      if (!/[\r\n]/.test(text) && !/\s/u.test(text.slice(room))) return;
      event.preventDefault();
      rejectedPaste = true;
      validate();
    });
    return validate;
  }
  function passwordConfirmation(password, label, id, autocomplete = 'off') {
    const {wrap, input} = inputField(label, id, {type:'password', revealable:true, maxLength:128, autocomplete});
    const error = node('p', '', 'portal-form-error', {id:id + '-error', 'aria-live':'polite'});
    wrap.append(error);
    input.setAttribute('aria-describedby', error.id);
    function validate(submitting = false) {
      let message = '';
      if (input.value && input.value !== password.value) message = '입력한 두 비밀번호가 다릅니다.';
      else if (submitting && !input.value) message = '비밀번호를 한 번 더 입력해 주세요.';
      if (error.textContent !== message) error.textContent = message;
      if (message) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
      return !message;
    }
    password.addEventListener('input', () => validate());
    input.addEventListener('input', () => validate());
    return {wrap, input, validate};
  }

  const knownEmailDomains = new Set(['naver.com','gmail.com','kakao.com','daum.net','hanmail.net','nate.com','icloud.com','outlook.com']);
  const domainCorrections = new Map([
    ['gmial.com','gmail.com'],['gamil.com','gmail.com'],['gmai.com','gmail.com'],['gmaill.com','gmail.com'],
    ['navre.com','naver.com'],['nvaer.com','naver.com'],['naevr.com','naver.com'],['navr.com','naver.com'],
    ['kako.com','kakao.com'],['kakoa.com','kakao.com'],['kaako.com','kakao.com'],
    ['duam.net','daum.net'],['hanmial.net','hanmail.net'],['iclodu.com','icloud.com']
  ]);
  function suggestedDomain(domain) {
    if (domainCorrections.has(domain)) return domainCorrections.get(domain);
    const corrected = domain.replace(/\.(con|cmo|comm|ocm)$/,'.com').replace(/\.(nte|ent)$/,'.net');
    return corrected !== domain && knownEmailDomains.has(corrected) ? corrected : '';
  }
  function contactEmailField(id, label = '이메일') {
    const field = inputField(label, id, {type:'email', autocomplete:'off', maxLength:254,
      placeholder:'name@example.com', attributes:{name:'email', required:'', inputmode:'email', autocapitalize:'none',
        autocorrect:'off', spellcheck:'false'}});
    const {input, wrap} = field;
    const error = node('small', '', 'portal-form-error', {id:id+'-error', 'aria-live':'polite'});
    const hint = node('small','','email-typo-hint',{'aria-live':'polite',id:id+'-hint'});
    wrap.append(error,hint);
    input.setAttribute('aria-describedby',error.id+' '+hint.id);
    function validate(submitting = true) {
      const value = input.value.trim();
      const [local, domain = ''] = value.split('@');
      const validLocal = /^[a-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}$/i.test(local) && !/^\.|\.{2}|\.$/.test(local);
      const invalid = !validLocal || value.length > input.maxLength || input.validity.typeMismatch ||
        !/\.[a-z]{2,}$/i.test(domain) || /@id\.factaiwrite\.web\.app$/i.test(value);
      const partial = !submitting && validLocal && value === local + '@';
      error.textContent = !value ? (submitting ? '이메일을 입력해 주세요.' : '') :
        invalid && !partial ? '이메일 형식을 확인해 주세요. 예) name@example.com' : '';
      if (error.textContent) input.setAttribute('aria-invalid','true');
      else input.removeAttribute('aria-invalid');
      const better = !invalid && suggestedDomain(domain.toLowerCase());
      hint.textContent = better ? '이메일 도메인이 ' + better + '인지 확인해 주세요.' : '';
      return !!value && !invalid;
    }
    let formatValid = false;
    input.addEventListener('input', () => { formatValid = validate(false); });
    input.addEventListener('blur', () => { if (input.value) validate(); });
    return {...field, validate, get formatValid() { return formatValid; }};
  }

  function watchSignupAvailability(field, nameInput = null) {
    const {input,wrap} = field;
    const isEmail = input.type === 'email';
    const status = node('small','','signup-id-status',{id:input.id+'-status',role:'status'});
    wrap.append(status);
    input.setAttribute('aria-describedby',input.getAttribute('aria-describedby')+' '+status.id);
    const taken = isEmail ? '이미 사용 중인 이메일입니다.' : '이미 사용 중인 아이디입니다.';
    const checking = isEmail ? '이메일 중복 확인 중…' : '아이디 중복 확인 중…';
    const value = () => input.value.trim().toLowerCase();
    let timer, controller, checked = '';
    const lookup = isEmail && link('아이디 찾기','login?find=id');
    if (lookup) lookup.addEventListener('click',event=>{
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (checked !== value() || input.disabled) return;
      // Pass only the two lookup fields to the existing dialog, never to the URL.
      const name = nameInput.value.trim(), address = input.value.trim();
      history.pushState(null,'',lookup.hash);
      renderRoute(true,true);
      const target = loginDialog.querySelector('#recovery-name');
      if (!target) return;
      target.value = name;
      loginDialog.querySelector('#recovery-email').value = address;
      if (name) target.form.requestSubmit();
    });
    function show(state, text) {
      status.textContent = text;
      status.dataset.state = state;
      if (lookup && state === 'taken') status.append(' ',lookup);
      if (state === 'taken' || state === 'invalid') input.setAttribute('aria-invalid','true');
      else if (!isEmail || state) input.removeAttribute('aria-invalid');
    }
    function cancel() {
      clearTimeout(timer);
      controller?.abort();
      controller = null;
    }
    let lastId = '', spaceRejected = false;
    function rejectSpace() {
      cancel();
      checked = '';
      spaceRejected = true;
      show('invalid','아이디에 공백을 사용할 수 없습니다.');
    }
    // Autofill and some mobile keyboards can bypass cancelable beforeinput.
    function restoreIfSpaced() {
      if (!/\s/u.test(input.value)) return false;
      input.value = lastId;
      rejectSpace();
      return true;
    }
    if (!isEmail) {
      // Check the full paste before the browser removes newlines or truncates it.
      function guard(event, text) {
        if (!/\s/u.test(text || '')) return;
        event.preventDefault();
        rejectSpace();
      }
      input.addEventListener('paste', event => guard(event,event.clipboardData?.getData('text/plain')));
      input.addEventListener('beforeinput', event => guard(event,event.data));
    }
    async function check() {
      cancel();
      const candidate = value();
      if (!input.isConnected) return false;
      if (isEmail && !field.validate(false)) return false;
      if (!isEmail && !auth.validId(candidate)) {
        show('invalid',candidate ? '영문 소문자로 시작하는 4~20자의 아이디를 입력해 주세요.' : '아이디를 입력해 주세요.');
        return false;
      }
      if (checked === candidate && status.dataset.state === 'available') return true;
      show('checking',checking);
      const request = new AbortController();
      controller = request;
      const timeout = setTimeout(() => request.abort(),8000);
      const current = () => controller === request && input.isConnected && value() === candidate;
      try {
        const available = isEmail ? await auth.emailAvailable(candidate,request.signal) :
          await auth.idAvailable(candidate,request.signal);
        if (!current()) return false;
        checked = candidate;
        show(available ? 'available' : 'taken',available ?
          (isEmail ? '사용할 수 있는 이메일입니다.' : '사용할 수 있는 아이디입니다.') : taken);
        return available;
      } catch (failure) {
        if (current()) {
          if (failure.code === 'signup/rejoin') show('invalid',failure.message);
          else show('error','중복 확인에 실패했습니다. 잠시 후 다시 시도해 주세요.');
        }
        return false;
      } finally {
        clearTimeout(timeout);
        if (controller === request) controller = null;
      }
    }
    input.addEventListener('input', () => {
      if (!isEmail) {
        if (restoreIfSpaced()) return;
        lastId = input.value;
        spaceRejected = false;
        if (!auth.accountRecovery) return show('','');
      }
      cancel();
      checked = '';
      if (!value() || (isEmail && !field.formatValid)) return show('','');
      if (!isEmail && !auth.validId(value())) return show('invalid','영문 소문자로 시작하는 4~20자의 아이디를 입력해 주세요.');
      show('checking',checking);
      timer = setTimeout(check,350);
    });
    input.addEventListener('blur', () => {
      if (!isEmail && !restoreIfSpaced()) lastId = input.value = value();
      if (status.dataset.state === 'taken' && checked === value()) input.setAttribute('aria-invalid','true');
    });
    return {check, get taken() { return status.dataset.state === 'taken' && checked === value(); },
      hasSpaceError:() => restoreIfSpaced() || spaceRejected,
      conflict:() => { checked=value(); show('taken',taken); }};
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
  function confirmReview(run){
    const offline=localDemo()&&window.HWTEditor?.localR56;
    openModal(offline?'이 기기에서 R56 교정을 시작할까요?':'기본 교정을 시작할까요?',
      offline?'동의하면 원문, 문서 유형, 보호할 표현을 이 컴퓨터의 로컬 교정기로 보냅니다. 파일 자체와 파일명은 보내지 않습니다.':
        '동의하면 원문 전체(파일에서 읽은 글 포함), 문서 유형, 보호할 표현이 FactAI로 전송됩니다. 이번 교정에만 사용하며 취소하면 전송되지 않습니다.',
      (content,dialog)=>{
        const notice=add(node('p',null,'review-privacy',{id:'review-privacy'}),
          node('strong','교정 데이터는 저장되지 않습니다.'),
          node('span',offline?'외부 서버로 보내지 않으며 이번 교정에만 사용합니다.':
            '원문과 교정 결과는 현재 브라우저 탭의 메모리에만 잠시 보관하며 AI 학습에 사용하지 않습니다.'),
          node('a','자세히 보기','review-privacy-link',{
            href:'/privacy-policy.html#article-2',target:'_blank',rel:'noopener noreferrer',
            'aria-label':'개인정보 처리방침 제2조 자세히 보기 (새 탭)'
          }));
        dialog.setAttribute('aria-describedby','portal-dialog-description review-privacy');
        content.append(notice,actions(button('취소',()=>dialog.close()),
          button('동의하고 교정',()=>{dialog.close();run();},'primary',{id:'confirm-review'})));
      });
  }
  function canReview(){
    if(localDemo())return !!state.account;
    const uid=realProfile()?.uid;
    return !!uid && uid===auth.user?.uid && !realProfile().must_change_password;
  }
  function requireReviewLogin(){
    if(canReview())return true;
    if(realProfile()?.must_change_password){
      notify('비밀번호를 변경한 후 이용해 주세요.');
      navigate('account');
      return false;
    }
    navigate('login');
    return false;
  }
  function navigate(route) {
    if (location.hash === '#' + route) renderRoute(true);
    else location.hash = route;
  }
  const isAuthRoute = name => name === 'login' || name === 'signup';
  function updateHeader() {
    const account = document.getElementById('account-link');
    const member = canReview();
    for (const id of ['sample-cloud','example','before-login']) {
      document.getElementById(id).hidden = member;
    }
    for (const id of ['source','pick','review']) {
      const control = document.getElementById(id);
      if (member) control.removeAttribute('aria-haspopup');
      else control.setAttribute('aria-haspopup','dialog');
    }
    const signedIn = !!state.account;
    account.textContent = signedIn ? '마이페이지' : (localDemo() ? '로그인 체험' : '로그인');
    account.href = signedIn ? '#account' : '#login';
    account.setAttribute('aria-haspopup','dialog');
    account.setAttribute('aria-controls',signedIn ? 'account-dialog' : 'login-dialog');
    if (signedIn) account.setAttribute('aria-expanded',String(routeName === 'account'));
    else account.removeAttribute('aria-expanded');
    if (!signedIn && isAuthRoute(routeName)) account.setAttribute('aria-current','page');
    else account.removeAttribute('aria-current');
    const matching = routeName === 'billing' ? 'pricing' : routeName;
    document.querySelectorAll('#workspace-nav a').forEach(anchor => {
      const current = anchor.getAttribute('href') === '#' + matching;
      if (current) anchor.setAttribute('aria-current','page');
      else anchor.removeAttribute('aria-current');
    });
  }
  function resetWorkspace() {
    localPrefs={default_genre:'general',protected_terms:[]};
    state.account = null; state.requests = [];
    state.reviewCount = 0; state.characters = 0; state.suggestions = 0;
    state.plan = 'free'; state.cycle = 'monthly'; state.cancelled = false;
    state.pricingCycle = 'monthly'; state.startedAt = Date.now();
    window.HWTEditor?.clear();
  }
  function startDemo(email = 'demo@example.test', name = '체험 사용자') {
    if(!localDemo()){notify('계정 연결을 확인한 뒤 다시 이용해 주세요.',true);return;}
    const switching = !!state.account && state.account.email.toLowerCase() !== email.toLowerCase();
    const begin = () => {
      if (switching) resetWorkspace();
      state.account = {email, name, startedAt:Date.now()};
      window.HWTEditor?.refreshAccess();
      updateHeader(); navigate('editor');
      notify(switching ? '이전 체험의 문서와 사용량을 지우고 새 체험을 시작했습니다. 실제 인증은 진행하지 않았습니다.' :
        '체험 계정을 시작했습니다. 실제 인증은 진행하지 않았으며 기존 문서와 사용량은 유지됩니다.');
    };
    if (switching) confirmAction('다른 체험 계정으로 바꿀까요?',
      '현재 편집 입력과 사용량, 플랜을 모두 초기화합니다. 필요한 내용은 먼저 복사하세요.',
      '초기화하고 전환', 'confirm-account-switch', begin, true);
    else begin();
  }
  const logoutNotice = '진행 중인 작업을 마무리한 후 로그아웃해 주세요.';
  function requestLogout() {
    if (!state.account) return;
    if (localDemo()) { logout(); return; }
    confirmAction('로그아웃할까요?', logoutNotice,
      '로그아웃', 'confirm-real-logout', async () => {
        try { await window.HWTAuth.signOut(false); navigate('editor'); notify('로그아웃했습니다.'); }
        catch (failure) { notify(failure.message, true); }
      }, true);
  }
  function logout() {
    confirmAction('이 탭의 체험을 끝낼까요?',
      '체험 계정, 사용량, 플랜 선택과 현재 편집기 입력을 모두 지웁니다. 필요한 내용은 먼저 복사하세요.',
      '체험 종료·초기화', 'confirm-logout', () => {
        resetWorkspace(); navigate('editor'); updateHeader();
        notify('이 탭의 체험 정보와 문서를 초기화했습니다.');
      }, true);
  }

  function socialLoginOptions(auth) {
    const group = node('fieldset', null, 'social-login');
    group.append(node('legend', 'SNS 로그인'));
    const pending = [];
    const popupLogin = {google: auth?.signInWithGoogle, apple: auth?.signInWithApple};
    for (const [provider, label, asset] of [['google','구글','google-button.svg'],['kakao','카카오','kakao-button.svg'],['apple','애플','apple-button.png'],['naver','네이버','naver-button.png']]) {
      const control = button(null, null, 'social-provider', {'data-provider':provider});
      control.append(node('img', null, 'social-artwork', {src:'/social/'+asset, alt:label+' 로그인'}));
      if (popupLogin[provider]) {
        control.addEventListener('click', async () => {
          control.disabled = true;
          try { await popupLogin[provider](); }
          catch (error) { notify(error.message || label+' 로그인을 완료하지 못했습니다.', true); }
          finally { control.disabled = false; }
        });
      } else if ((provider === 'kakao' || provider === 'naver') && auth?.supportsSocial?.(provider)) {
        control.addEventListener('click', () => {
          const url='/api/auth/'+provider+'/start';
          if(document.getElementById('source').value){
            window.open(url,'_blank','noopener');
            notify('원문을 보관하기 위해 새 탭에서 로그인합니다. 로그인 후 이 탭으로 돌아오세요.');
          }else location.href=url;
        });
      } else {
        control.disabled = true;
        pending.push(label);
        control.setAttribute('aria-describedby','social-pending');
      }
      group.append(control);
    }
    if (pending.length) group.append(node('small',pending.join('·')+' 로그인은 준비 중입니다.','portal-muted',{id:'social-pending'}));
    return group;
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
        node('li', '교정문은 복사해서 사용'),
        node('li', '사용량과 플랜을 한눈에')),
      node('small', '현재는 로컬 화면 체험입니다. 실제 인증 서버·계정 생성·외부 전송은 연결되어 있지 않습니다.'));
    const panel = card();
    add(panel, node('span', '계정 화면 미리보기', 'portal-pill'),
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
    const validateName = signup && watchDisplayName(fields.name);
    fields.email = inputField('이메일 형식 확인', 'demo-email', {type:'email', value:'demo@example.test', maxLength:120,
      help:'예시 주소를 사용해도 됩니다. 확인 메일은 발송하지 않습니다.'});
    fields.password = inputField('체험용 비밀번호', 'demo-password', {type:'password', revealable:true, placeholder:'8자 이상의 체험용 문자열',
      maxLength:128, attributes:{'aria-describedby':'password-note'}});
    add(form, fields.email.wrap, fields.password.wrap, node('small','이 값으로 실제 계정의 비밀번호를 확인하지 않습니다.','portal-field-help',{id:'password-note'}));
    const confirmation = signup && passwordConfirmation(fields.password.input, '체험용 비밀번호 확인', 'demo-confirm-password');
    if (signup) {
      const consent = node('input', null, '', {type:'checkbox',id:'demo-consent'});
      fields.consent = {input:consent};
      add(form, confirmation.wrap, add(node('label', null, 'portal-check', {for:'demo-consent'}), consent,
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
      if (signup && !validateName()) return fields.name.input.focus();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(fields.email,'이메일 형식을 확인해 주세요. 예: demo@example.test');
      if (Array.from(fields.password.input.value).length < 8) return fail(fields.password,'체험용 비밀번호를 8자 이상 입력해 주세요.');
      if (confirmation && !confirmation.validate(true)) return confirmation.input.focus();
      if (signup && !fields.consent.input.checked) return fail(fields.consent,'계정이 생성되지 않는 체험임을 확인해 주세요.');
      fields.password.input.value = '';
      if (signup) {
        confirmation.input.value = '';
        const name = fields.name.input.value.trim();
        form.replaceChildren(node('div','가입 화면 확인 완료','portal-success-title'),
          node('p','입력 형식을 확인했습니다. 실제 계정은 생성되지 않았고 비밀번호도 저장하지 않았습니다.','portal-muted'),
          button('체험 계정으로 계속', () => startDemo(email,name), 'portal-full', {id:'signup-continue'}));
        form.querySelector('button').focus();
      } else startDemo(email);
    });
    add(panel, form, socialLoginOptions(null), node('p','또는 계정 입력 없이 화면을 둘러보세요.','portal-divider-copy'),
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
  const signupNoticeUrl = '/notices/signup.html';
  const marketingNoticeUrl = '/notices/marketing.html';
  const marketingTitle = '마케팅 목적 개인정보 이용 동의';
  const emailSources = {naver:'네이버',kakao:'카카오','google.com':'구글'};
  const emailNotice = '회원 식별과 고객 문의 처리를 위해 SNS 이메일을 저장하고 관리자 회원 목록에 표시합니다. 동의 철회 또는 탈퇴 시 삭제하며, 거절해도 가입과 이용이 가능합니다.';
  function signupConsentFields(signup, saved={}, emailSource) {
    const box = node('fieldset',null,'signup-consents');
    box.append(signup ? node('legend','가입 안내 및 선택 동의') :
      add(node('legend','마케팅·광고 동의'),node('span','선택 사항','consent-kind')));
    function check(name, title, {required=false, href, parent=box}={}) {
      const input = node('input',null,'',{type:'checkbox',name});
      input.required = required;
      input.checked = saved[name] === true;
      const tag = signup && node('span',required ? '[필수] ' : '[선택] ','consent-kind');
      const label = add(node('label'),input,tag,node('span',title));
      const row = add(node('div',null,'consent-row'),label);
      if (href) row.append(node('a','전문 보기','',{href,target:'_blank',rel:'noopener noreferrer','aria-label':title+' 전문 보기 (새 탭)'}));
      parent.append(row);
      return input;
    }
    const age = signup && check('age_15_or_older','만 15세 이상입니다.',{required:true});
    const terms = signup && check('terms_agreed','서비스 이용약관 동의',{required:true,href:'/terms.html'});
    const privacy = signup && check('privacy_agreed','개인정보 수집 및 이용 동의',{href:signupNoticeUrl});
    const emailChoice = emailSource ? privacy : undefined;
    const marketing = check('marketing',marketingTitle,{href:marketingNoticeUrl});
    if (signup) {
      const advertising = check('advertising','광고성 정보 수신 동의',{href:'/notices/advertising.html'});
      const scope = node('small','선택하면 마케팅 목적 개인정보 이용에도 함께 동의하며, 이메일·문자·카카오톡·앱 푸시 수신이 모두 켜집니다. 마이페이지에서 채널별로 변경할 수 있습니다.',
        'portal-field-help',{id:'signup-advertising-scope'});
      advertising.setAttribute('aria-describedby',scope.id);
      box.append(scope);
      // Undo only the marketing choice linked to this opt-in.
      let linkedMarketing = false;
      advertising.addEventListener('change',()=>{
        if (advertising.checked) {
          linkedMarketing = !marketing.checked;
          marketing.checked = true;
        } else if (linkedMarketing) {
          marketing.checked = false;
          linkedMarketing = false;
        }
      });
      marketing.addEventListener('change',()=>{
        linkedMarketing = false;
        if (!marketing.checked) advertising.checked = false;
      });
      function validate(error) {
        if (age.checked && terms.checked) return true;
        const missing = age.checked ? terms : age;
        error.textContent = age.checked ? '서비스 이용약관에 동의해 주세요.' : '만 15세 이상인지 확인해 주세요.';
        missing.focus();
        return false;
      }
      const receipt = () => ({
        version:'2.2',age_15_or_older:age.checked,terms_agreed:terms.checked,
        privacy_agreed:privacy.checked,marketing:marketing.checked,advertising:advertising.checked
      });
      return {box,validate,receipt,emailChoice};
    }

    // Only the account settings screen manages individual delivery channels.
    const group = node('div',null,'consent-channels',{id:'advertising-channels',role:'group',
      'aria-labelledby':'channel-title','aria-describedby':'channel-guide'});
    group.append(add(node('div',null,'channel-header'),
      node('strong','광고성 정보 수신 동의','',{id:'channel-title'}),
      node('a','전문 보기','',{href:'/notices/advertising.html',target:'_blank',rel:'noopener noreferrer',
        'aria-label':'광고성 정보 수신 동의 전문 보기 (새 탭)'})));
    const guide = node('p',null,'channel-guide',{id:'channel-guide',role:'status'});
    group.append(guide);
    marketing.setAttribute('aria-controls',group.id);
    const channels = [
      check('email','이메일',{parent:group}),
      check('sms','문자(SMS)',{parent:group}),
      check('kakao','카카오톡',{parent:group}),
      check('app_push','앱 푸시',{parent:group})
    ];
    box.append(group);
    const hasChannel = () => channels.some(channel => channel.checked);
    function update() {
      guide.textContent = marketing.checked ? '채널을 켜면 해당 광고 수신에 동의하며 변경 사항은 바로 저장됩니다.' :
        '채널을 켜려면 먼저 마케팅 목적 개인정보 이용에 동의해 주세요.';
    }
    function restore(values) {
      for (const input of [marketing,...channels]) input.checked = values[input.name] === true;
      update();
    }
    box.addEventListener('change',event=>{
      if (!marketing.checked) {
        for (const channel of channels) channel.checked = false;
        if (event.target !== marketing) {
          event.stopImmediatePropagation();
          marketing.focus();
          notify('먼저 마케팅 목적 개인정보 이용에 동의해 주세요.',true);
        }
      }
      update();
    });
    update();
    const choices = () => ({
      version:'1.0',marketing:marketing.checked,advertising:hasChannel(),
      ...Object.fromEntries(channels.map(input => [input.name,input.checked]))
    });
    return {box,choices,restore};
  }

  async function cancelSocialSignup() {
    if (!auth.needsAcknowledgement) return;
    try {
      await auth.signOut(false);
      if (!realProfile()) location.replace('#login');
    } catch (failure) {
      renderRoute(false);
      notify(failure.message, true);
    }
  }

  function finishSocialSignup() {
    const panel = card('가입 안내 확인'), fields = signupConsentFields(true,{},emailSources[window.HWTAuth.pendingEmailProvider]);
    const form = node('form',null,'portal-form');
    form.noValidate = true;
    const error = node('p','','portal-form-error',{role:'alert'});
    add(form,fields.box,error,node('button','필수 안내 확인 후 계속','',{type:'submit'}),
      button('로그인으로 돌아가기',cancelSocialSignup,'secondary'));
    form.addEventListener('submit',async e=>{
      e.preventDefault();
      error.textContent = '';
      if (!fields.validate(error)) return;
      busyForm(form,true);
      try { await window.HWTAuth.finishSignup(fields.receipt(),fields.emailChoice?.checked); }
      catch (failure) { error.textContent=failure.message; busyForm(form,false); }
    });
    panel.append(form);portal.append(panel);
  }

  function recoveryLinks(view) {
    return add(node('nav',null,'auth-recovery-links',{'aria-label':'계정 찾기'}),
      view && link('로그인으로 돌아가기','login',''),
      view === 'id' ? link('아이디 1:1 문의','login?inquiry=id','') : link('아이디 찾기','login?find=id',''),
      !view && link('비밀번호 찾기','login?find=password',''));
  }

  function resetMailResult(panel,username,address,initial) {
    const title=node('h1','비밀번호 재설정 메일','portal-title',{tabindex:'-1'});
    const description=node('p','','recovery-description',{role:'status'});
    const status=node('p','','portal-form-error',{role:'alert'});
    const timer=node('span','','reset-mail-time',{role:'timer'});
    const resend=button('메일 재전송',send,'secondary',{id:'reset-resend'});
    const help=node('p','메일이 보이지 않으면 스팸함을 확인해 주세요.','recovery-help');
    panel.replaceChildren(resetIcon(true),title,description,
      add(node('div',null,'reset-mail-controls'),timer,resend),status,help,
      link('로그인으로 돌아가기','login','modal-primary'),link('1:1 문의하기','login?inquiry=password'));
    loginDialog.setAttribute('aria-label',title.textContent);
    title.focus();
    let interval;
    function display(result) {
      description.textContent=result.sent ?
        (auth.accountPreview ? '로컬 미리보기입니다. 실제 메일은 발송되지 않습니다.' :
          '가입 이메일로 재설정 링크를 보냈습니다. 메일에서 링크를 열어 새 비밀번호를 설정해 주세요.') :
        '이미 발송을 요청했습니다. 가입 이메일을 확인해 주세요.';
      const until=Date.now()+result.retry_after*1000;
      function tick(){
        if (!panel.isConnected || !loginDialog.open) {clearInterval(interval);return;}
        const left=Math.max(0,Math.ceil((until-Date.now())/1000));
        resend.disabled=left>0;
        timer.textContent=left ? '재전송까지 '+String(Math.floor(left/60)).padStart(2,'0')+':'+String(left%60).padStart(2,'0') : '다시 보낼 수 있습니다.';
        if(!left)clearInterval(interval);
      }
      clearInterval(interval);
      interval=setInterval(tick,500);
      tick();
    }
    async function send() {
      if (resend.disabled) return;
      resend.disabled=true;
      timer.textContent='발송 요청 중…';
      status.textContent='';
      try {
        const result=await auth.sendResetLink(username,address);
        if (!panel.isConnected || !loginDialog.open) return;
        if(!result.retry_after)throw new Error();
        display(result);
      } catch(err) {
        timer.textContent='';
        resend.disabled=false;
        status.textContent=err.status===429 ? err.message : '메일을 보내지 못했습니다. 잠시 후 다시 시도해 주세요.';
      }
    }
    display(initial);
    loginDialog.addEventListener('close',()=>clearInterval(interval),{once:true});
  }

  function resetIcon(verified) {
    return add(node('div',null,'reset-icon'),lineIcon(verified ?
      'M12 2L3 6v6q0 6 9 10 9-4 9-10V6Z M8 12l3 3 5-6' :
      'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3'));
  }

  function renderRecovery(view) {
    const lookup = view === 'id', password = view === 'password';
    const support = view === 'passwordInquiry';
    const title = lookup ? '아이디 찾기' : password ? '비밀번호 찾기' :
      support ? '비밀번호 재설정 문의' : '아이디 확인 문의';
    const description = lookup ? '계정에 등록한 이름과 이메일이 일치하면 아이디 일부를 보여 드려요.' :
      password ? '아이디와 가입 이메일을 입력하면 비밀번호 재설정 링크를 보내드립니다.' :
      '로그인 없이 1:1 문의를 남길 수 있어요. 담당자가 본인 확인 절차를 안내해 드립니다.';
    const panel = card();
    const heading = node('h1',title,'portal-title',{tabindex:'-1'});
    const form = node('form',null,'portal-form');
    form.noValidate = true;
    const name = lookup && inputField('이름','recovery-name',{maxLength:40,
      placeholder:'현재 계정에 등록된 이름',attributes:{required:''}});
    const id = (password || support) && inputField('아이디','recovery-id',{maxLength:20,
      placeholder:'아이디를 입력해 주세요.',attributes:{required:'',autocapitalize:'none',spellcheck:'false'}});
    const email = contactEmailField('recovery-email',password ? '가입 이메일' : lookup ? '이메일' : '답변받을 이메일');
    const message = !lookup && !password && node('textarea',null,'',{id:'inquiry-message',required:'',rows:3,
      maxlength:1000,'aria-describedby':'inquiry-help'});
    if (message) message.value = support ? '비밀번호 재설정을 위한 본인 확인을 요청합니다.' : '가입한 아이디 확인을 요청합니다.';
    const details = message && add(node('div',null,'portal-field'),
      node('label','문의 내용','',{for:message.id}),message,
      node('small','비밀번호나 인증번호는 적지 마세요.','portal-field-help',{id:'inquiry-help'}));
    const error = node('p','','portal-form-error',{role:'alert'});
    const submit = node('button',password ? '비밀번호 재설정 메일 받기' : lookup ? '아이디 확인하기' : '1:1 문의 접수하기','portal-full',{type:'submit'});
    add(form,name?.wrap,id?.wrap,email.wrap,details,error,submit);
    function checkReady() {
      if (password) submit.disabled = !auth.validId(id.input.value) || !email.input.value.trim() || !email.validate(false);
    }
    if (password) {
      panel.append(resetIcon(false));
      checkReady();
      form.addEventListener('input',checkReady);
    }
    else if (lookup) form.append(node('small','이메일을 등록하지 않으셨다면 아이디 1:1 문의를 이용해 주세요.','recovery-help'));
    else form.append(node('small','회신 이메일과 문의 내용, 입력한 아이디는 문의 처리에만 사용하고 처리 완료 시 삭제합니다.','recovery-help'));
    if (message && auth.accountPreview) form.append(node('small','로컬 테스트용이며 실제 고객센터로 전송되지 않아요.','inquiry-preview'));
    add(panel,heading,node('p',description,'recovery-description'),form,
      password && link('이메일을 사용할 수 없다면 1:1 문의하기','login?inquiry=password'),recoveryLinks(view));
    portal.append(add(node('div',null,'portal-auth-layout auth-recovery'),panel));
    loginDialog.setAttribute('aria-label',title);
    requestAnimationFrame(() => { if (heading.isConnected) heading.focus(); });
    form.addEventListener('input',()=>{ error.textContent=''; });
    form.addEventListener('submit',async event => {
      event.preventDefault();
      if (submit.disabled) return;
      error.textContent = '';
      if (name && !name.input.value.trim()) {
        error.textContent = '가입할 때 입력한 이름을 적어 주세요.';
        return name.input.focus();
      }
      const username = id ? id.input.value.trim() : '';
      if (id && !auth.validId(username)) {
        error.textContent = '가입할 때 사용한 아이디를 확인해 주세요.';
        return id.input.focus();
      }
      if (!email.validate()) return email.input.focus();
      if (message && !message.value.trim()) {
        error.textContent = '문의 내용을 입력해 주세요.';
        return message.focus();
      }
      busyForm(form,true);
      if (message) message.disabled = true;
      try {
        if (password) {
          try {
            const address = email.input.value.trim();
            submit.textContent='발송 요청 중…';
            const result = await auth.sendResetLink(username,address);
            if (!panel.isConnected || !loginDialog.open) return;
            if (!result.retry_after) {
              error.textContent='아이디와 가입 이메일이 일치하지 않거나 이메일 연결이 필요합니다. 기존 회원은 마이페이지에서 이메일을 연결하거나 1:1 문의를 이용해 주세요.';
              return;
            }
            resetMailResult(panel,username,address,result);
          } catch (err) {
            error.textContent=err.status===429 ? err.message : '메일을 보내지 못했습니다. 잠시 후 다시 시도해 주세요.';
          } finally {
            submit.textContent='비밀번호 재설정 메일 받기';
          }
          return;
        }
        const result = lookup ? await auth.findUsername(name.input.value,email.input.value) :
          await auth.submitAccountInquiry(support ? 'password_reset' : 'find_id',email.input.value,username,message.value);
        if (!panel.isConnected) return;
        if (lookup && !result) {
          error.textContent = '아이디를 확인할 수 없어요. 등록한 이름과 이메일을 확인해 주세요. SNS로 가입했다면 해당 SNS로 로그인해 주세요.';
          return;
        }
        const done = node('h1',lookup ? '아이디를 찾았어요' : '1:1 문의를 접수했어요','portal-title',{tabindex:'-1'});
        const detail = lookup ? '개인정보 보호를 위해 아이디 앞부분만 표시합니다.' :
          auth.accountPreview ? '로컬 테스트 접수입니다. 실제 문의나 비밀번호 변경은 이루어지지 않아요.' :
          '담당자가 입력하신 이메일로 본인 확인 절차를 안내해 드립니다.';
        const resultBox = add(node('div',null,'recovery-result'),
          node('span',lookup ? '가입 아이디' : '접수 번호'),node('strong',result));
        panel.replaceChildren(add(node('div',null,'recovery-done'),lineIcon('M4 12l5 5L20 6')),done,resultBox,
          node('p',detail,'recovery-description'),link('로그인으로 돌아가기','login','modal-primary'));
        if (lookup) panel.append(link('아이디 1:1 문의','login?inquiry=id'));
        loginDialog.setAttribute('aria-label',done.textContent);
        done.focus();
      } catch (failure) {
        error.textContent = failure.status === 429 ? failure.message : '요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.';
      } finally {
        if (form.isConnected) {
          busyForm(form,false);
          if (message) message.disabled = false;
        }
      }
    });
  }

  function renderRealAuth(signup) {
    if (!window.HWTAuth.ready) { portal.append(empty('로그인 상태를 확인하고 있습니다.', '잠시만 기다려 주세요.')); return; }
    if (realProfile()) {
      // A social callback may start on a new page with no previous editor route.
      location.replace(realProfile().must_change_password ? '#account' : '#editor');
      return;
    }
    if (window.HWTAuth.needsAcknowledgement) { finishSocialSignup(); return; }
    if (!signup && auth.accountRecovery) {
      const params = new URLSearchParams(location.hash.split('?')[1]);
      const kind = params.get('find');
      if (params.has('reset') || kind === 'reset') {
        history.replaceState(history.state,'',location.pathname + location.search + '#login?find=password');
        return renderRecovery('password');
      }
      if (params.get('inquiry') === 'id') return renderRecovery('inquiry');
      if (params.get('inquiry') === 'password') return renderRecovery('passwordInquiry');
      if (kind === 'id' || kind === 'password') return renderRecovery(kind);
    }
    const layout = node('div', null, 'portal-auth-layout');
    const panel = card();
    const tabs = add(node('div', null, 'portal-auth-tabs'), link('로그인','login'), link('회원가입','signup'));
    tabs.children[signup ? 1 : 0].setAttribute('aria-current','page'); panel.append(tabs);
    const form = node('form', null, 'portal-form'); form.noValidate = true;
    const fields = {};
    if (signup) {
      fields.name = inputField('이름', 'auth-name', {placeholder:'이름 입력', maxLength:40,
        attributes:{autocomplete:'name'}});
      form.append(fields.name.wrap);
    }
    const validateName = signup && watchDisplayName(fields.name);
    fields.id = inputField('아이디', 'auth-id', {maxLength:20, placeholder: signup ? '영문 소문자, 4~20자' : '',
      help: signup ? '영문 소문자, 숫자, 밑줄(_)을 사용해 4~20자로 입력해 주세요.' : '',
      attributes:{autocomplete:'username', autocapitalize:'none', spellcheck:'false'}});
    fields.password = inputField('비밀번호', 'auth-password', {type:'password', revealable:signup, maxLength:128,
      placeholder: signup ? '8자 이상' : '', attributes:{autocomplete: signup ? 'new-password' : 'current-password'}});
    const validatePassword = signup && watchSignupPassword(fields.password);
    const idStatus = signup && watchSignupAvailability(fields.id);
    const availability = auth.accountRecovery && idStatus;
    const email = availability && contactEmailField('auth-email');
    const emailAvailability = email && watchSignupAvailability(email,fields.name.input);
    if (email) email.wrap.append(node('small','계정 복구에 사용할 이메일을 직접 입력해 주세요.','portal-field-help'));
    add(form, fields.id.wrap, email?.wrap, fields.password.wrap);
    const confirmation = signup && passwordConfirmation(fields.password.input, '비밀번호 확인', 'auth-confirm-password', 'new-password');
    if (confirmation) form.append(confirmation.wrap);
    const consent = signup && signupConsentFields(true);
    if (consent) form.append(consent.box);
    const error = node('p', window.HWTAuth.error || '', 'portal-form-error', {id:'auth-error', role:'alert'});
    const submit = node('button', signup ? '동의하고 가입하기' : '로그인', 'portal-full', {type:'submit', id:'auth-submit'});
    const notice = signup && add(node('p', null, 'signup-privacy-note'),
      node('a', '개인정보 수집 및 이용 안내', '', {href:signupNoticeUrl, target:'_blank', rel:'noopener noreferrer', title:'새 탭에서 열기'}),
      '를 확인해주세요.');
    add(form, error, notice, submit);
    const fail = (field, message) => {
      error.textContent = message;
      if (field) { field.input.setAttribute('aria-invalid','true'); field.input.setAttribute('aria-describedby','auth-error'); field.input.focus(); }
    };
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submit.disabled) return;
      error.textContent = '';
      Object.values(fields).forEach(field => {
        if (field !== fields.id || !idStatus) field.input.removeAttribute('aria-invalid');
      });
      const passwordValid = !signup || validatePassword();
      const loginId = fields.id.input.value.trim().toLowerCase();
      const password = fields.password.input.value;
      const name = signup ? fields.name.input.value.trim() : '';
      if (signup && !validateName()) return fields.name.input.focus();
      if (signup && idStatus.hasSpaceError()) return fields.id.input.focus();
      if (availability && !auth.validId(loginId)) {
        await availability.check();
        return fields.id.input.focus();
      }
      if (availability?.taken) return fields.id.input.focus();
      if (!loginId) return fail(fields.id, '아이디를 입력해 주세요.');
      if (signup && !window.HWTAuth.validId(loginId)) return fail(fields.id, '아이디는 영문 소문자로 시작하는 4~20자의 영문 소문자·숫자·밑줄(_)이어야 합니다.');
      if (emailAvailability?.taken) return email.input.focus();
      if (email && !email.validate()) return email.input.focus();
      if (!passwordValid) return fields.password.input.focus();
      if (!password) return fail(fields.password, '비밀번호를 입력해 주세요.');
      if (confirmation && !confirmation.validate(true)) return confirmation.input.focus();
      if (consent && !consent.validate(error)) return;
      busyForm(form, true);
      if (availability) {
        const [idOK,emailOK] = await Promise.all([availability.check(),emailAvailability.check()]);
        if (!idOK || !emailOK) {
          busyForm(form,false);
          return (idOK ? email : fields.id).input.focus();
        }
      }
      if (!form.isConnected) return;
      try {
        if (signup) await window.HWTAuth.signUp(name, loginId, password, consent.receipt(),email?.input?.value);
        else await window.HWTAuth.signIn(loginId,password);
        notify(signup ? '가입했습니다. 환영합니다!' : '로그인했습니다.');
      } catch (failure) {
        busyForm(form, false);
        if (availability && failure.code === 'auth/email-already-in-use') {
          availability.conflict();
          fields.id.input.focus();
        } else if (emailAvailability && failure.code === 'signup/contact-in-use') {
          emailAvailability.conflict();
          email.input.focus();
        } else fail(null, failure.message);
      } finally {
        fields.password.input.value = ''; if (confirmation) confirmation.input.value = '';
      }
    });
    panel.append(form);
    if (!signup && auth.accountRecovery) panel.append(recoveryLinks());
    panel.append(socialLoginOptions(window.HWTAuth));
    layout.append(panel);
    portal.append(layout);
  }
  // Keep account navigation inside the dialog. The page underneath owns its draft.
  const accountIcons = {
    general:'M10 3h4l.6 2.4 2 .9 2.3-1.1 2 3.5-1.9 1.7v3.2l1.9 1.7-2 3.5-2.3-1.1-2 .9L14 21h-4l-.6-2.4-2-.9-2.3 1.1-2-3.5L5 13.6v-3.2L3.1 8.7l2-3.5 2.3 1.1 2-.9ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
    plan:'M12 2 3 7l9 5 9-5ZM3 12l9 5 9-5M3 17l9 5 9-5',
    billing:'M5 5h14q3 0 3 3v8q0 3-3 3H5q-3 0-3-3V8q0-3 3-3ZM2 10h20M6 15h4',
    marketing:'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4',
    privacy:'M12 2 4 5v6q0 7 8 11 8-4 8-11V5ZM8 12l3 3 5-6',
    security:'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21v-2a8 6 0 0 1 16 0v2',
    support:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM9 9a3 3 0 1 1 4 3q-1 .5-1 2M12 17h.01',
    back:'M20 12H4m7-7-7 7 7 7', close:'M6 6l12 12M18 6 6 18', chevron:'m9 6 6 6-6 6'
  };
  const accountSections = {general:'일반',plan:'구독',billing:'결제',marketing:'알림',
    privacy:'개인정보',security:'계정',support:'고객센터'};
  const accountDetails = {usage:'사용량',faq:'자주 묻는 질문',inquiry:'1:1 문의',tickets:'문의 내역'};
  const accountDeletionNotice = '탈퇴 시 계정, 사용량, 계정에 연결된 피드백 통계를 삭제하고 남은 횟수권은 소멸됩니다. 미처리 문의의 제목, 내용, 회신 이메일은 답변을 위해 처리 완료 시까지 보관합니다. 처리된 문의는 접수 번호, 유형, 상태와 일시만 남습니다. 동의·철회 이력은 유지합니다.';
  const narrowAccount = window.matchMedia?.('(max-width: 700px)');
  let accountView = null, pageHash = '', accountTrigger = null;
  document.addEventListener('click',event=>{
    if (!event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      accountTrigger = event.target.closest('a[href="#account"],a[href="#account?marketing"]');
    }
  });
  function accountRow(title, value, description) {
    const text = add(node('div'),node('strong',title),description && node('p',description));
    return add(node('div',null,'account-row'),text,typeof value === 'string' ? node('span',value,'account-value') : value);
  }
  function accountJump(title, action, subtitle) {
    const control = typeof action === 'string' ? link(null,action,'account-jump') : button(null,action,'account-jump');
    return add(control,add(node('span'),node('strong',title),subtitle && node('small',subtitle)),lineIcon(accountIcons.chevron));
  }
  function accountPopup(profile, entry) {
    const {dialog, trail} = accountView;
    const demo = !profile;
    const title = node('h2',null,'',{id:'account-title'});
    const close = add(button(null,()=>dialog.close(),'account-icon',{'aria-label':'팝업 닫기',autofocus:''}),lineIcon(accountIcons.close));
    const back = add(button(null,()=>{
      if (trail.length) trail.pop();
      show(true);
    },'account-icon',{'aria-label':'이전 화면'}),lineIcon(accountIcons.back));
    const header = add(node('div',null,'account-head'),back,title,close);
    const nav = node('nav',null,'account-nav',{'aria-label':'마이페이지 메뉴'});
    const content = node('div',null,'account-content');
    const body = add(node('div',null,'account-workspace'),nav,content);
    dialog.replaceChildren(header,body,live);
    const labels = {}, panels = {};
    const usage = !demo && memberApi('/api/usage').then(data=>
      Number.isFinite(data?.review_count) && Number.isFinite(data?.chars) ? data : null
    ).catch(()=>null);
    const planName = profile?.plan_name || plans[profile?.plan_code || state.plan]?.name || profile?.plan_code || '확인 중';
    const load = {
      plan: panel => {
        if (demo) panel.append(accountRow('체험 플랜',planName),accountJump('플랜 관리','billing'));
        else paymentAccount(panel,false);
        panel.append(accountJump(demo ? '이 탭의 사용량' : '이번 달 사용량',()=>go('usage')));
      },
      billing: panel => {
        if (demo) panel.append(node('p','체험 모드에서는 실제 결제가 진행되지 않습니다.'),accountJump('체험 플랜 관리','billing'));
        else {
          if (auth.paymentMode === 'off') panel.append(node('p','결제 준비 중'));
          else {
            if (auth.paymentMode === 'test') panel.append(node('span','테스트 결제','portal-pill'));
            const history = card();
            panel.append(history);
            paymentHistory(history);
          }
          panel.append(policyLink('결제 및 환불 정책','/payment-refund.html'),accountJump('결제 관련 문의',()=>go('inquiry')));
        }
      },
      privacy: panel => {
        const current = realProfile();
        const choice = current?.social_email;
        if (choice) {
          const label = emailSources[current.sign_in_provider]+' 이메일';
          const control = accountJump(label,()=>socialEmailDialog(realProfile(),control),
            choice.agreed ? '동의 철회' : choice.available ? '수집·이용 동의 설정' : 'SNS에서 이메일을 제공하지 않았습니다.');
          panel.append(control);
        }
        panel.append(sectionLabel('개인정보 관리'),policyLink('개인정보 처리방침','/privacy-policy.html'),
          policyLink('서비스 이용약관','/terms.html'),policyLink('개인정보 수집 및 이용 안내',signupNoticeUrl));
      },
      usage: panel => {
        panel.append(sectionLabel('이 탭의 사용량'),accountRow('교정 완료',number(state.reviewCount)+'회'),
          accountRow('분석한 글자 수',number(state.characters)+'자'),accountRow('교정 제안',number(state.suggestions)+'개'));
        if (!demo) {
          const month = node('div');
          panel.append(sectionLabel('이번 달 계정 사용량'),month);
          usage.then(data=>{
            if (data) {
              month.append(accountRow('분석 완료',number(data.review_count)+'회'),accountRow('분석한 글자 수',number(data.chars)+'자'));
              if (Number.isInteger(data.review_credits)) month.append(sectionLabel('AI 교정 횟수권'),
                accountRow('사용 가능',number(data.review_credits)+'회'),accountRow('이번 달 사용',number(data.credit_reviews || 0)+'회'));
            }
            else month.append(node('p','이달의 사용량을 불러오지 못했습니다.'));
          });
        }
        panel.append(accountJump('최근 교정 내역','usage'));
      },
      support: panel => {
        panel.append(accountJump('자주 묻는 질문',()=>go('faq'),'문서 교정과 서비스 이용 안내'));
        if (!demo) panel.append(accountJump('1:1 문의',()=>go('inquiry')),accountJump('문의 내역',()=>go('tickets')));
        panel.append(sectionLabel('서비스 정책'),policyLink('서비스 이용약관','/terms.html'),policyLink('개인정보 처리방침','/privacy-policy.html'));
      },
      faq: panel=>panel.append(questionsList())
    };
    function sectionLabel(label) {return node('h3',label,'account-section');}
    function show(moveFocus=false) {
      const mobile = !!narrowAccount?.matches;
      const key = trail.at(-1) || (mobile ? 'menu' : 'general');
      const menu = key === 'menu';
      nav.hidden = mobile && !menu;
      content.hidden = menu;
      back.hidden = !trail.length;
      title.textContent = menu ? '마이페이지' : !mobile && key==='general' ? '설정' : accountSections[key] || accountDetails[key];
      const active = [...trail].reverse().find(k=>labels[k]) || (!menu && 'general');
      for (const [name,label] of Object.entries(labels)) {
        if (name === active) label.setAttribute('aria-current','page');
        else label.removeAttribute('aria-current');
      }
      for (const [name,panel] of Object.entries(panels)) panel.hidden = name !== key;
      if (key !== 'security') {
        const form = panels.security.querySelector('form');
        if (form && !form.hidden) {
          form.reset();
          if (!profile?.must_change_password) form.hidden = true;
          panels.security.querySelector('.account-password')?.setAttribute('aria-expanded','false');
          form.querySelector('.portal-form-error').textContent = '';
        }
      }
      if (key==='tickets' && !demo && !load[key]) openSupport(key);
      else if (load[key]) { load[key](panels[key]); delete load[key]; }
      content.scrollTop = 0;
      if (moveFocus) {
        if (menu) labels.general.focus();
        else panels[key].focus({preventScroll:true});
      }
    }
    function go(key) {
      if (key === trail.at(-1) || (!trail.length && key==='general' && !narrowAccount?.matches)) return;
      if (!narrowAccount?.matches && key==='general') trail.length=0;
      else {
        const earlier = trail.indexOf(key);
        if (earlier !== -1) trail.splice(earlier);
        trail.push(key);
      }
      show(true);
    }
    for (const [key,label] of Object.entries({...accountSections,...accountDetails})) {
      const panel = node('section',null,'account-panel',{id:'account-'+key,'aria-label':label,tabindex:'-1'});
      panels[key] = panel;
      content.append(panel);
      if (accountSections[key]) {
        const tab = add(button(null,()=>go(key),'account-tab',{id:'account-tab-'+key,'aria-controls':panel.id}),
          lineIcon(accountIcons[key]),node('span',label),lineIcon(accountIcons.chevron));
        labels[key]=tab;
        nav.append(tab);
      }
    }
    function openSupport(key,receipt) {
      const target = panels[key];
      target.replaceChildren();
      showPage(root=>supportPage(root,{key,receipt,done:created=>{
        if (!target.isConnected) return;
        target.replaceChildren();
        load[key]=()=>openSupport(key);
        load.tickets=()=>openSupport('tickets',created);
        go('tickets');
      }}),true,target);
    }
    if (!demo) load.inquiry=()=>openSupport('inquiry');
    if (entry || profile?.must_change_password) trail.splice(0,trail.length,profile?.must_change_password ? 'security' : entry);
    accountView.resize = show;
    const general = panels.general;
    const name = state.account.name || '회원';
    const provider = demo ? '로컬 체험' : profile.username ? '아이디·비밀번호' :
      ({'google.com':'Google','apple.com':'Apple',kakao:'카카오',naver:'네이버'}[profile.sign_in_provider] || '이메일');
    const identity = add(node('div',null,'account-identity'),
      node('span',Array.from(name)[0] || 'F','portal-avatar',{'aria-hidden':'true'}),
      add(node('div'),node('strong',name,'',{id:'account-name'}),
        node('p',profile?.username ? '아이디 '+profile.username : (state.account.email || provider+' 계정'),'',{id:'account-email'})));
    const profileRow = add(node('div',null,'account-overview'),identity);
    if (profile?.role==='admin') identity.append(node('span','관리자','portal-pill'));
    general.append(node('h3','일반','account-general-title'),profileRow,accountRow('로그인 방식',provider));
    if (canManageRecovery(profile)) {
      general.append(accountRow('계정 복구 이메일',
        button(profile.reset_email_linked===false ? '이메일 연결' : profile.has_recovery_email ? '이메일 변경' : '이메일 등록', recoveryEmailDialog, 'secondary'),
        profile.reset_email_linked===false ? '인증 후 비밀번호 재설정 메일을 받을 수 있습니다.' : profile.has_recovery_email ? '등록 완료' : '미등록'));
    }
    const joined = profile?.created_at || auth.user?.metadata?.creationTime;
    if (joined && Number.isFinite(Date.parse(joined))) general.append(accountRow('가입일',
      new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(joined))));
    const usageSummary = node('small',demo ? '이 탭에서 교정 '+number(state.reviewCount)+'회' : '불러오는 중…');
    if (!demo) usage.then(data=>{
      usageSummary.textContent = data ? '분석 '+number(data.review_count)+'회 · '+number(data.chars)+'자' : '사용량 상세 보기';
    });
    const usageJump = accountJump(demo ? '이 탭의 사용량' : '이번 달 사용량',()=>go('usage'));
    usageJump.querySelector('span').append(usageSummary);
    const currentName = node('span',planName,'account-value');
    if(usage)usage.then(value=>{if(value?.plan_name)currentName.textContent=value.plan_name;});
    general.append(sectionLabel('서비스 이용 정보'),accountRow('현재 요금제',button('구독 관리',()=>go('plan'),'secondary'),currentName),
      usageJump,accountJump('고객센터',()=>go('support'),'자주 묻는 질문 및 1:1 문의'));
    if (demo) {
      panels.marketing.append(node('p','체험 계정에서는 알림 수신 설정을 저장하지 않습니다.'));
      panels.security.append(accountRow('체험 계정',state.account.email),button('체험 종료·초기화',logout,'portal-danger-quiet',{id:'logout-session'}));
    } else populateMemberSettings(profile,panels,profileRow,name,provider);
    show();
  }
  narrowAccount?.addEventListener('change',()=>accountView?.resize(true));
  function canManageRecovery(profile) {
    return auth.accountRecovery && !auth.accountPreview && profile?.username &&
      profile.role !== 'admin' && !profile.must_change_password;
  }
  function recoveryEmailDialog() {
    openModal('계정 복구 이메일', '이메일로 받은 링크에서 인증한 뒤 기존 아이디로 다시 로그인해 주세요. 인증 전에는 기존 이메일이 유지됩니다.', (body,dialog)=>{
      const email = contactEmailField('account-recovery-email');
      const password = inputField('현재 비밀번호','recovery-current-password',
        {type:'password',autocomplete:'current-password',revealable:true,maxLength:128});
      const error = node('p','','portal-form-error',{role:'alert'});
      const submit = node('button','저장','',{type:'submit'});
      const form = add(node('form',null,'portal-form'),email.wrap,password.wrap,error,submit);
      form.noValidate = true;
      body.append(form);
      form.addEventListener('submit',async event=>{
        event.preventDefault();
        if (submit.disabled) return;
        if (!email.validate()) return email.input.focus();
        if (!password.input.value) {
          error.textContent = '현재 비밀번호를 입력해 주세요.';
          return password.input.focus();
        }
        error.textContent = '';
        busyForm(form,true);
        try {
          const result=await auth.saveRecoveryEmail(email.input.value,password.input.value);
          dialog.close();
          notify(result?.verificationSent ? '인증 메일을 보냈습니다. 링크 확인 후 다시 로그인해 주세요.' : '계정 복구 이메일을 저장했습니다.');
        } catch (failure) {
          error.textContent = failure.message;
          busyForm(form,false);
        } finally { password.input.value = ''; }
      });
    });
  }
  function issueRecoveryCode(profile) {
    openModal('일회용 복구 코드','코드를 다시 발급하거나 계정 복구 이메일을 변경하면 이전 코드를 쓸 수 없습니다.',(body,dialog)=>{
      const password = inputField('현재 비밀번호','issue-recovery-password',
        {type:'password',autocomplete:'current-password',maxLength:128,attributes:{required:''}});
      const warning = node('p','','portal-form-error',{role:'alert'});
      const submit = node('button','코드 발급','',{type:'submit'});
      const form = add(node('form',null,'portal-form'),password.wrap,warning,submit);
      body.append(form);
      const active = () => dialog.open && auth.user?.uid === profile.uid;
      form.addEventListener('submit',async event=>{
        event.preventDefault();
        if (submit.disabled || !active()) return;
        warning.textContent = '';
        busyForm(form,true);
        try {
          await auth.reauthenticate(password.input.value);
          if (!active()) return;
          const result = await auth.api('/api/account/recovery-code',{});
          if (!active()) return;
          if (!result.code) throw new Error();
          const output = node('code',result.code,'recovery-secret');
          form.replaceChildren(node('p','이 코드는 한 번만 표시됩니다. 안전한 곳에 보관하세요.'),output);
          dialog.addEventListener('close',()=>output.remove(),{once:true});
        } catch {
          warning.textContent = '발급하지 못했습니다. 현재 비밀번호를 확인해 주세요.';
          busyForm(form,false);
        } finally { password.input.value = ''; }
      });
    });
  }
  function populateMemberSettings(profile,panels,profileRow,name,provider) {
    if (profile.must_change_password) {
      panels.security.append(node('p','관리자가 발급한 임시 비밀번호로 로그인했습니다. 아래에서 새 비밀번호로 바꿔 주세요.','account-warning',
        {id:'must-change-notice',role:'alert'}));
    }
    const rename = button('이름 변경', () => {
        openModal('표시 이름 변경', '화면에 보이는 이름을 바꿉니다.', (body, dialog) => {
          const field = inputField('이름', 'rename-account', {value:name, maxLength:40});
          const validateName = watchDisplayName(field);
          const form = add(node('form', null, 'portal-form'), field.wrap);
          const error = node('p', '', 'portal-form-error', {role:'alert'});
          field.input.addEventListener('input', () => { error.textContent = ''; });
          add(form, error, node('button', '저장', '', {type:'submit'}));
          form.addEventListener('submit', async event => {
            event.preventDefault();
            if (field.input.disabled) return;
            error.textContent = '';
            if (!validateName()) return field.input.focus();
            const value = field.input.value.trim();
            busyForm(form, true);
            try { await window.HWTAuth.updateName(value); dialog.close(); notify('이름을 변경했습니다.'); }
            catch (failure) { busyForm(form, false); error.textContent = failure.message; }
          });
          body.append(form);
        });
      }, 'secondary', {id:'rename-account-open','aria-label':'이름 변경',title:'이름 변경'});
    profileRow.append(rename);
    if (profile.username) {
      const box = card('로그인 방식',provider);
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
          if (profile.must_change_password && canReview()) navigate('editor');
          notify('비밀번호를 변경했습니다.');
        } catch (failure) {
          busyForm(form, false); fail(null, failure.message);
        } finally {
          current.input.value = ''; next.input.value = ''; again.input.value = '';
        }
      });
      panels.security.append(box);
      if (!profile.must_change_password) {
        form.hidden = true;
        const toggle = button('비밀번호 변경',()=>{
          form.hidden = !form.hidden;
          toggle.setAttribute('aria-expanded',String(!form.hidden));
          if (form.hidden) { form.reset(); error.textContent = ''; }
          else current.input.focus();
        },'secondary account-password',{'aria-controls':form.id,'aria-expanded':'false'});
        toggle.append(lineIcon(accountIcons.chevron));
        box.append(toggle);
      }
      box.append(form);
      if (canManageRecovery(profile) && profile.has_recovery_email && profile.reset_email_linked===undefined) {
        const recovery = card('계정 복구','비밀번호를 잊었을 때 사용할 일회용 코드입니다.');
        recovery.append(add(node('div',null,'portal-actions'),
          button('복구 코드 발급',()=>issueRecoveryCode(profile),'secondary',{id:'issue-recovery'})));
        panels.security.append(recovery);
      }
    } else {
      panels.security.append(card('연결된 계정',provider+' 계정으로 로그인했어요. 비밀번호는 '+provider+'에서 변경할 수 있어요.'));
    }
    const preferences = signupConsentFields(false,profile.marketing_choices || {});
    let confirmed = preferences.choices(), pending, saving = false;
    const consentTitle = marketingTitle+' (선택)';
    const consentControl = accountJump(consentTitle,()=>{
      const agreed = confirmed.marketing;
      openModal(consentTitle,'동의하지 않아도 가입과 서비스 이용이 가능합니다.',(content,dialog)=>{
        const error = node('p','','portal-form-error',{role:'alert'});
        async function changeConsent() {
          if (saving || realProfile()?.uid !== profile.uid) return;
          busyForm(content,true);
          preferences.restore(agreed ? {marketing:false} : {...preferences.choices(),marketing:true});
          const failure = await savePreferences('마케팅 동의 설정을 저장했습니다.');
          if (failure && dialog.open) {
            error.textContent = failure;
            busyForm(content,false);
          } else if (failure) notify(failure,true);
          else dialog.close();
        }
        content.append(
          add(node('p'),node('strong','수집 항목'),node('span',' · 선택한 채널의 이메일 주소, 휴대전화번호, 카카오톡 채널 친구·수신 상태 등')),
          add(node('p'),node('strong','이용 목적'),node('span',' · FactAI 상품, 할인 및 이벤트 안내')),
          add(node('p'),node('strong','보유 기간'),node('span',' · 동의 철회 또는 회원 탈퇴 중 먼저 발생하는 시점까지')),
          node('a','상세보기','',{href:marketingNoticeUrl,target:'_blank',rel:'noopener noreferrer','aria-label':marketingTitle+' 상세보기 (새 탭)'}),
          node('p',agreed ? '동의를 철회하면 모든 채널의 광고 수신도 꺼집니다.' :
            '광고 수신 채널은 마이페이지의 알림에서 별도로 선택할 수 있습니다.','portal-muted'),
          error,actions(button(agreed?'취소':'동의하지 않음',()=>dialog.close()),
            button(agreed?'동의 철회':'동의하고 저장',changeConsent,'primary')));
      });
    },'미동의 · 상세보기');
    function updateConsentControl() {
      consentControl.disabled = saving;
      consentControl.querySelector('small').textContent = saving ? '저장 중…' :
        confirmed.marketing ? '동의함 · 상세보기' : '미동의 · 상세보기';
    }
    updateConsentControl();
    panels.privacy.append(consentControl);
    async function savePreferences(message) {
      pending = preferences.choices();
      if (saving) return;
      saving = true;
      updateConsentControl();
      preferences.box.setAttribute('aria-busy','true');
      try {
        // Serialize writes so an older response cannot overwrite a newer toggle.
        while (pending && realProfile()?.uid === profile.uid) {
          const next = pending;
          pending = null;
          confirmed = await memberApi('/api/account/marketing',next,'PUT');
          if (realProfile()?.uid !== profile.uid) return;
          realProfile().marketing_choices = confirmed;
        }
        if (profile.uid === realProfile()?.uid && preferences.box.isConnected) {
          notify(message);
        }
      } catch (error) {
        pending = null;
        if (profile.uid === realProfile()?.uid) {
          preferences.restore(confirmed);
          return '마케팅·광고 동의 설정을 저장하지 못했습니다. '+error.message;
        }
      } finally {
        saving = false;
        updateConsentControl();
        preferences.box.removeAttribute('aria-busy');
      }
    }
    preferences.box.addEventListener('change',async()=>{
      const failure = await savePreferences('수신 설정을 저장했습니다.');
      if (failure) notify(failure,true);
    });
    panels.marketing.append(add(card(),preferences.box));
    add(panels.security, add(card('로그아웃',logoutNotice),
      actions(button('로그아웃', requestLogout, 'secondary', {id:'logout-session'}))));
    panels.security.append(add(card('계정 삭제',accountDeletionNotice),
      actions(button('회원 탈퇴',()=>leaveAccount(profile.uid),'portal-danger-quiet'))));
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
    portal.append(heading('A CLEAR VIEW OF YOUR WORK','이 탭의 사용량',
      '이 탭에서 완료한 분석을 집계합니다. 원문은 사용량 목록에 남기지 않습니다.',link('편집실로 이동','editor','portal-button-link secondary')));
    portal.append(banner('이 탭에서 완료된 기본 교정 횟수입니다. 계정 전체의 사용량과 다를 수 있습니다.'));
    if(realProfile())portal.append(link('이번 달 계정 사용량 보기','usage?account'));
    const stats=node('div',null,'portal-stats');
    add(stats,stat('교정 완료',number(count)+'회','선택 적용 요청은 중복 집계하지 않음','usage-count'),
      stat('분석한 글자 수',number(state.characters)+'자','공백을 포함한 글자 수','usage-characters'),
      stat('받아본 교정 제안',number(state.suggestions)+'개','문체와 띄어쓰기 제안','usage-suggestions'));
    portal.append(stats);
    const quota=card('플랜 한도 표시 미리보기');
    add(quota,add(node('div',null,'portal-row-between'),node('strong',plan.name,'',{id:'current-plan-name'}),
      node('span',number(count)+' / '+number(total)+'회 · 설계 예시','portal-muted')));
    const progress=node('progress',null,'portal-progress',{max:String(total),value:String(Math.min(count,total)),'aria-label':'설계 예시 한도 대비 현재 탭 분석 횟수'});
    add(quota,progress,node('p','이 탭의 누적 횟수를 예시 한도에 대입한 표시입니다. 새로고침하면 초기화되고 실제 편집은 이 표시로 제한되지 않습니다.','portal-muted'),link('플랜 비교하기','pricing'));
    if (localDemo()) portal.append(quota);
    const recent=card('최근 교정 내역','최근 12건을 표시합니다. 날짜는 한국 시간 기준입니다.');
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

  function accountEntry() {
    if (realAuth()) { navigate('login'); return; }
    if (!localDemo()) { renderUnavailable('계정'); return; }
    portal.append(empty('아직 체험 계정을 시작하지 않았어요.','로그인 서버 연결 없이 계정 화면을 둘러볼 수 있습니다. 현재 편집 중인 문서는 그대로 유지됩니다.',
      actions(link('로그인 화면 체험','login','portal-button-link'),button('입력 없이 체험 시작',()=>startDemo(),'secondary',{id:'start-demo'}))));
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
        if (dialog?.open && dialog !== accountView?.dialog) dialog.append(node('p',e.message,'action-error',{role:'alert'}));
        else notify(e.message,true);
      } finally { b.disabled = false; }
    },style);
    return b;
  }
  function showPage(render, requireMember=true, target=portal) {
    const root = node('div',null,'member-page');
    target.append(root);
    if (requireMember && !realProfile()) {
      root.append(empty('로그인 후 이용할 수 있어요.', '로그인하면 직접 글을 쓰거나 파일을 열어 교정할 수 있습니다.',link('로그인','login')));
      return;
    }
    const busy = node('p','불러오는 중…','portal-muted portal-wait',{role:'status'});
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
      add(card('다시 연결하려면','네트워크 상태를 확인한 뒤 연결을 다시 확인하세요. 현재 입력은 유지한 채 재시도합니다.'),
        status,actions(retry,link('편집실로 돌아가기','editor','portal-button-link'),link('도움말','help'))));
  }

  let paymentNoticeVersion = '2026-12-11';
  const today = () => new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Seoul'}).format(new Date());
  function paymentPeriod(cycle) {
    const start = today();
    const [year, month, day] = start.split('-').map(Number);
    const target = month - 1 + (cycle === 'yearly' ? 12 : 1);
    const lastDay = new Date(Date.UTC(year, target + 1, 0)).getUTCDate();
    const next = Date.UTC(year, target, Math.min(day, lastDay));
    const iso = ms => new Date(ms).toISOString().slice(0, 10);
    return {start, end:iso(next - 86400000), next:iso(next)};
  }
  const paymentMoney = (amount, currency) => new Intl.NumberFormat('ko-KR', {style:'currency',currency:currency || 'KRW'}).format(amount);
  const paymentRows = entries => add(node('dl',null,'portal-summary'),entries.flatMap(([key,value])=>[node('dt',key),node('dd',value)]));
  const policyLink = (label,href) => node('a',label,'portal-link',{href,target:'_blank',rel:'noopener'});
  // The live merchant is approved for one-time passes only. Billing requires its own MID.
  const offerRecurring = false;
  const isReviewPack = plan => plan.kind === 'review_pack';
  const canCheckout = plan => auth.paymentMode === 'live' && plan.example === false;
  const unitPrice = (amount, units) => amount % units === 0 ? '회당 '+money(amount/units) : '회당 약 '+money(Math.round(amount/units));
  const packTerms = '월 기본 횟수나 글자 수를 초과하면 AI 교정이 완료될 때마다 1회씩 차감됩니다. 남은 횟수는 다음 달에도 사용할 수 있습니다.';
  const packBeta = '무료 베타 중에는 차감하지 않아요.';
  function planDetails(plan) {
    const {monthly,yearly}=plan.prices || {};
    const format=amount=>Number.isSafeInteger(amount) && amount>0 ? paymentMoney(amount,plan.currency) : '미정';
    const description=plan.example===false ? '현재 온라인 결제를 이용할 수 없습니다.' :
      '표시된 금액은 예시입니다. 판매 가격이 확정되면 이 화면에서 결제할 수 있습니다.';
    openModal(plan.name+' 요금제 상세',description,(body,dialog)=>{
      const rows=isReviewPack(plan) ? [['AI 교정',number(plan.units)+'회'],['1회 결제',format(plan.prices.once)]] :
        [['1개월',format(monthly)],['1년',format(yearly)]];
      if (Number.isSafeInteger(yearly) && yearly>0) rows.push(['월 환산 금액',format(Math.round(yearly/12))]);
      if (Number.isSafeInteger(monthly) && Number.isSafeInteger(yearly) && yearly>0 && monthly*12>yearly)
        rows.push(['연간 절약액',format(monthly*12-yearly)]);
      body.append(paymentRows(rows));
      if (isReviewPack(plan)) body.append(node('p',packTerms));
      if (auth.betaFree) body.append(node('p',isReviewPack(plan) ? packBeta : '무료 베타 기간에는 월 분석 횟수와 글자 수 제한이 없습니다.'));
      body.append(actions(link('요금제 문의','support'),button('확인',()=>dialog.close(),'primary')));
    });
  }
  function paymentCheckout(plan) {
    if (!canCheckout(plan)) return;
    if (!realProfile()) return navigate('login');
    const uid = realProfile().uid;
    const prices = {...plan.prices};
    const pack = isReviewPack(plan);
    openModal(plan.name+' 결제 확인','결제 조건을 확인한 후 웰컴페이먼츠 결제창에서 진행해 주세요.',(body,dialog)=>{
      const mode = selectField('결제 방식','payment-mode',{one_time:'1회 결제 (이용권)',recurring:'자동 갱신 (정기결제)'},'one_time');
      const cycle = selectField('이용 기간','payment-cycle',{monthly:'1개월 (월간)',yearly:'1년 (연간)'},'monthly');
      const feedback = node('p','','portal-form-error',{role:'alert'});
      const details = node('div',null,'portal-form payment-confirmation');
      add(body,offerRecurring && !pack ? mode.wrap : null,pack ? null : cycle.wrap,feedback,details);
      function draw() {
        details.replaceChildren();
        const recurring = !pack && offerRecurring && mode.input.value === 'recurring';
        const code = pack ? 'once' : cycle.input.value;
        const amount = prices[code];
        const priced = Number.isSafeInteger(amount) && amount > 0;
        const price = priced ? paymentMoney(amount,plan.currency) : '금액 미정';
        const {start,end,next} = pack ? {} : paymentPeriod(code);
        const rows = pack ? [['상품',plan.name],['결제 방식','1회 결제 · 자동 갱신 없음'],
          ['결제 금액',price+' (부가세 포함)'],['AI 교정',number(plan.units)+'회'+(priced?' · '+unitPrice(amount,plan.units):'')],
          ['사용 기한','회원 탈퇴 전까지']] :
          [['플랜',plan.name],['결제 방식',recurring?'자동 갱신':'1회 결제 (이용권)'],['결제 금액 (부가세 포함)',price],['예상 이용 기간',start+' ~ '+end]];
        if (recurring) rows.push(['첫 결제일',start],['다음 결제일',next],[code==='monthly'?'매월 결제 금액':'매년 결제 금액',price]);
        add(details,paymentRows(rows),node('p',pack ? packTerms : recurring?'해지할 때까지 자동 결제됩니다. 마이페이지 → 결제·구독 → 구독 해지에서 갱신을 중단하면 남은 기간까지 이용할 수 있습니다.':'이용 기간이 끝나면 자동 결제 없이 이용권이 만료됩니다.'),
          auth.betaFree ? node('p',pack ? packBeta : '무료 베타 기간에는 모든 플랜에서 월 분석 횟수와 글자 수 제한이 없습니다. 문서 서버 보관과 문장 생성은 제공하지 않습니다.') : null,
          plan.code==='team' ? node('p','Team 이용권에는 현재 팀 협업 기능이 포함되지 않습니다.') : null,
          node('p','청약철회·환불은 주문번호와 신청 사유를 적어 고객지원에 요청해 주세요.'),
          actions(policyLink('이용약관','/terms.html'),policyLink('환불 규정','/payment-refund.html')));
        details.append(node('small','결제 고지 버전 '+paymentNoticeVersion));
        const noticeVersion = paymentNoticeVersion;
        let attemptKey;
        const checks = [];
        function consent(label) {
          const input = node('input',null,null,{type:'checkbox'});
          checks.push(input);
          details.append(add(node('label',null,'payment-consent'),input,node('span',label)));
          input.addEventListener('change',()=>{submit.disabled=!priced || checks.some(c=>!c.checked);});
        }
        consent('결제 조건과 환불 기준을 확인했습니다.');
        if (recurring) consent('자동 결제에 동의합니다');
        const submit = button('결제 진행',async()=>{
          if (submit.disabled || uid !== realProfile()?.uid) return;
          submit.disabled=true; mode.input.disabled=true; cycle.input.disabled=true;
          checks.forEach(c=>c.disabled=true);
          feedback.textContent='';
          attemptKey ||= crypto.randomUUID();
          const request = {plan_code:plan.code, cycle:code, mode:recurring?'recurring':'one_time',
            expected_amount:amount, idempotency_key:attemptKey};
          if (recurring) request.auto_renew_consent = {agreed:true, amount, cycle:code, notice_version:noticeVersion};
          try {
            const order = await auth.api('/api/payments/orders',request);
            if (!dialog.open || uid !== realProfile()?.uid) return;
            if (order.notice_version) paymentNoticeVersion = order.notice_version;
            if (!order.pg) {dialog.close(); navigate('billing?payment='+encodeURIComponent(order.order_id));return;}
            if (order.amount !== amount || (pack && (order.plan_code !== plan.code || order.units !== plan.units ||
                order.cycle !== 'once' || order.mode !== 'one_time' || !isReviewPack(order))))
              throw new Error('주문 정보를 확인하지 못했습니다. 요금제를 다시 확인해 주세요.');
            await window.launchPayment(order,()=>{
              if (!dialog.open || uid !== realProfile()?.uid) throw new Error('결제 요청이 종료되었습니다.');
              dialog.close();
            });
          } catch(error) {
            if (uid !== realProfile()?.uid) return;
            const message = error.detail || error.message || '결제를 진행하지 못했습니다.';
            if (!dialog.open) { notify(message,true); return; }
            feedback.textContent=message;
            mode.input.disabled=false; cycle.input.disabled=false;
            if (error.status === 409 && ['price_changed','consent_mismatch'].includes(error.code)) {
              if (Number.isSafeInteger(error.amount)) prices[code]=error.amount;
              if (error.notice_version) paymentNoticeVersion=error.notice_version;
              draw();
            } else {
              checks.forEach(c=>c.disabled=false); submit.disabled=false;
            }
          }
        },'primary');
        submit.disabled=true; details.append(submit);
      }
      mode.input.addEventListener('change',draw); cycle.input.addEventListener('change',draw); draw();
    });
  }
  const orderLabels = {paid:'결제 완료', failed:'결제 실패', cancelled:'결제 취소', refunded:'환불', pending:'결제 확인 중', confirming:'결제 확인 중'};
  async function showOrderResult(box,oid) {
    box.replaceChildren(node('p','주문 상태를 조회하고 있습니다.','',{role:'status'}));
    const retry = button('주문 상태 다시 확인',()=>showOrderResult(box,oid));
    try {
      const order = await auth.api('/api/payments/orders/'+encodeURIComponent(oid),null,'GET');
      box.replaceChildren(node('h2',orderLabels[order.status] || '주문 상태 미확인'));
      if (order.reason) box.append(node('p',order.reason));
      if (order.status === 'paid' && isReviewPack(order)) {
        box.append(paymentRows([['상품',order.name],['AI 교정 충전',number(order.units)+'회'],
          ['결제 금액',paymentMoney(order.amount,order.currency)]]), link('남은 횟수 확인','usage?account'));
      } else if (order.status === 'paid' && order.name && order.start && order.end) {
        box.append(paymentRows([['플랜',order.name],['이용 기간',order.start+' ~ '+order.end],
          ['결제 금액',paymentMoney(order.amount,order.currency)]]));
      }
      if (!['paid','failed','cancelled','refunded'].includes(order.status)) {
        box.append(node('p','아직 결제 완료가 확인되지 않았습니다. 인증을 마쳤다면 다시 결제하지 말고 주문 상태를 확인해 주세요.'),
          actions(retry,link('고객지원','support')));
      } else box.append(link('마이페이지 보기','account'));
    } catch(error) {
      box.replaceChildren(node('p',error.detail || '주문 상태를 조회하지 못했습니다.'),retry);
    }
  }
  async function paymentHistory(box) {
    let cursor = '';
    const more = button('결제 내역 더 보기',load);
    const error = node('p','','portal-form-error',{role:'alert'});
    box.append(node('h3','결제 내역'),error,more);
    async function load() {
      more.disabled = true;
      error.textContent = '';
      try {
        const path = '/api/payments/history?limit=20'+(cursor?'&cursor='+encodeURIComponent(cursor):'');
        const {data,headers} = await auth.api(path,null,'GET',true);
        if (!cursor && !data.length) more.before(node('p','결제 내역이 없습니다.'));
        for (const row of data) more.before(paymentRows([['날짜',row.date],[isReviewPack(row)?'상품':'플랜',row.name],
          ['금액',paymentMoney(row.amount,row.currency)],['상태',orderLabels[row.status] || '확인 중']]));
        cursor = headers.get('X-Next-Cursor');
        if (!cursor) more.remove();
      } catch(failure) {
        error.textContent=failure.detail || '결제 내역을 조회하지 못했습니다.';
      } finally { more.disabled=false; }
    }
    await load();
  }
  async function paymentAccount(root, includeHistory=true) {
    const box=card(includeHistory ? '결제·구독' : '이용 중인 요금제');
    root.append(box);
    if (auth.paymentMode==='off') {
      box.append(node('p','결제 준비 중'));
      if (!includeHistory) box.append(link('요금제 보기','pricing'));
      return;
    }
    if (auth.paymentMode==='test') box.append(node('span','테스트 결제','portal-pill'));
    const profile=realProfile();
    const current=paymentRows([['현재 계정 플랜',profile?.plan_name || plans[profile?.plan_code]?.name || profile?.plan_code || '확인 중']]);
    box.append(current);
    memberApi('/api/usage').then(data=>{
      if(data?.plan_name && current.isConnected)current.querySelector('dd').textContent=data.plan_name;
    }).catch(()=>{});
    try {
      const sub=await auth.api('/api/payments/subscription',null,'GET');
      if (!box.isConnected) return;
      if (sub) {
        const rows=[['이용 플랜',sub.name],['이용 기간',sub.start+' ~ '+sub.end],['결제 방식',sub.mode==='recurring'?'자동 갱신':'이용권']];
        if (sub.next) rows.push(['다음 결제일',sub.next],['다음 결제 금액',paymentMoney(sub.amount,sub.currency)]);
        box.append(paymentRows(rows));
        if (sub.renewal_failed) box.append(node('p','갱신 결제가 실패했습니다. '+sub.end+'까지 이용할 수 있습니다.'));
        else if (sub.cancelled) box.append(node('p',sub.end+'까지 이용, 이후 자동 결제 없음'));
        else if (sub.mode==='recurring') box.append(button('구독 해지',()=>confirmAction('자동 갱신을 해지할까요?',sub.end+'까지 이용할 수 있습니다.','해지 확인','confirm-payment-cancel',async()=>{
          try {
            const result=await auth.api('/api/payments/subscription/cancel',{});
            renderRoute(false);
            if (result.renewal_in_progress) notify('진행 중인 회차 이후 자동 결제가 중단됩니다.');
          } catch(error){notify(error.detail || '구독 해지에 실패했습니다.',true);}
        })));
      } else box.append(node('p','이용 중인 기간제 플랜이 없습니다.'));
    } catch(error){box.append(node('p',error.detail || '구독을 조회하지 못했습니다.','portal-form-error'));}
    if (includeHistory) await paymentHistory(box);
    box.append(link('요금제 보기','pricing'));
  }

  function billingPage(root) {
    if (!realProfile()) return navigate('login');
    root.append(heading('YOUR PLAN','결제·구독','이용 기간과 결제 내역을 확인하세요.'));
    const oid = new URLSearchParams(location.hash.split('?')[1]).get('payment');
    if (oid) {
      const result = card();
      root.append(result);
      return showOrderResult(result,oid);
    }
    return paymentAccount(root);
  }

  function aboutPage(root) {
    root.classList.add('public-page');
    add(root,heading('ABOUT FACTAIWRITE','다시 쓰기 전에,\n함께 읽는 편집실.',
      'FactAIwrite는 한국어 문서의 표현을 검토하고, 작성자가 필요한 변경을 선택하도록 돕습니다.',link('내 문장 편집하기','editor','portal-button-link')),
      add(node('section',null,'public-statement'),node('p','제안은 도구가, 선택은 작성자가.'),node('span','원문을 기준으로 읽고 판단할 수 있는 편집 흐름을 지향합니다.')));
    const grid=node('div',null,'public-feature-grid');
    add(grid,card('표현과 문서의 흐름','문체와 띄어쓰기 제안을 미리보기에서 비교할 수 있습니다. 입력한 원문은 그대로 유지됩니다.'),
      card('새 표현은 신중하게','이 편집기는 새로운 문장을 생성하지 않습니다. 기본 교정을 누르고 전송에 동의하면 서버에서 원문을 분석합니다.'),
      card('내가 확정하는 결과','선택한 제안만 이 기기에서 적용합니다. 교정 결과가 의도한 뜻과 맞는지 직접 읽어 보세요.'));
    add(root,grid,add(node('div',null,'portal-two-columns'),
      add(card('문서와 계정','로그인하면 원문 입력, 파일 열기와 기본 교정을 이용할 수 있습니다. 샘플은 로그인 없이 체험할 수 있습니다. 회원은 기존 계정 문서 조회, 사용량, 문체 설정, 동의 관리와 문의 기능을 이용할 수 있습니다.'),actions(link('마이페이지','account'),link('개인정보 관리','privacy'))),
      add(card('할 수 있는 일과 한계','맞춤법·문법·의미의 완전한 교정이나 사실 확인을 보증하지 않습니다. 제안이 없다고 문서가 완벽하다는 뜻은 아닙니다. 제출할 문서는 맥락과 수치, 이름을 다시 읽어 주세요.'),actions(link('이용 안내','help')))));
  }

  function helpPage(root) {
    root.classList.add('public-page');
    root.append(heading('WRITING GUIDE','처음부터, 차근차근.',
      '처음이라면 ‘샘플 보기’를 눌러 보세요. 로그인 없이 문체와 띄어쓰기 제안을 확인할 수 있습니다.',link('문서 편집 시작하기','editor','portal-button-link')));
    const flow=node('div',null,'public-feature-grid');
    add(flow,card('01　원문 준비','로그인하고 글을 입력하거나 TXT, DOCX, PDF에서 글자를 가져오세요. 이미지로만 구성된 PDF는 지원하지 않습니다.'),
      card('02　제안 검토','문서 유형을 고르고 ‘기본 교정’을 누르세요. 전송에 동의하면 내 글의 교정 제안을 볼 수 있어요. 제안을 누르면 원문과 교정한 표현 중 하나를 고를 수 있어요.'),
      card('03　결과 확정','‘복사하기’로 미리보기의 글을 바로 복사할 수 있어요. ‘교정하기’를 누르면 선택한 표현을 확정할 수 있어요.'));
    const faq=card('자주 묻는 질문');
    add(faq,questionsList());add(root,flow,faq,add(card('다음으로 살펴볼 곳'),
      actions(link('문체 설정','settings'),link('개인정보 안내','privacy'),link('문의하기','support'))));
  }
  function questionsList() {
    const questions=node('div',null,'public-faq');
    const entries=[
      ['파일을 열면 바로 서버로 보내나요?','파일의 글자는 브라우저에서 읽습니다. 기본 교정을 누르고 전송에 동의하면 원문, 문서 유형과 보호할 표현을 보냅니다. 파일 자체는 전송하지 않습니다. PDF와 DOCX는 본문 추출 과정에서 줄바꿈이나 표의 순서가 달라질 수 있으니 먼저 확인하세요.'],
      ['원문을 바꾸면 이전 결과를 사용할 수 있나요?','원문이나 문서 유형, 보호 표현 등 설정이 달라지면 다시 분석해야 합니다. 이전 선택과 확정 결과는 초기화됩니다. 화면 메뉴를 이동하는 것만으로 현재 편집 입력이 지워지지는 않습니다.'],
      ['어떤 모델이 사용됐나요?','교정을 마치고 신경망 정보 화면에서 모델별 실행 내역을 확인할 수 있어요. 문서에 따라 호출되는 모델은 달라집니다.'],
      ['제안이 없거나 일부 문장이 생략됐어요.','편집실에는 문체와 띄어쓰기 제안만 표시합니다. 보호할 표현과 겹치는 수정안은 제외됩니다.'],
      ['문서는 어디에 저장되나요?','원문과 교정문은 저장하지 않습니다. 필요한 결과는 편집실에서 복사하세요.'],
      ['연결 오류나 검증 실패가 나오면 어떻게 하나요?','원문이 그대로 있는지 확인하고 연결 상태를 점검한 뒤 다시 시도하세요. 결과가 확정되지 않았다면 복사를 사용할 수 없습니다. 문제가 반복되면 고객 지원에 오류 상황을 알려 주세요.']
    ];
    for(const [question,answer] of entries)questions.append(add(node('details'),node('summary',question),node('p',answer)));
    loadFaq(questions,'help');
    return questions;
  }

  const faqRequests=new WeakMap();
  async function loadFaq(container,section) {
    if(!container) return;
    // Local standalone previews can use built-in questions. Hosted pages must respect unpublishing.
    const hosted=location.protocol==='https:';
    const current=new AbortController();
    faqRequests.get(container)?.abort();
    faqRequests.set(container,current);
    if(hosted && !container.dataset.published)container.replaceChildren(node('p','질문을 불러오는 중입니다.'));
    try {
      const response=await fetch('/api/faqs?section='+section,{cache:'no-store',credentials:'omit',signal:current.signal});
      if(!response.ok) throw Error('FAQ');
      const {items}=await response.json();
      if(!Array.isArray(items)) throw Error('FAQ');
      if(!container.isConnected || current.signal.aborted) return;
      const open=new Set([...container.querySelectorAll('details[open]')].map(el=>el.dataset.faqId || el.querySelector('summary')?.textContent));
      const rows=items.map(({id,title,body})=>{
        const answer=node('p',body);
        if(id==='home-3')answer.append(' ',node('a','개인정보 처리방침','',{href:'/privacy-policy.html#article-2'}));
        const entry=add(node('details'),node('summary',title),answer);
        entry.dataset.faqId=id;
        entry.open=open.has(id)||open.has(title);
        return entry;
      });
      container.replaceChildren(...rows);
      container.dataset.published='true';
      if(section==='home')container.closest('#fa-faq').hidden=!rows.length;
      else if(!rows.length)container.append(node('p','게시된 질문이 없습니다.'));
    } catch {
      if(hosted && container.isConnected && !current.signal.aborted) {
        delete container.dataset.published;
        container.replaceChildren(node('p','질문을 불러오지 못했습니다.'),button('다시 불러오기',()=>loadFaq(container,section),'secondary'));
      }
    }
  }

  function modelsPage(root) {
    root.append(heading('HWT ENGINE','신경망 실행 정보','기본 교정에서 사용한 엔진과 실제로 호출된 모델의 파라미터 수를 표시합니다.',link('편집실로 이동','editor')));
    const result=node('div');
    function showResult(){
      const execution=document.getElementById('execution');
      if(execution.hidden){
        result.replaceChildren(node('p',execution.getAttribute('aria-busy')==='true'?'분석 중입니다.':'편집실에서 기본 교정을 실행하면 여기에 모델별 실행 내역이 표시됩니다.','portal-muted'));
        return;
      }
      const copy=execution.cloneNode(true);
      copy.removeAttribute('id');
      const modelDetails=copy.querySelector('details');
      modelDetails.open=true;
      const coverage=window.HWTEditor?.modelCoverage?.();
      if(coverage)modelDetails.append(coverage);
      result.replaceChildren(copy);
    }
    root.append(result);
    showResult();
    const observer=new MutationObserver(()=>{
      if(!root.isConnected){observer.disconnect();return;}
      showResult();
    });
    observer.observe(document.getElementById('execution'),{childList:true,attributes:true});
    observer.observe(portal,{childList:true});
  }
  function errorPage(root) {
    root.classList.add('public-page','public-error');
    add(root,heading('PAGE NOT FOUND','이 페이지를 찾을 수 없어요.',
      '주소가 바뀌었거나 지원하지 않는 경로입니다. 작성 중이던 편집 입력은 그대로 유지됩니다.'),
      add(node('div',null,'public-error-mark',{'aria-hidden':'true'}),node('span','?')),
      actions(link('홈으로 이동','home','portal-button-link'),link('편집실로 돌아가기','editor','portal-button-link secondary'),link('도움말','help')));
  }

  let localPrefs={default_genre:'general',protected_terms:[]};
  function settingsPage(root) {
    const genre=selectField('기본 문서 유형','pref-genre',editorGenres,localPrefs.default_genre);
    const terms=node('textarea',localPrefs.protected_terms.join('\n'),'',{id:'pref-terms',rows:5,spellcheck:'false'});
    const save=button('이 탭에 적용',()=>{
      const list=[...new Set(terms.value.split(/\r?\n/).map(v=>v.trim()).filter(Boolean))];
      if(list.length>20 || list.some(t=>Array.from(t).length>40)){notify('표현은 20개까지, 각각 40자 이내로 입력하세요.',true);return;}
      localPrefs={default_genre:genre.input.value,protected_terms:list};window.HWTEditor.preferences(localPrefs,true);navigate('editor');
    });
    const box=card();box.classList.add('portal-form','account-preferences');
    add(root,heading('EDITOR PREFERENCES','문체 설정','보호할 표현은 기본 교정에서 전송에 동의할 때만 원문과 함께 전송됩니다. 새로고침하면 설정이 사라집니다.'),
      add(box,genre.wrap,add(node('div',null,'portal-field'),node('label','보호할 표현 · 한 줄에 하나','',{for:'pref-terms'}),terms),actions(save)));
  }
  async function memberUsage(root){
    const u=await memberApi('/api/usage'),l=u.limits;
    const remaining=(limit,used,suffix)=>u.limits_enforced ?
      '남은 '+number(Math.max(0,limit-used))+suffix+' / 총 '+number(limit)+suffix : '무료 베타 · 제한 없음';
    root.append(heading('MONTHLY USAGE','이번 달 사용량',u.period+' · '+(u.plan_name||u.plan_code)+' · 다음 집계 시작 '+date(u.reset_at),link('요금제','pricing')));
    const stats=node('div',null,'portal-stats');
    const planReviews = u.review_count + u.reserved_count - (u.credit_reviews || 0) - (u.reserved_credits || 0);
    add(stats, stat('분석 완료',number(u.review_count)+'회',remaining(l.monthlyReviews,planReviews,'회')),
      stat('분석 글자 수',number(u.chars)+'자',remaining(l.monthlyChars,u.chars-(u.credit_chars||0),'자')),
      Number.isInteger(u.review_credits) ? stat('사용 가능한 횟수권',number(u.review_credits)+'회',
        '이번 달 '+number(u.credit_reviews || 0)+'회 사용 · 월 이월 가능') : null);
    add(root,stats,card('이용 중인 기능',
      (u.limits_enforced?'한 번에 최대 '+number(l.maxCharsPerReview)+'자 · '+(l.generation?'신경망 사용 가능':'규칙 제안만 가능'):'무료 베타 기간에는 분석 횟수와 월 글자 수 제한이 없습니다.')+
      ' 현재 처리 중인 분석 '+u.reserved_count+'회. 처리 중인 글자 수는 완료 후 반영됩니다.'),
      actions(button('새로고침',()=>renderRoute(false)),link('편집실','editor')));
  }
  function reviewPackCard(plan) {
    const amount = plan.prices.once;
    const box = node('section',null,'portal-card review-pack',{'aria-labelledby':'pack-title'});
    const icon = lineIcon('M4 5h16a1 1 0 0 1 1 1v3a3 3 0 0 0 0 6v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-3a3 3 0 0 0 0-6V6a1 1 0 0 1 1-1ZM15 5v2m0 4v2m0 4v2M7 12l1.5 1.5L12 10');
    const copy = add(node('div',null,'pack-copy'),
      add(node('div',null,'pack-title'),node('h2',plan.name,'',{id:'pack-title'}),node('span','자동 갱신 없음','portal-pill')),
      node('p',plan.description),auth.betaFree && node('p',packBeta));
    const cost = add(node('div',null,'pack-cost'),node('strong',money(amount)),node('span',unitPrice(amount,plan.units)),
      node('small',plan.example===false?'부가세 포함':'예시 가격'));
    const action = canCheckout(plan)
      ? button(realProfile()?'횟수권 구매하기':'로그인 후 구매하기',()=>paymentCheckout(plan),'primary')
      : button('횟수권 자세히 보기',()=>planDetails(plan),'secondary');
    return add(box,add(node('div',null,'pack-icon'),icon),copy,cost,action);
  }
  async function catalogue(root){
    const list=await auth.plans();
    if(!Array.isArray(list)) throw new Error('요금제 정보를 불러올 수 없습니다.');
    const beta=auth.betaFree;
    root.append(heading('PLANS','요금제','더 자연스러운 문장, 더 완성도 높은 글쓰기. FactAI와 함께하세요.'));
    if(!list.length){root.append(node('p','현재 공개된 요금제가 없습니다.'));return;}
    const grid=node('div',null,'portal-plan-grid');
    for(const p of list){
      if (isReviewPack(p)) {
        if (Number.isSafeInteger(p.units) && p.units>0 && Number.isSafeInteger(p.prices?.once) && p.prices.once>0)
          root.append(reviewPackCard(p));
        continue;
      }
      const box=card(p.name,p.description);
      if(p.code==='team')box.append(node('p','현재 팀 협업 기능은 제공하지 않습니다.'));
      const price=value=>Number.isFinite(value)?new Intl.NumberFormat('ko-KR',{style:'currency',currency:p.currency||'KRW'}).format(value):'미정';
      const l=p.limits;
      add(box,node('span',p.code==='free'?'무료':p.example===false?'부가세 포함':'예시 가격','portal-pill'),
        node('h3','1개월 '+price(p.prices?.monthly)+' · 1년 '+price(p.prices?.yearly)),
        node('p','문서는 현재 브라우저에서만 처리됩니다.'),
        Number.isSafeInteger(l.maxCharsPerReview) && node('p','1회 최대 '+number(l.maxCharsPerReview)+'자'),
        node('p',(beta?'베타 중 미적용 · ':'')+'월 '+number(l.monthlyReviews)+'회 / '+number(l.monthlyChars)+'자'),
        node('p',beta||l.generation?'문장 생성 기능은 현재 편집기에서 사용하지 않습니다.':'규칙 제안만 가능'));
      if (['plus','team'].includes(p.code)) {
        box.append(canCheckout(p)
          ? button(realProfile()?'결제하기':'로그인 후 결제하기',()=>paymentCheckout(p),'primary')
          : button(p.name+' 자세히 보기',()=>planDetails(p),'primary'));
      }
      grid.append(box);
    }
    root.append(grid);
  }

  function sameMember(uid) {
    return !!uid && realProfile()?.uid === uid && window.HWTAuth.user?.uid === uid;
  }

  function leaveAccount(uid) {
    const provider = realProfile()?.sign_in_provider;
    const social = new Map([['kakao','카카오'],['naver','네이버'],['google.com','Google'],['apple.com','Apple']]).get(provider);
    if (!social && provider !== 'password') return notify('로그인 방식을 확인할 수 없습니다. 다시 로그인해 주세요.',true);
    const rejoinDate = new Intl.DateTimeFormat('ko-KR', {
      timeZone:'Asia/Seoul', year:'numeric', month:'long', day:'numeric', hour:'2-digit', minute:'2-digit', hourCycle:'h23'
    });
    openModal('회원 탈퇴 확인',
      '탈퇴한 계정과 삭제된 정보는 복구할 수 없습니다. 다시 가입해도 이전 이용 내역은 돌아오지 않습니다.',
      (body,dialog)=>{
        const details = add(node('dl',null,'leave-data'),
          node('dt','삭제되는 정보'),
          node('dd','계정과 프로필, 사용량, 계정에 연결된 피드백 통계와 복구 정보가 삭제됩니다. 남은 횟수와 이용 기간은 소멸됩니다.'),
          node('dt','보관되는 이력'),
          node('dd','결제 및 동의·철회 이력은 보관합니다. 미처리 문의의 제목, 내용, 회신 이메일은 처리 완료 시까지 보관하며, 처리 후에는 접수 번호, 유형, 상태와 일시만 남습니다.'),
          node('dd','재가입 제한을 위해 아이디, 등록된 가입 이메일과 SNS 계정의 대조값을 7일간 보관합니다.'));
        const date = node('span',null,'',{id:'leave-rejoin-date'});
        const updateDate = () => {
          date.textContent = '지금 탈퇴하면 ' + rejoinDate.format(Date.now() + 7 * 86400000) + '부터 재가입 가능 (한국 시간)';
        };
        updateDate();
        const timer = setInterval(updateDate,1000);
        const rejoin = add(node('div',null,'leave-rejoin'),
          node('strong','탈퇴 후 7일이 지나면 다시 가입할 수 있습니다.'),date);
        const form = node('form',null,'portal-form');
        const password = !social && inputField('현재 비밀번호','leave-password',{type:'password',autocomplete:'current-password',attributes:{required:''}});
        const phrase = inputField('확인을 위해 “회원 탈퇴”를 입력하세요','leave-confirm',{attributes:{required:''}});
        const error = node('p','','portal-form-error',{role:'alert'});
        const submit = node('button','탈퇴하기','portal-danger',{type:'submit'});
        const abort = new AbortController();
        let withdrawal;
        const verify = button(social+' 계정으로 본인 확인',async()=>{
          error.textContent='';
          verify.disabled = true;
          verify.textContent = '본인 확인 중…';
          try {
            withdrawal = await auth.verifyWithdrawal(provider,abort.signal);
            if (!dialog.open || !sameMember(uid)) return;
            verify.textContent = social+' 본인 확인 완료';
            phrase.wrap.hidden = submit.hidden = false;
            phrase.input.disabled = submit.disabled = false;
            phrase.input.focus();
          } catch (failure) {
            verify.disabled = false;
            verify.textContent = social+' 계정으로 다시 인증';
            error.textContent = failure.message;
          }
        },'secondary',{id:'leave-verify'});
        if (social) {
          submit.hidden = phrase.wrap.hidden = true;
          submit.disabled = phrase.input.disabled = true;
          add(form,node('p','현재 로그인한 '+social+' 계정으로 본인 확인을 해 주세요. 탈퇴를 확정하면 '+social+'과 FactAI의 연결 해제도 요청합니다.'),verify);
        } else form.append(password.wrap);
        add(form,phrase.wrap,error,rejoin,actions(button('취소',()=>dialog.close()),submit));
        add(body,details,form);
        dialog.addEventListener('close',()=>{
          clearInterval(timer); abort.abort(); withdrawal=undefined;
          if(password) password.input.value='';
        },{once:true});
        form.addEventListener('submit',async event=>{
          event.preventDefault();
          if (submit.disabled || !sameMember(uid)) return;
          if (phrase.input.value !== '회원 탈퇴') {
            error.textContent = '띄어쓰기를 포함해 회원 탈퇴를 정확히 입력해 주세요.';
            phrase.input.focus(); return;
          }
          error.textContent=''; busyForm(form,true);
          try {
            if (password) await window.HWTAuth.reauthenticate(password.input.value);
            if (!dialog.open || !sameMember(uid)) return;
            const proof = typeof withdrawal === 'string' ? {withdrawal} : withdrawal;
            const result = await memberApi('/api/account',{confirm:'회원 탈퇴',...proof},'DELETE');
            if (!result?.deleted) throw new Error('삭제 결과를 확인할 수 없습니다. 고객 지원에 문의해 주세요.');
            if (window.HWTAuth.user && window.HWTAuth.user.uid !== uid) return;
            dialog.close();
            resetWorkspace();
            navigate('editor');
            let message = '회원 탈퇴가 완료되었습니다.';
            if (result.rejoin_at) message += ' ' + rejoinDate.format(new Date(result.rejoin_at)) + '부터 재가입할 수 있습니다(한국 시간).';
            const incomplete = social && result.unlinked !== true;
            if (social) message += incomplete
              ? ' '+social+' 연결 해제를 확인하지 못했습니다. '+social+' 계정 설정에서 FactAI 연결을 해제해 주세요.'
              : ' '+social+' 연결을 해제했습니다.';
            let logoutFailed = false;
            try { await window.HWTAuth.signOut(false); }
            catch { logoutFailed = true; message += ' 로그아웃을 마치려면 화면을 새로고침해 주세요.'; }
            notify(message,Boolean(incomplete || logoutFailed));
          } catch (failure) {
            if (dialog.open) error.textContent=failure.message;
            else notify(failure.message,true);
          } finally {
            busyForm(form,false);
            if (password) password.input.value='';
            else {
              withdrawal = undefined;
              phrase.input.value = '';
              submit.hidden = phrase.wrap.hidden = true;
              submit.disabled = phrase.input.disabled = true;
              verify.textContent = social+' 계정으로 다시 인증';
            }
          }
        });
      });
  }

  function trafficNoticeCard() {
    const notice = card('이용 통계 (선택)', '방문 경로와 화면 이용 횟수를 집계하는 방법을 안내합니다. 이 안내를 읽는 것만으로 동의 처리되지는 않습니다.');
    notice.id = 'traffic-notice';
    notice.querySelector('h2').prepend(trafficConsent);
    notice.querySelector('p').id = 'traffic-detail';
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
      for (const [label, value] of fields) {
        const key = {'운영 주체':'operator','문의처':'contact'}[label];
        add(info,node('dt',label),node('dd',value,'',key ? {'data-operator':key} : undefined));
      }
      add(notice, node('h3', '운영 정보'), info);
    }
    return notice;
  }
  async function privacyPage(root) {
    const settings = button('이용 통계 설정', () => {
      openModal('이용 통계 설정', null, content => {
        content.append(trafficNoticeCard());
        import('/operator-info.js').then(({applyOperatorInfo}) => applyOperatorInfo(content));
      }, {wide:true});
    }, 'secondary', {'aria-haspopup':'dialog'});
    const policy = node('a','처리방침 새 창에서 보기','portal-button-link secondary',
      {href:'/privacy-policy.html',target:'_blank',rel:'noopener noreferrer'});
    root.append(heading('PRIVACY','개인정보와 동의','개인정보 처리방침을 확인하세요.',actions(settings,policy)));
    const response = await fetch('/privacy-policy.html',{credentials:'omit'});
    if (!response.ok) throw new Error('개인정보 처리방침을 열 수 없습니다.');
    const source = new DOMParser().parseFromString(await response.text(),'text/html').querySelector('main.policy');
    if (!source) throw new Error('개인정보 처리방침 본문을 찾을 수 없습니다.');
    source.querySelector('nav')?.remove();
    const article = node('article',null,'policy embedded-policy');
    article.append(...source.children);
    root.append(article);
    const {applyOperatorInfo} = await import('/operator-info.js');
    await applyOperatorInfo(root);
  }

  async function supportPage(root, inside) {
    const uid = realProfile()?.uid, deletion = !inside && location.hash === '#support?delete';
    if (!inside) add(root,heading('SUPPORT',deletion?'개인정보 삭제 요청':'고객 지원',
      deletion?'담당자가 확인할 수 있도록 삭제할 항목을 적어 주세요. 요청 접수 후 처리 상태는 내 문의에서 확인할 수 있습니다.':'문의는 하루 5건까지 접수할 수 있습니다. 답변은 연락 이메일로 보내드리며, 내 문의에서 처리 상태를 확인할 수 있습니다.'));
    if (!uid) {
      root.append(empty('로그인이 필요합니다.','본인 계정으로 문의를 접수하고 처리 상태를 확인할 수 있습니다.',link('로그인','login')));
      return;
    }
    const form = node('form',null,'portal-form');
    form.noValidate = true;
    const prefix = inside ? 'account-'+inside.key+'-' : 'ticket-';
    const category = selectField('유형',prefix+'category',{account:'계정 및 개인정보',bug:'기능 오류',quality:'편집 품질',other:'기타'},deletion?'account':'other');
    const subject = inputField('제목',prefix+'subject',{maxLength:100,value:deletion?'개인정보 삭제 요청':'',attributes:{required:''}});
    const email = contactEmailField(prefix+'email','답변 받을 이메일 (필수)');
    email.wrap.append(node('small','이메일을 수정하면 이번 문의의 답변 주소만 변경됩니다. 탈퇴 후에도 미처리 문의의 제목, 내용, 회신 이메일은 처리 완료 시까지 보관합니다.','portal-field-help'));
    let replyAddress = '', edited = false;
    email.input.addEventListener('input',()=>{
      edited = true;
      if (!email.input.value) email.validate();
    });
    email.input.addEventListener('blur',()=>{ if (!email.input.value) email.validate(); });
    const message = node('textarea',null,'',{id:prefix+'message',required:'',maxlength:2000,rows:6,placeholder:deletion?'삭제를 원하는 정보와 범위를 입력해 주세요.':'어떤 도움이 필요하신가요?'});
    const error = node('p','','portal-form-error',{role:'alert'});
    const submit = node('button',deletion?'삭제 요청 접수':'문의 접수','',{type:'submit'});
    if (!deletion) form.append(category.wrap);
    add(form,subject.wrap,add(node('div',null,'portal-field'),node('label','내용 (최대 2,000자)','',{for:message.id}),message),
      email.wrap,error,actions(submit));
    const list = card('내 문의');
    const grid = node('div',null,'portal-two-columns');
    if (inside?.key !== 'tickets') grid.append(add(card('문의 작성','계정과 함께 문의 내용을 저장합니다. 비밀번호, 민감한 개인정보, 문서 원문은 입력하지 마세요.'),form));
    if (!inside || inside.key==='tickets') grid.append(list);
    root.append(grid);
    if (inside?.key !== 'tickets') {
      const useSocial = button('SNS 이메일 사용',()=>{
        if (sameMember(uid)) socialEmailDialog(realProfile());
      },'secondary');
      email.wrap.append(useSocial);
      let lookup = 0;
      async function refreshReplyEmail() {
        const current = ++lookup;
        const choice = realProfile()?.social_email;
        useSocial.hidden = !choice?.available || choice.agreed;
        if (choice && !choice.agreed) {
          if (!edited && email.input.value === replyAddress) email.input.value = '';
          replyAddress = '';
          return;
        }
        try {
          const result = await memberApi('/api/support/reply-email');
          if (current !== lookup || !form.isConnected || !sameMember(uid)) return;
          // A delayed lookup must preserve a typed address or an intentional deletion.
          const untouched = !edited && email.input.value === replyAddress;
          replyAddress = result?.contact_email || '';
          if (untouched) {
            email.input.value = replyAddress;
            email.validate(false);
          }
        } catch { /* Manual entry remains available if the lookup fails. */ }
      }
      form.dataset.replyEmail = '';
      form.addEventListener('social-email-change',refreshReplyEmail);
      refreshReplyEmail();
    }
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      if (submit.disabled || !sameMember(uid)) return;
      const data = {category:category.input.value,subject:subject.input.value.trim(),message:message.value.trim()};
      if (!email.validate()) { email.input.focus(); return; }
      data.contact_email=email.input.value.trim();
      if (!data.subject || !data.message) {
        error.textContent='제목과 내용을 모두 입력해 주세요.';
        (data.subject ? message : subject.input).focus(); return;
      }
      error.textContent=''; busyForm(form,true); message.disabled=category.input.disabled=true;
      try {
        const receipt = await memberApi('/api/support/tickets',data);
        if (!sameMember(uid) || !form.isConnected) return;
        notify(deletion?'개인정보 삭제 요청을 접수했습니다.':'문의를 접수했습니다.');
        if (inside) inside.done(receipt);
        else {
          form.reset();
          edited = false;
          email.input.value = replyAddress;
          email.validate(false);
          list.replaceChildren(node('h2','내 문의'));
          await showTickets(receipt);
        }
      } catch (failure) { error.textContent=failure.message; }
      finally { busyForm(form,false); message.disabled=category.input.disabled=false; }
    });
    if (inside && inside.key!=='tickets') return;
    async function showTickets(receipt) {
      const status = node('p','문의를 불러오고 있습니다.','portal-muted',{role:'status'});
      function addTicket(ticket,expand=false) {
        const label = ticket.status==='open' ? '미처리' : '처리완료';
        const detail = add(node('details',null,'ticket-detail'),
          add(node('summary'),node('span',label,'portal-pill'),document.createTextNode(' '+ticket.subject)),
          node('small',date(ticket.created_at),'portal-muted'),
          node('p','접수 번호 · '+ticket.id,'portal-muted'),
          node('p','연락 이메일 · '+(ticket.contact_email || '미등록'),'portal-muted'),
          node('p',ticket.message,'portal-muted'));
        detail.open=expand;
        for (const reply of ticket.replies || []) {
          add(detail,node('strong','담당자 답변 · '+date(reply.at)),node('p',reply.message,'portal-muted'));
        }
        list.append(detail);
      }
      if (receipt?.id) {
        list.append(node('p','접수되었습니다. 담당자가 연락 이메일로 직접 답변을 보내드립니다.','portal-muted',{role:'status'}));
        addTicket(receipt,true);
      }
      list.append(status);
      try {
        const {tickets} = await memberApi('/api/support/tickets');
        if (!sameMember(uid) || !list.isConnected) return;
        const previous=tickets.filter(ticket=>!receipt?.id || ticket.id!==receipt.id);
        status.textContent=previous.length ? (receipt?.id?'이전 문의 ':'최근 ')+previous.length+'건' :
          receipt?.id?'':'아직 접수한 문의가 없습니다.';
        for (const ticket of previous) addTicket(ticket);
      } catch (failure) { status.textContent=failure.message; }
    }
    await showTickets(inside?.receipt);
  }

  const renderers={
    about:()=>showPage(aboutPage,false),models:()=>showPage(modelsPage,false),error:()=>showPage(errorPage,false),
    settings:()=>showPage(settingsPage,false),privacy:()=>showPage(privacyPage,false),
    support:()=>showPage(supportPage,false),help:()=>showPage(helpPage,false),
    login:()=>realAuth()?renderRealAuth(false):localDemo()?renderAuth(false):renderUnavailable('계정'),
    signup:()=>realAuth()?renderRealAuth(true):localDemo()?renderAuth(true):renderUnavailable('계정'),
    pricing:()=>realAuth()?showPage(catalogue,false):localDemo()?renderPricing():renderUnavailable('요금제'),
    billing:()=>realAuth()?showPage(billingPage,false):localDemo()?renderBilling():renderUnavailable('플랜'),
    usage:()=>realProfile()&&location.hash==='#usage?account'?showPage(memberUsage):renderUsage(),account:accountEntry};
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
  // Mount the existing account form in a native dialog. The editor stays in place.
  const loginDialog = document.getElementById('login-dialog');
  const loginContent = document.getElementById('login-content');
  const motto = add(node('strong',null,'brand-motto'),
    node('b','F'),'ind-',node('b','A'),'i-',node('b','C'),'reated-',node('b','T'),'ext');
  loginDialog.querySelector('.modal-brand').after(motto);
  document.getElementById('login-close').addEventListener('click', () => loginDialog.close());
  function closeOnBackdrop(event) {
    const dialog = event.currentTarget;
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  }
  loginDialog.addEventListener('click',closeOnBackdrop);
  loginDialog.addEventListener('close', () => {
    if (!loginDialog.open && auth.needsAcknowledgement) {
      cancelSocialSignup();
      return;
    }
    if (!loginDialog.open && isAuthRoute(routeName)) location.replace('#editor');
  });
  function showLogin() {
    const switchingTabs = document.activeElement?.closest('.portal-auth-tabs');
    loginContent.replaceChildren(...portal.childNodes);
    loginDialog.insertBefore(live, loginContent);
    if (!loginDialog.open) loginDialog.showModal();
    loginDialog.scrollTop = 0;
    if (switchingTabs) loginContent.querySelector('.portal-auth-tabs [aria-current]')?.focus({preventScroll:true});
  }
  function hideLogin() {
    if (loginDialog.open) loginDialog.close();
    loginContent.replaceChildren();
    document.body.append(live);
  }
  function openAccount(previous, viaHash) {
    const uid = realProfile()?.uid;
    if (accountView && accountView.uid !== uid) hideAccount();
    if (!accountView) {
      const dialog = node('dialog',null,'account-dialog',{id:'account-dialog','aria-labelledby':'account-title'});
      const retain = pageHash && !['login','signup','home','account'].includes(previous);
      if (!retain) {
        setSurface('editor');
        portal.replaceChildren();
      }
      accountView = {dialog,uid,trail:[],origin:retain ? pageHash : 'editor',
        opener:viaHash && retain ? accountTrigger : null};
      accountTrigger = null;
      dialog.addEventListener('click',closeOnBackdrop);
      dialog.addEventListener('close',()=>{
        if (accountView?.dialog !== dialog || dialog.open) return;
        if (accountView.opener) history.back();
        else location.replace('#'+accountView.origin);
      });
      document.body.append(dialog);
    }
    const entry = viaHash || !accountView.resize;
    accountPopup(realProfile(),entry && location.hash==='#account?marketing' ? 'marketing' : null);
    if (!accountView.dialog.open) accountView.dialog.showModal();
    else accountView.dialog.querySelector('.account-head button[autofocus]')?.focus();
  }
  function hideAccount() {
    const {dialog} = accountView;
    accountView = null;
    if (dialog.open) dialog.close();
    document.body.append(live);
    dialog.remove();
  }
  function setSurface(name) {
    const landing = name==='home';
    const showEditor = name==='editor' || isAuthRoute(name);
    const panel = !landing && !showEditor;
    document.body.classList.toggle('fa-landing',landing);
    document.body.classList.toggle('fa-desk',!landing);
    document.body.classList.toggle('fa-portal',panel);
    portal.dataset.page = name;
    const skip = document.getElementById('skip-main');
    skip.href = panel ? '#portal-view' : landing ? '#fa-title' : '#source';
    skip.textContent = panel || landing ? '본문으로 건너뛰기' : '문서 입력으로 건너뛰기';
    editor.hidden=!showEditor;
    portal.hidden=landing || showEditor;
    if(landing)loadFaq(document.querySelector('#fa-faq > div:last-child'),'home');
    if(window.FactHome)window.FactHome.show(landing);
    else document.getElementById('fact-home').hidden=!landing;
  }
  function renderRoute(focus = true, viaHash = false) {
    let hash=window.FactSEO?.entry() || location.hash.slice(1).split('?')[0];
    if(hash==='admin'||hash==='history'){
      history.replaceState(null,'',location.pathname+location.search+'#editor');
      hash='editor';
    }
    const editorAliases=['source','guide','analysis','result'];
    const previous = routeName;
    routeName=!hash?'home':editorAliases.includes(hash)?'editor':Object.hasOwn(titles,hash)?hash:'error';
    const showAuth = isAuthRoute(routeName);
    if (showAuth) {
      const label = realTitles[routeName];
      loginDialog.setAttribute('aria-label',label);
      document.getElementById('login-close').setAttribute('aria-label',label+' 창 닫기');
    } else if (isAuthRoute(previous)) hideLogin();
    if(activeDialog){const old=activeDialog;activeDialog=null;old.dataset.replacing="true";old.close();old.remove();}
    updateHeader();
    if(window.FactSEO)window.FactSEO.update(hash);
    else document.title=(!localDemo()&&realTitles[routeName]||titles[routeName])+' · FactAIwrite';
    if (routeName==='account' && auth.ready && state.account && (localDemo() || sameMember(realProfile()?.uid))) {
      openAccount(previous,viaHash);
      return;
    }
    const currentHash = location.hash.slice(1) || hash;
    if (accountView) {
      const restore = currentHash===accountView.origin && accountView.uid===realProfile()?.uid && !!state.account;
      const opener = accountView.opener;
      hideAccount();
      if (restore) {
        pageHash = currentHash;
        (opener?.isConnected ? opener : document.getElementById('account-link')).focus({preventScroll:true});
        return;
      }
    }
    pageHash = currentHash;
    const landing=routeName==='home';
    setSurface(routeName);
    portal.replaceChildren();
    if(!landing && routeName!=='editor') {
      if (!auth.ready && !['about','models','error','help','privacy'].includes(routeName)) portal.append(node('p','계정을 확인하고 있습니다…','portal-muted'));
      else renderers[routeName]();
      if (showAuth) {
        if (portal.childNodes.length) showLogin();
        return;
      }
    }
    if(!focus || (isAuthRoute(previous) && routeName === 'editor'))return;
    requestAnimationFrame(()=>{
      if((window.FactSEO?.entry() || location.hash.slice(1).split('?')[0])!==hash)return;
      if(focusEditorAnchor(hash))return;
      const title=landing?document.getElementById('fa-title'):
        routeName==='editor'?document.getElementById('page-title'):portal.querySelector('h1');
      if(title){title.tabIndex=-1;title.focus();}
      window.scrollTo({top:0,behavior:'instant'});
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
  window.HWTPortal=Object.freeze({recordReview,navigate,requireReviewLogin,canReview,confirmReview});
  document.getElementById('skip-main').addEventListener('click',event=>{
    const target = document.getElementById(event.currentTarget.hash.slice(1));
    if (!target) return;
    event.preventDefault();
    target.focus();target.scrollIntoView({block:'nearest'});
  });
  window.addEventListener('hashchange',()=>renderRoute(true,true));

  function socialEmailDialog(current,control) {
    const choice = current.social_email;
    openModal(emailSources[current.sign_in_provider]+' 이메일 수집·이용 (선택)',emailNotice,(content,dialog)=>{
      const error = node('p','','portal-form-error',{role:'alert'});
      async function save(agreed) {
        busyForm(content,true);
        try {
          await auth.saveSocialEmail(current.uid,agreed);
          dialog.close();
          if (control?.isConnected && current.uid===realProfile()?.uid) {
            control.querySelector('small').textContent = agreed ? '동의 철회' : '수집·이용 동의 설정';
          }
        } catch (failure) { error.textContent=failure.message; busyForm(content,false); }
      }
      content.append(node('a','개인정보 수집 및 이용 안내','',{href:signupNoticeUrl,target:'_blank',rel:'noopener noreferrer'}),error);
      if (choice.agreed) content.append(actions(button('취소',()=>dialog.close()),button('동의 철회',()=>save(false))));
      else if (choice.available) content.append(actions(button('동의하지 않음',()=>save(false)),button('동의하고 저장',()=>save(true),'primary')));
      else content.append(node('p','SNS에서 이메일 제공에 동의한 뒤 다시 로그인해 주세요.'));
    });
  }

  let accountKey, socialEmailAgreement;
  function sessionChanged() {
    adoptRealProfile();updateHeader();
    const profile=realProfile();
    const key=profile?.uid ? profile.uid + '/' + canReview() : (realAuth()?'guest':'local');
    const switched=key!==accountKey;
    accountKey=key;
    const agreed=profile?.social_email?.agreed;
    const agreementChanged=!switched && socialEmailAgreement!==agreed;
    if(agreementChanged) {
      document.querySelectorAll('form[data-reply-email]').forEach(form=>form.dispatchEvent(new Event('social-email-change')));
    }
    socialEmailAgreement=agreed;
    if(switched)window.HWTEditor?.refreshAccess();
    if(switched && profile?.social_email?.ask) requestAnimationFrame(()=>{
      if(realProfile()===profile && !activeDialog && !loginDialog.open) socialEmailDialog(profile);
    });
    // Rebuilding the account dialog would discard the current inquiry draft.
    if(agreementChanged && accountView?.trail.at(-1)==='inquiry')return;
    if(switched || ['login','signup','account'].includes(routeName))renderRoute(false);
  }
  // Refresh on return from another tab and at the start of a new quota period.
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden || activeDialog || accountView || loginDialog.open) return;
    if (routeName==='pricing' || (routeName==='usage' && realProfile())) renderRoute(false);
    if (routeName==='help') loadFaq(portal.querySelector('.public-faq'),'help');
    if (routeName==='home') loadFaq(document.querySelector('#fa-faq > div:last-child'),'home');
  });
  window.addEventListener('hwt-social-error',event=>{ if(realProfile()) notify(event.detail,true); });
  auth.onChange(sessionChanged);
  if(auth.ready)sessionChanged(); else renderRoute(false);
  const initialAnchor=window.FactSEO?.entry() || location.hash.slice(1).split('?')[0];
  if(['source','guide','analysis','result'].includes(initialAnchor))requestAnimationFrame(()=>{
    if((window.FactSEO?.entry() || location.hash.slice(1).split('?')[0])===initialAnchor)focusEditorAnchor(initialAnchor);
  });
})();
