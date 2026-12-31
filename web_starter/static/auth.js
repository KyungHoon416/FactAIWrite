/* Firebase Auth bridge. Active only when /api/health reports accounts="firebase"
 * (the hosted service). Locally the portal keeps its in-tab trial screens.
 * The SDK comes from Firebase Hosting's same-origin reserved URLs, so the CSP
 * keeps script-src 'self'. Roles and plans come from the server, never from here. */
(() => {
  'use strict';
  const SDK = '/__/firebase/12.6.0/';
  // Existing IDs keep working before linking their real Firebase address.
  const ID_DOMAIN = 'id.factaiwrite.web.app';
  const ID_PATTERN = /^[a-z][a-z0-9_]{3,19}$/;
  const normalizeId = value => String(value || '').trim().toLowerCase();
  const idToEmail = id => normalizeId(id) + '@' + ID_DOMAIN;
  // Modern, compatibility, extended and halfwidth Hangul jamo.
  const HANGUL_JAMO = /[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\ud7b0-\ud7ff\uffa0-\uffdc]/u;
  // Count letters, allowing ordinary spaces and accents attached to a letter.
  const SIGNUP_NAME = /^(?:\p{L}[\p{Mn}\p{Mc}]* *){2,}$/u;
  function signupNameError(value) {
    const name = value.trim();
    if (!name) return '이름을 입력해 주세요.';
    return HANGUL_JAMO.test(name) || !SIGNUP_NAME.test(name.normalize('NFC'))
      ? '이름을 올바르게 입력해 주세요.' : '';
  }
  function checkedDisplayName(value) {
    const detail = signupNameError(value);
    if (detail) throw {detail};
    return value.trim();
  }
  const listeners = new Set();
  let localDemo = false, betaFree = false, auth = null, profile = null, ready = false, available = false, lastError = '';

  let signingUp = false, pendingUid = null, pendingEmailProvider = null;
  let syncGeneration = 0;
  let paymentMode = 'off';
  let socialProviders = [];
  let accountRecovery = false, accountPreview = false;
  let pendingContact = null;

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
  function checkRejoin(response, data) {
    if (response.status === 409 && response.headers?.get?.('X-Signup-Conflict') === 'rejoin') {
      const detail = typeof data?.detail === 'string' && data.detail.trim()
        ? data.detail : '탈퇴 후 7일이 지나면 다시 가입할 수 있습니다.';
      throw Object.assign(new Error(detail), {status:409, code:'signup/rejoin', detail});
    }
  }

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
    checkRejoin(response, data);
    if (response.status === 409 && response.headers?.get?.('X-Signup-Conflict') === 'username')
      throw {status:409,code:'auth/email-already-in-use'};
    if (response.status === 409 && response.headers?.get?.('X-Signup-Conflict') === 'contact-email')
      throw {status:409,code:'signup/contact-in-use',detail:'이미 사용 중인 이메일입니다.'};
    if (!response.ok) throw {status: response.status, emailProvider:response.headers?.get?.("X-Social-Email"), code:data?.code, amount:data?.amount, notice_version:data?.notice_version, detail: data?.detail || '요청을 처리하지 못했습니다.'};
    return includeHeaders ? {data, headers:response.headers} : data;
  }

  // These routes are used before sign-in. Keep account details out of URLs and logs.
  async function publicAccountRequest(path, body, signal) {
    if (!accountRecovery) throw new Error('계정 서비스를 이용할 수 없습니다.');
    const response = await fetch(path, {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
      credentials:'omit', cache:'no-store', redirect:'error', referrerPolicy:'no-referrer',
      signal:signal || AbortSignal.timeout(10000)
    });
    if (response.status === 409) checkRejoin(response, await response.json().catch(() => null));
    if (response.status === 429) throw Object.assign(new Error(messages['auth/too-many-requests']),{status:429});
    if (!response.ok) throw Object.assign(new Error('요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.'),{status:response.status});
    return response;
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
      pendingEmailProvider = pendingUid ? error.emailProvider : null;
      profile = null;
      lastError = explain(error);
      // A suspended account or rejected token must not stay half signed in.
      if (error?.status === 401 || error?.status === 403 || error?.code === 'signup/rejoin') await auth.signOut();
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
    if (location.hash.startsWith('#login?withdraw=')) {
      const params = new URLSearchParams(location.hash.split('?')[1]);
      history.replaceState(null, '', location.pathname);
      const channel = new BroadcastChannel('withdraw-' + params.get('withdraw'));
      channel.postMessage(params.get('result'));
      channel.close();
      window.close();
      document.body.textContent = '본인 확인을 요청한 창으로 돌아가 주세요.';
      return;
    }
    ready = false;
    try {
      const health = retry
        ? await window.readServiceHealth()
        : await window.HWTServiceHealth;
      localDemo = health?.accounts === 'off' && health.mode === 'local_demo' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
      paymentMode = ['test','live'].includes(health?.payments) ? health.payments : 'off';
      betaFree = health?.beta_free === true;
      // Older session endpoints reject unknown fields. Enable all three features together.
      accountRecovery = health?.accounts === 'firebase' && health.account_recovery === true;
      accountPreview = accountRecovery && health.mode === 'account_preview' && location.hostname === '127.0.0.1';
      if (health?.accounts !== 'firebase') return;
      socialProviders = Array.isArray(health.social_login) ? health.social_login.filter(p=>p==='kakao' || p==='naver') : [];
      const config = await fetch('/__/firebase/init.json').then(r => r.ok ? r.json() : null);
      if (!config?.apiKey) return;
      if (!window.firebase?.initializeApp) await load(SDK + 'firebase-app-compat.js');
      if (!window.firebase.auth) await load(SDK + 'firebase-auth-compat.js');
      if (!window.firebase.apps.length) window.firebase.initializeApp(config);
      auth = window.firebase.auth();
      auth.languageCode = 'ko';
      const returning = new URLSearchParams(location.hash.split('?')[1]);
      const freshRedirect = location.hash.startsWith('#login?') && returning.has('social');
      let callbackError = await finishSocialRedirect();
      let restoring = !freshRedirect || !!callbackError;
      available = true;
      await new Promise(resolve => {
        auth.onAuthStateChanged(async user => {
          if (signingUp) return;
          if (pendingContact?.uid !== user?.uid) pendingContact = null;
          const restored = restoring;
          restoring = false;
          if (user) await sync(); else { profile = null; pendingUid = null; }
          // A restored Firebase identity alone is not a completed signup.
          if (restored && user && pendingUid === user.uid && auth.currentUser?.uid === user.uid) {
            await auth.signOut();
            pendingUid = null;
            lastError = '';
            location.replace('#login');
          }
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
      // The initial Firebase observer already notified the active form.
      if (!ready) { ready = true; emit(); }
    }
  }

  async function guarded(task) {
    try { return await task(); }
    catch (error) { throw Object.assign(new Error(explain(error)), {code:error?.code}); }
  }

  async function verifyWithdrawal(provider, signal) {
    const user = auth?.currentUser;
    if (!user || profile?.uid !== user.uid || profile.sign_in_provider !== provider)
      throw {detail:'로그인 계정을 확인해 주세요.'};
    if (provider === 'google.com' || provider === 'apple.com') {
      const oauth = provider === 'google.com' ? new window.firebase.auth.GoogleAuthProvider()
        : new window.firebase.auth.OAuthProvider('apple.com');
      if (provider === 'google.com') oauth.setCustomParameters({prompt:'select_account'});
      try {
        const result = await user.reauthenticateWithPopup(oauth);
        if (result.user.uid !== user.uid) throw {code:'auth/user-mismatch'};
        await user.getIdToken(true);
        // Keep the provider credential in the dialog closure until final confirmation.
        const access = result.credential?.accessToken;
        if (access) return {provider_token:access,
          ...(provider === 'apple.com' && {firebase_key:auth.app.options.apiKey})};
      } catch (error) {
        if (error.code === 'auth/user-mismatch') throw {detail:'현재 로그인한 계정과 같은 계정으로 인증해 주세요.'};
        throw error;
      }
      return;
    }
    if (!['kakao','naver'].includes(provider) || !window.BroadcastChannel)
      throw {detail:'이 브라우저에서 본인 확인을 진행할 수 없습니다.'};
    const popup = window.open('about:blank','_blank','popup,width=520,height=740');
    if (!popup) throw {code:'auth/popup-blocked'};
    let channel, timer, deadline;
    try {
      popup.opener = null;
      const data = await api('/api/account/withdrawal', {});
      if (signal.aborted || data.provider !== provider || !/^[a-f0-9]{32}$/.test(data.nonce))
        throw {detail:'본인 확인을 다시 시도해 주세요.'};
      channel = new BroadcastChannel('withdraw-' + data.nonce);
      await new Promise((resolve,reject) => {
        const cancel = () => reject({detail:'본인 확인을 취소했습니다.'});
        signal.addEventListener('abort',cancel,{once:true});
        channel.onmessage = ({data:result}) => {
          if (result === 'ok') resolve();
          else if (result === 'cancelled') cancel();
          else reject({detail:result === 'mismatch' ? '현재 로그인한 계정과 같은 계정으로 인증해 주세요.' : '본인 확인에 실패했습니다. 다시 시도해 주세요.'});
        };
        deadline = setTimeout(()=>reject({detail:'인증 시간이 지났습니다. 다시 시도해 주세요.'}),300000);
        timer = setInterval(()=>{ if (popup.closed) cancel(); },1000);
        popup.location.replace('/api/auth/'+provider+'/start?withdraw='+data.nonce);
      });
      return data.nonce;
    } finally {
      channel?.close(); clearInterval(timer); clearTimeout(deadline); popup.close();
    }
  }

  window.HWTAuth = Object.freeze({
    verifyWithdrawal: (provider,signal) => guarded(()=>verifyWithdrawal(provider,signal)),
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
      await user.getIdToken(true);
    }),
    get needsAcknowledgement() { return !!pendingUid && auth?.currentUser?.uid === pendingUid; },
    get pendingEmailProvider() { return pendingUid && !pendingContact ? pendingEmailProvider : null; },
    saveSocialEmail: (uid, agreed) => guarded(async () => {
      if (!uid || uid !== auth.currentUser?.uid || uid !== profile?.uid) throw {detail:'로그인 상태를 확인해 주세요.'};
      const data = await api('/api/session', {social_email_agreed:agreed});
      if (uid !== auth.currentUser?.uid || uid !== profile?.uid) return;
      profile = data;
      emit();
    }),
    finishSignup: (acknowledgement, emailChoice) => guarded(async () => {
      const uid = pendingUid;
      if (!uid || uid !== auth.currentUser?.uid) throw {detail:'로그인 상태를 확인해 주세요.'};
      const data = await api('/api/session', {signup_acknowledgement:acknowledgement, social_email_agreed:emailChoice,
        ...(pendingContact?.uid === uid && {contact_email:pendingContact.email, display_name:pendingContact.name,username:pendingContact.id})});
      if (uid !== auth.currentUser?.uid) return;
      pendingContact = null;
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
    signupNameError,
    get accountRecovery() { return accountRecovery; },
    get accountPreview() { return accountPreview; },
    async idAvailable(id, signal) {
      const username = normalizeId(id);
      if (!ID_PATTERN.test(username)) return false;
      const response = await publicAccountRequest('/api/auth/id-availability', {username}, signal);
      const result = await response.json();
      if (typeof result?.available !== 'boolean') throw new Error('아이디를 확인할 수 없습니다.');
      return result.available;
    },
    async emailAvailable(email, signal) {
      const response = await publicAccountRequest('/api/auth/email-availability', {contact_email:email.trim()}, signal);
      const result = await response.json();
      if (typeof result?.available !== 'boolean') throw new Error('이메일을 확인할 수 없습니다.');
      return result.available;
    },
    async sendResetLink(id, email) {
      const response = await publicAccountRequest('/api/auth/recovery/email-link',
        {username:normalizeId(id),email:email.trim().toLowerCase()});
      const result = await response.json();
      if (typeof result.sent !== 'boolean' || !Number.isInteger(result.retry_after) ||
          result.retry_after < 0 || result.retry_after > 180) throw new Error();
      return result;
    },
    async findUsername(name, email) {
      const response = await publicAccountRequest('/api/auth/recovery/id',
        {display_name:name.trim(), email:email.trim()});
      const {masked_username} = await response.json();
      // A lookup may only return a hint. Never render an unmasked identifier.
      if (masked_username === null) return null;
      if (typeof masked_username !== 'string' || !/^[a-z][a-z0-9_]{1,2}\*{4}$/.test(masked_username))
        throw new Error('아이디를 확인할 수 없습니다.');
      return masked_username;
    },
    async submitAccountInquiry(topic, email, id, message) {
      const username = normalizeId(id);
      const response = await publicAccountRequest('/api/support/guest-tickets', {
        topic, contact_email:email.trim(), message:message.trim(), ...(username && {username})
      });
      const {ticket_id} = await response.json();
      if (typeof ticket_id !== 'string' || !/^[A-Za-z0-9-]{6,40}$/.test(ticket_id))
        throw new Error('문의 접수 결과를 확인할 수 없습니다.');
      return ticket_id;
    },
    signIn: (id, password) => guarded(async () => {
      if (!ID_PATTERN.test(normalizeId(id))) throw {code: 'auth/invalid-credential'};
      try {
        await auth.signInWithEmailAndPassword(idToEmail(id), password);
      } catch (err) {
        if (!accountRecovery || !['auth/invalid-credential','auth/invalid-login-credentials','auth/user-not-found','auth/wrong-password'].includes(err.code)) throw err;
        let response;
        try {
          response = await publicAccountRequest('/api/auth/id-login',{username:normalizeId(id),password});
        } catch (error) {
          if (error.status===401) throw {code:'auth/invalid-credential'};
          throw {detail:error.message};
        }
        const {address} = await response.json();
        if (!address) throw {code:'auth/invalid-credential'};
        await auth.signInWithEmailAndPassword(address,password);
      }
    }),
    signUp: (name, id, password, acknowledgement, contactEmail) => guarded(async () => {
      name = checkedDisplayName(name);
      if (!ID_PATTERN.test(normalizeId(id))) throw {code:'auth/invalid-email'};
      if (accountRecovery && !contactEmail?.trim()) throw {detail:'이메일을 입력해 주세요.'};
      signingUp = true;
      let user;
      try {
        const email = accountRecovery ? contactEmail.trim().toLowerCase() : idToEmail(id);
        ({user} = await auth.createUserWithEmailAndPassword(email, password));
        if (accountRecovery) pendingContact = {uid:user.uid, name, email, id:normalizeId(id)};
        await user.updateProfile({displayName:name});
        const data = await api('/api/session', {display_name:name, signup_acknowledgement:acknowledgement,
          ...(accountRecovery && {contact_email:pendingContact.email,username:pendingContact.id})});
        if (user.uid !== auth.currentUser?.uid) return;
        profile = data; lastError = ''; pendingUid = null; pendingContact = null;
      } catch (error) {
        // Only roll back the new Firebase identity on an explicit signup conflict.
        // A timeout may mean the member was already saved.
        if (accountRecovery && !user && error.code==='auth/email-already-in-use')
          throw {code:'signup/contact-in-use',detail:'이미 사용 중인 이메일입니다.'};
        if (['signup/contact-in-use','signup/rejoin','auth/email-already-in-use'].includes(error.code) && user && user.uid === auth.currentUser?.uid) {
          pendingContact = null;
          pendingUid = null;
          try { await user.delete(); }
          catch { if (auth.currentUser?.uid === user.uid) await auth.signOut(); }
          user = null;
        }
        if (user && user.uid === auth.currentUser?.uid) pendingUid = user.uid;
        throw error;
      } finally {
        signingUp = false;
        if (user) emit();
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
    resendVerification: () => guarded(async () => { await auth.currentUser.sendEmailVerification(); }),
    refresh: () => guarded(async () => {
      await auth.currentUser?.reload();
      await auth.currentUser?.getIdToken(true);
      await sync(); emit();
    }),
    saveRecoveryEmail: (email, password) => guarded(async () => {
      const user = auth?.currentUser;
      if (!user || !profile?.username) throw {detail:'아이디로 다시 로그인해 주세요.'};
      const credential = window.firebase.auth.EmailAuthProvider.credential(user.email, password);
      await user.reauthenticateWithCredential(credential);
      await user.getIdToken(true);
      if (user.uid !== auth.currentUser?.uid) throw {detail:'로그인 상태를 확인해 주세요.'};
      if (typeof profile.reset_email_linked === 'boolean') {
        if (user.email.toLowerCase()===email.trim().toLowerCase()) throw {detail:'이미 연결된 이메일입니다.'};
        const address=email.trim().toLowerCase();
        const check=await api('/api/account/recovery-email/check',{contact_email:address});
        if (check?.available!==true || user.uid!==auth.currentUser?.uid) throw {detail:'이메일을 확인하지 못했습니다.'};
        await user.verifyBeforeUpdateEmail(address);
        return {verificationSent:true};
      }
      const result = await api('/api/account/recovery-email', {contact_email:email.trim()}, 'PUT');
      if (user.uid !== profile?.uid || result?.has_recovery_email !== true)
        throw {detail:'이메일 등록 상태를 확인해 주세요.'};
      profile = {...profile, has_recovery_email:true};
      emit();
    }),
    updateName: name => guarded(async () => {
      name = checkedDisplayName(name);
      profile = {...profile, ...await api('/api/account/profile', {display_name: name})};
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
      if (auth?.currentUser) return (await api('/api/account/plans', null, 'GET')).plans;
      const response = await fetch('/api/plans');
      if (!response.ok) throw {detail: '요금제 정보를 불러오지 못했습니다.'};
      return (await response.json()).plans;
    }),
  });

  init();
})();
