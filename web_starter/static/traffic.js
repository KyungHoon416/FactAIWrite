// First-party, opt-in activity counts. Never serialize a DOM node, label, UID or raw URL.
(async () => {
  'use strict';
  const key = 'factaiwrite.traffic.v1';
  function forget() { try { sessionStorage.removeItem(key); } catch (_) {} }
  const label = document.getElementById('traffic-consent');
  const health = await window.HWTServiceHealth;
  if (!label || health?.traffic_collection !== true || health.traffic_version !== 1 ||
      navigator.globalPrivacyControl === true || navigator.doNotTrack === '1') { forget(); return; }
  const auth = window.HWTAuth;
  if (!auth || !crypto.randomUUID) return;
  const input = label.querySelector('input'), timeout = 30 * 60 * 1000;
  const pages = new Set('home about help editor result models login signup account history pricing billing usage settings privacy support error'.split(' '));
  function route() {
    const raw = window.FactSEO.entry();
    return ['guide','analysis','source'].includes(raw) ? 'editor' : pages.has(raw) ? raw : 'error';
  }
  function attribution() {
    const q = new URLSearchParams(location.search), medium = (q.get('utm_medium') || '').toLowerCase();
    if (['cpc','ppc','paid','paid_social','display','cpm'].includes(medium)) return 'paid_campaign';
    if (medium === 'email') return 'email';
    const channel = (q.get('utm_source') || '').toLowerCase();
    if (channel) return ['google','naver','daum','instagram','facebook','kakao','youtube','bing','newsletter'].includes(channel) ? channel : 'other_campaign';
    if (!document.referrer) return 'direct_or_unknown';
    try {
      const url = new URL(document.referrer);
      if (!['http:', 'https:'].includes(url.protocol) || url.origin === location.origin) return 'direct_or_unknown';
      for (const [domain, name] of Object.entries({'google.com':'google','google.co.kr':'google','naver.com':'naver','daum.net':'daum',
        'instagram.com':'instagram','facebook.com':'facebook','kakao.com':'kakao','youtube.com':'youtube','youtu.be':'youtube','bing.com':'bing'})) {
        if (url.hostname === domain || url.hostname.endsWith('.' + domain)) return name;
      }
      return 'other_referral';
    } catch (_) { return 'direct_or_unknown'; }
  }
  const incoming = attribution();
  const sources = new Set('google naver daum instagram facebook kakao youtube bing newsletter paid_campaign email other_campaign other_referral direct_or_unknown'.split(' '));
  const ids = new Set('review accept clear example generation-example pick copy share-stats all none restore-original jump-suggestions auth-submit change-password-submit confirm-real-logout rename-document reopen-document download-document'.split(' '));
  const named = new Map(Object.entries({'로그아웃':'sign_out','제목 수정':'rename_document','이름 변경':'rename_account',
    '삭제':'delete','보기':'view','회원 탈퇴':'close_account','편집문 TXT 다운로드':'download_text','편집기에서 다시 열기':'reopen_editor',
    '검색 조건 초기화':'clear_search','취소':'cancel','새로고침':'refresh','연결 다시 확인':'reconnect','다시 시도':'retry','상세 보기 ↗':'open_document',
    '×':'close_dialog','저장':'save_name','영구 삭제 및 탈퇴':'confirm_close_account','통계 전송':'send_feedback','삭제하고 철회':'revoke_consent','동의하기':'give_consent','동의 철회':'manage_consent','동의 안내 보기':'manage_consent','문서 더 보기':'more_documents','저장하고 적용':'save_settings','문의 접수':'submit_ticket','삭제 요청 접수':'submit_deletion'}));
  for(const id of 'desk-menu sample-back sample-cancel sample-retry sample-show-result sample-to-choices sample-to-preview login-close account-tab-general account-tab-plan account-tab-billing account-tab-marketing account-tab-privacy account-tab-security account-tab-support'.split(' '))ids.add(id);
  const links=new Map(Object.entries({'#login?find=id':'find_id','#login?find=password':'find_password',
    '/terms.html':'policy_terms','/privacy-policy.html':'policy_privacy','/payment-refund.html':'policy_refund',
    '/notices/signup.html':'policy_signup','/notices/marketing.html':'policy_marketing','/notices/advertising.html':'policy_advertising'}));
  for(const [label,key] of Object.entries({'횟수권 구매하기':'buy_pack','로그인 후 구매하기':'buy_plan','구매하기':'buy_plan',
    '횟수권 자세히 보기':'price_details','계정 확인':'check_account','비밀번호 변경':'reset_password'}))named.set(label,key);
  function action(b) {
    if (b.tagName === 'A') {
      const href=b.getAttribute('href')||'';
      if(b.classList?.contains('fa-open'))return 'editor_top';
      if(b.classList?.contains('fa-go')&&!b.closest('.fa-copy'))return 'editor_bottom';
      if(links.has(href))return links.get(href);
      if(links.has(href.split('#')[0]))return links.get(href.split('#')[0]);
      const hash = href.match(/^(?:#|\/pages\/)([a-z]+)(?:\?|\/?$)/)?.[1];
      return pages.has(hash) || ['source','analysis','guide'].includes(hash) ? 'open_' + hash : 'other_link';
    }
    if(['resume','blog','slides','paper'].includes(b.dataset?.example))return 'demo_'+b.dataset.example;
    if(['google','apple','naver','kakao'].includes(b.dataset?.provider))return 'login_'+b.dataset.provider;
    if(b.id==='auth-submit')return route()==='signup'?'signup_submit':'login_submit';
    if (ids.has(b.id)) return b.id;
    if(b.classList.contains('fa-style'))return 'demo_style';
    if(b.classList.contains('fa-check'))return 'demo_spacing';
    if(b.classList.contains('fa-motion'))return 'motion';
    if (b.classList.contains('portal-document-title') || b.dataset.action === 'open-document') return 'open_document';
    if (b.classList.contains('edit-location')) return 'locate_edit';
    if (b.classList.contains('diagnostic-chip')) return 'locate_term';
    return named.get(b.textContent.trim()) || (b.type === 'submit' ? 'other_submit' : 'other_button');
  }

  let agreed = false, session = null, lastPage = null, previous = '', epoch = 0, initialized = false;
  function save() { try { sessionStorage.setItem(key, JSON.stringify(session)); } catch (_) {} }
  function restore() {
    try {
      const s = JSON.parse(sessionStorage.getItem(key));
      if (!s || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s.id) ||
          !Number.isSafeInteger(s.last) || !sources.has(s.source)) return;
      agreed = true; session = s;
    } catch (_) {}
  }
  function post(kind, page, button) {
    const user = auth.user, generation = epoch;
    const payload = {version:1, event_id:crypto.randomUUID(), session_id:session.id, consent_version:1,
      kind, page, source:session.source, ...(button ? {action:button} : {})};
    (async () => {
      const headers = {'Content-Type':'application/json'};
      if (user) headers.Authorization = 'Bearer ' + await user.getIdToken();
      if (!agreed || generation !== epoch || user !== auth.user) return;
      await fetch('/api/traffic/events', {method:'POST', credentials:'omit', referrerPolicy:'no-referrer', redirect:'error', keepalive:true,
        headers, body:JSON.stringify(payload)});
    })().catch(() => {}); // Analytics must never interrupt editing or reclassify a member as a guest.
  }
  function record(kind, button) {
    if (!agreed || !auth.ready || !auth.available || auth.profile?.role === 'admin') return;
    const now = Date.now(), page = route();
    const fresh = !session || now - session.last >= timeout || now < session.last;
    if (fresh) {
      session = {id:crypto.randomUUID(), last:now, source:incoming};
      lastPage = null;
    }
    session.last = now; save();
    if (fresh) post('session_start', page);
    if (kind === 'page_view') {
      if (page === lastPage) return;
      lastPage = page;
    }
    post(kind, page, button);
  }
  function clear() { agreed = false; epoch++; session = null; lastPage = null; previous = ''; forget(); }
  function ready() {
    if (!auth.ready || !auth.available || auth.profile?.role === 'admin') {
      if (auth.profile?.role === 'admin') { clear(); initialized = false; }
      label.hidden = true; return;
    }
    label.hidden = false;
    if (initialized) return;
    initialized = true; restore(); input.checked = agreed;
    if (agreed) record('page_view');
  }
  input.addEventListener('change', () => {
    clear();
    if (input.checked) { agreed = true; record('page_view'); }
  });
  window.addEventListener('hashchange', () => record('page_view'));
  window.addEventListener('pageshow', e => { if (e.persisted) { lastPage = null; record('page_view'); } });
  document.addEventListener('click', e => {
    if (!agreed || !e.isTrusted) return;
    const b = e.target.closest?.('button,a[href],input[type=submit]');
    if (b && !b.disabled) record('click', action(b));
  }, true);
  window.addEventListener('hwt-insights', e => {
    if (!agreed) return;
    const state = e.detail?.state;
    if (state !== previous && ['reviewed','confirmed'].includes(state)) record('milestone', state);
    previous = state;
  });
  auth.onChange(ready); ready();
})();
