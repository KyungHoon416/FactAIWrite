/* Firebase Auth bridge. Active only when /api/health reports accounts="firebase"
 * (the hosted service). Locally the portal keeps its in-tab trial screens.
 * The SDK comes from Firebase Hosting's same-origin reserved URLs, so the CSP
 * keeps script-src 'self'. Roles and plans come from the server, never from here. */
(() => {
  'use strict';
  const SDK = '/__/firebase/12.6.0/';
  // Sign-in is by ID + password. Firebase Auth needs an email-shaped identifier,
  // so an ID maps to <id>@ID_DOMAIN. No mail is ever sent to these addresses.
  const ID_DOMAIN = 'id.factaiwrite.web.app';
  const ID_PATTERN = /^[a-z][a-z0-9_]{3,19}$/;
  const normalizeId = value => String(value || '').trim().toLowerCase();
  const idToEmail = id => normalizeId(id) + '@' + ID_DOMAIN;
  const listeners = new Set();
  let localDemo = false, betaFree = false, auth = null, profile = null, ready = false, available = false, lastError = '';

  let signingUp = false, pendingUid = null;
  let syncGeneration = 0;
  let paymentMode = 'off';
  let socialProviders = [];

  const messages = {
    'auth/invalid-credential': '아이디 또는 비밀번호가 올바르지 않습니다.',
    'auth/invalid-login-credentials': '아이디 또는 비밀번호가 올바르지 않습니다.',
    'auth/wrong-password': '아이디 또는 비밀번호가 올바르지 않습니다.',
    'auth/user-not-found': '아이디 또는 비밀번호가 올바르지 않습니다.',
    'auth/invalid-email': '아이디 형식을 확인해 주세요.',
    'auth/email-already-in-use': '이미 사용 중인 아이디입니다. 다른 아이디를 입력해 주세요.',
    'auth/weak-password': '비밀번호를 8자 이상으로 입력해 주세요.',
    'auth/too-many-requests': '시도가 많아 잠시 제한되었습니다. 잠시 후 다시 시도해 주세요.',
    'auth/network-request-failed': '네트워크 연결을 확인해 주세요.',
    'auth/popup-closed-by-user': '로그인을 취소했습니다.',
    'auth/cancelled-popup-request': '로그인을 취소했습니다.',
    'auth/popup-blocked': '브라우저가 로그인 창을 막았습니다. 팝업을 허용해 주세요.',
    'auth/operation-not-allowed': '이 로그인 방식은 아직 사용할 수 없습니다.',
    'auth/requires-recent-login': '보안을 위해 다시 로그인한 뒤 변경해 주세요.',
    'auth/configuration-not-found': '로그인 기능을 준비 중입니다. 잠시 후 다시 시도해 주세요.',
    'auth/user-disabled': '이용이 제한된 계정입니다.',
    'auth/account-exists-with-different-credential': '이미 다른 로그인 방식으로 가입된 이메일입니다.',
  };
  const explain = error => messages[error?.code] || error?.detail || '요청을 처리하지 못했습니다. 다시 시도해 주세요.';

  function emit() { listeners.forEach(fn => { try { fn(); } catch (_) { /* listener errors stay local */ } }); }

  function load(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src; script.onload = resolve; script.onerror = reject;
      document.head.append(script);
    });
  }

  async function api(path, body, method = 'POST', includeHeaders = false) {
    const user = auth?.currentUser;
    if (!user) throw {detail: '로그인이 필요합니다.', status: 401};
    const token = await user.getIdToken();
    const response = await fetch(path, {
      method, headers: {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token},
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
    let data = null;
    try { data = await response.json(); } catch (_) { data = null; }
    if (!response.ok) throw {status: response.status, code:data?.code, amount:data?.amount, notice_version:data?.notice_version, detail: data?.detail || '요청을 처리하지 못했습니다.'};
    return includeHeaders ? {data, headers:response.headers} : data;
  }

  async function sync() {
    const uid = auth.currentUser?.uid, generation = ++syncGeneration;
    try {
      const data = await api('/api/session', {});
      if (generation !== syncGeneration || uid !== auth.currentUser?.uid) return;
      pendingUid = null;
      profile = data;
      lastError = '';
    } catch (error) {
      if (generation !== syncGeneration || uid !== auth.currentUser?.uid) return;
      pendingUid = error?.status === 428 ? uid : null;
      profile = null;
      lastError = explain(error);
      // A suspended account or rejected token must not stay half signed in.
      if (error?.status === 401 || error?.status === 403) await auth.signOut();
    }
  }

  async function finishSocialRedirect() {
    if (!location.hash.startsWith('#login?')) return;
    const params = new URLSearchParams(location.hash.slice('#login?'.length));
    if (!params.has('social') && !params.has('social_error')) return;
    const provider = params.get('social'), error = params.get('social_error');
    params.delete('social');
    params.delete('social_error');
    // Claim this one-use callback before the first await, including on refresh.
    history.replaceState(history.state, '', location.pathname + location.search + '#login' + (params.size ? '?' + params : ''));
    const failed = '로그인에 실패했습니다. 다시 시도해 주세요.';
    if (error !== null) return error === 'cancelled' ? '로그인을 취소했습니다.' : failed;
    if (!['kakao','naver'].includes(provider)) return failed;
    try {
      const response = await fetch('/api/auth/social/exchange', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:'{}',
        credentials:'same-origin', cache:'no-store', redirect:'error'
      });
      if (!response.ok) return failed;
      const data = await response.json();
      if (data.provider !== provider || typeof data.custom_token !== 'string' || !data.custom_token) return failed;
      await auth.signInWithCustomToken(data.custom_token);
    } catch (failure) {
      return messages[failure?.code] || failed;
    }
  }

  async function init(retry = false) {
    ready = false;
    try {
      const health = retry
        ? await window.readServiceHealth()
        : await window.HWTServiceHealth;
      localDemo = health?.accounts === 'off' && health.mode === 'local_demo' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
      paymentMode = ['test','live'].includes(health?.payments) ? health.payments : 'off';
      betaFree = health?.beta_free === true;
      if (health?.accounts !== 'firebase') return;
      socialProviders = Array.isArray(health.social_login) ? health.social_login.filter(p=>p==='kakao' || p==='naver') : [];
      const config = await fetch('/__/firebase/init.json').then(r => r.ok ? r.json() : null);
      if (!config?.apiKey) return;
      if (!window.firebase?.initializeApp) await load(SDK + 'firebase-app-compat.js');
      if (!window.firebase.auth) await load(SDK + 'firebase-auth-compat.js');
      if (!window.firebase.apps.length) window.firebase.initializeApp(config);
      auth = window.firebase.auth();
      auth.languageCode = 'ko';
      let callbackError = await finishSocialRedirect();
      available = true;
      await new Promise(resolve => {
        auth.onAuthStateChanged(async user => {
          if (signingUp) return;
          if (user) await sync(); else { profile = null; pendingUid = null; }
          if (callbackError) {
            lastError = callbackError;
            window.dispatchEvent(new CustomEvent('hwt-social-error',{detail:callbackError}));
            callbackError = null;
          }
          ready = true; emit(); resolve();
        });
      });
    } catch (_) {
      available = false;
    } finally {
      ready = true; emit();
    }
  }

  async function guarded(task) {
    try { return await task(); }
    catch (error) { throw new Error(explain(error)); }
  }

  window.HWTAuth = Object.freeze({
    api,
    get paymentMode() { return paymentMode; },
    retryInit: () => ready && !available && !localDemo ? init(true) : Promise.resolve(),
    get localDemo() { return localDemo; },
    get betaFree() { return betaFree; },
    reauthenticate: password => guarded(async () => {
      const user = auth?.currentUser;
      if (!user) throw {detail:'로그인이 필요합니다.'};
      const credential = window.firebase.auth.EmailAuthProvider.credential(user.email,password);
      await user.reauthenticateWithCredential(credential);
    }),
    get needsAcknowledgement() { return !!pendingUid && auth?.currentUser?.uid === pendingUid; },
    finishSignup: acknowledgement => guarded(async () => {
      const uid = pendingUid;
      if (!uid || uid !== auth.currentUser?.uid) throw {detail:'로그인 상태를 확인해 주세요.'};
      const data = await api('/api/session', {signup_acknowledgement:acknowledgement});
      if (uid !== auth.currentUser?.uid) return;
      profile = data; pendingUid = null; lastError = ''; emit();
    }),
    supportsSocial: provider => socialProviders.includes(provider),
    get available() { return available; },
    get ready() { return ready; },
    get profile() { return profile; },
    get user() { return auth?.currentUser || null; },
    get error() { return lastError; },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    idPattern: ID_PATTERN,
    validId: id => ID_PATTERN.test(normalizeId(id)),
    signIn: (id, password) => guarded(async () => {
      if (!ID_PATTERN.test(normalizeId(id))) throw {code: 'auth/invalid-credential'};
      await auth.signInWithEmailAndPassword(idToEmail(id), password);
    }),
    signUp: (name, id, password, acknowledgement) => guarded(async () => {
      if (!ID_PATTERN.test(normalizeId(id))) throw {code:'auth/invalid-email'};
      signingUp = true;
      let user;
      try {
        ({user} = await auth.createUserWithEmailAndPassword(idToEmail(id), password));
        await user.updateProfile({displayName:name});
        const data = await api('/api/session', {display_name:name, signup_acknowledgement:acknowledgement});
        if (user.uid !== auth.currentUser?.uid) return;
        profile = data; lastError = ''; pendingUid = null;
      } catch (error) {
        if (user && user.uid === auth.currentUser?.uid) pendingUid = user.uid;
        throw error;
      } finally {
        signingUp = false; emit();
      }
    }),
    signInWithGoogle: () => guarded(async () => {
      await auth.signInWithPopup(new window.firebase.auth.GoogleAuthProvider());
    }),
    signInWithApple: () => guarded(async () => {
      const provider = new window.firebase.auth.OAuthProvider('apple.com');
      provider.addScope('email');
      provider.addScope('name');
      provider.setCustomParameters({locale: 'ko_KR'});
      try {
        await auth.signInWithPopup(provider);
      } catch (error) {
        if (error?.code === 'auth/operation-not-allowed') throw {detail:'Apple 로그인을 사용할 수 없습니다.'};
        throw error;
      }
    }),
    resetPassword: email => guarded(async () => { await auth.sendPasswordResetEmail(email); }),
    resendVerification: () => guarded(async () => { await auth.currentUser.sendEmailVerification(); }),
    refresh: () => guarded(async () => {
      await auth.currentUser?.reload();
      await auth.currentUser?.getIdToken(true);
      await sync(); emit();
    }),
    updateName: name => guarded(async () => {
      profile = await api('/api/account/profile', {display_name: name});
      await auth.currentUser.updateProfile({displayName: name});
      emit();
    }),
    changePassword: (current, next) => guarded(async () => {
      const user = auth.currentUser;
      if (!user) throw {detail: '로그인이 필요합니다.'};
      const credential = window.firebase.auth.EmailAuthProvider.credential(user.email, current);
      await user.reauthenticateWithCredential(credential);
      await user.updatePassword(next);
      profile = await api('/api/account/password-changed', {});
      emit();
    }),
    signOut: everywhere => guarded(async () => {
      if (everywhere) await api('/api/auth/logout', {});
      await auth.signOut();
    }),
    plans: () => guarded(async () => {
      const response = await fetch('/api/plans');
      if (!response.ok) throw {detail: '요금제 정보를 불러오지 못했습니다.'};
      return (await response.json()).plans;
    }),
  });

  init();
})();
