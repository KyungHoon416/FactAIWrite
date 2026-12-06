/* Firebase Auth bridge. Active only when /api/health reports accounts="firebase"
 * (the hosted service). Locally the portal keeps its in-tab trial screens.
 * The SDK comes from Firebase Hosting's same-origin reserved URLs, so the CSP
 * keeps script-src 'self'. Roles and plans come from the server, never from here. */
(() => {
  'use strict';
  const SDK = '/__/firebase/12.6.0/';
  const listeners = new Set();
  let auth = null, profile = null, ready = false, available = false, lastError = '';

  const messages = {
    'auth/invalid-credential': '이메일 또는 비밀번호가 올바르지 않습니다.',
    'auth/invalid-login-credentials': '이메일 또는 비밀번호가 올바르지 않습니다.',
    'auth/wrong-password': '이메일 또는 비밀번호가 올바르지 않습니다.',
    'auth/user-not-found': '이메일 또는 비밀번호가 올바르지 않습니다.',
    'auth/invalid-email': '이메일 형식을 확인해 주세요.',
    'auth/email-already-in-use': '이미 가입된 이메일입니다. 로그인해 주세요.',
    'auth/weak-password': '비밀번호를 8자 이상으로 입력해 주세요.',
    'auth/too-many-requests': '시도가 많아 잠시 제한되었습니다. 잠시 후 다시 시도해 주세요.',
    'auth/network-request-failed': '네트워크 연결을 확인해 주세요.',
    'auth/popup-closed-by-user': '로그인 창이 닫혔습니다.',
    'auth/cancelled-popup-request': '로그인 창이 닫혔습니다.',
    'auth/popup-blocked': '브라우저가 로그인 창을 막았습니다. 팝업을 허용해 주세요.',
    'auth/operation-not-allowed': '이 로그인 방식은 아직 사용할 수 없습니다.',
    'auth/configuration-not-found': '로그인 기능을 준비 중입니다. 잠시 후 다시 시도해 주세요.',
    'auth/user-disabled': '이용이 제한된 계정입니다.',
    'auth/account-exists-with-different-credential': '같은 이메일로 다른 방식으로 가입한 계정이 있습니다.',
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

  async function api(path, body, method = 'POST') {
    const user = auth?.currentUser;
    if (!user) throw {detail: '로그인이 필요합니다.', status: 401};
    const token = await user.getIdToken();
    const response = await fetch(path, {
      method, headers: {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token},
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
    let data = null;
    try { data = await response.json(); } catch (_) { data = null; }
    if (!response.ok) throw {status: response.status, detail: data?.detail || '요청을 처리하지 못했습니다.'};
    return data;
  }

  async function sync() {
    try {
      profile = await api('/api/session', {});
      lastError = '';
    } catch (error) {
      profile = null;
      lastError = explain(error);
      // A suspended account or rejected token must not stay half signed in.
      if (error?.status === 401 || error?.status === 403) await auth.signOut();
    }
  }

  async function init() {
    try {
      const health = await fetch('/api/health').then(r => r.ok ? r.json() : null);
      if (health?.accounts !== 'firebase') return;
      const config = await fetch('/__/firebase/init.json').then(r => r.ok ? r.json() : null);
      if (!config?.apiKey) return;
      await load(SDK + 'firebase-app-compat.js');
      await load(SDK + 'firebase-auth-compat.js');
      window.firebase.initializeApp(config);
      auth = window.firebase.auth();
      auth.languageCode = 'ko';
      available = true;
      await new Promise(resolve => {
        auth.onAuthStateChanged(async user => {
          if (user) await sync(); else profile = null;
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
    get available() { return available; },
    get ready() { return ready; },
    get profile() { return profile; },
    get user() { return auth?.currentUser || null; },
    get error() { return lastError; },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    signIn: (email, password) => guarded(async () => {
      await auth.signInWithEmailAndPassword(email, password);
    }),
    signUp: (name, email, password) => guarded(async () => {
      const {user} = await auth.createUserWithEmailAndPassword(email, password);
      await user.updateProfile({displayName: name});
      await user.sendEmailVerification();
      profile = await api('/api/session', {display_name: name});
      emit();
    }),
    signInWithGoogle: () => guarded(async () => {
      await auth.signInWithPopup(new window.firebase.auth.GoogleAuthProvider());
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
