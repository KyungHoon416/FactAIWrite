export function gateway(env) {
  // Test orders have different credentials and must never be sent to the live PG.
  if (env !== 'live') throw new Error('실결제용 주문만 사용할 수 있습니다.');
  const scripts = 'https://stdpay.paywelcome.co.kr/stdjs/';
  return {
    script:scripts+'INIStdPay.js',
    close:scripts+'INIStdPay_close.js',
    action:'https://mobile.paywelcome.co.kr/smart/wcard/'
  };
}

export function paymentForm(fields) {
  const form = document.createElement('form');
  form.method = 'POST';
  form.hidden = true;
  for (const [name,value] of Object.entries(fields)) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.append(input);
  }
  return form;
}

export const orderKey = id => 'welcome-order:'+id;

// Keep the portal's CSP strict. Only the same-origin child runs the PG SDK.
export function openCardWindow(order, beforeOpen) {
  const {pg, order_id:id} = order;
  const urls = gateway(pg?.env);
  if (!id || order.test || order.mode !== 'one_time' || pg.provider !== 'welcomepayments' ||
      pg.pc?.script_url !== urls.script || pg.pc.close_script_url !== urls.close ||
      pg.pc.form?.oid !== id) throw new Error('결제창 주소와 주문 정보를 확인해 주세요.');
  const key = orderKey(id);
  if (document.getElementById('welcome-checkout')) throw new Error('결제창이 이미 열려 있습니다.');
  const dialog = document.createElement('dialog');
  dialog.id = 'welcome-checkout';
  dialog.setAttribute('aria-label','웰컴페이먼츠 카드 결제');
  const frame = document.createElement('iframe');
  frame.title = '웰컴페이먼츠 결제창';
  frame.src = '/payments/checkout.html#order=' + encodeURIComponent(id);
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '결제창 닫기';
  dialog.append(frame,close);

  const listeners = new AbortController();
  const options = {signal:listeners.signal};
  function dismiss() {
    listeners.abort();
    dialog.close();
    dialog.remove();
    sessionStorage.removeItem(key);
    sessionStorage.removeItem('welcome-close-env');
  }
  function checkResult() {
    dismiss();
    // Billing reads the order from the server. Never trust a frame's payment status.
    location.assign('/pages/billing/#billing?payment=' + encodeURIComponent(id));
  }
  let loaded = false;
  frame.addEventListener('load', () => {
    // Some PG flows navigate the host frame back to billing instead of the top window.
    if (loaded) return checkResult();
    loaded = true;
  }, options);
  window.addEventListener('message', event => {
    if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
    if (event.data === 'welcome:close') dismiss();
  }, options);
  close.addEventListener('click', dismiss, options);
  dialog.addEventListener('cancel', dismiss, options);
  window.addEventListener('pagehide', dismiss, options);
  window.addEventListener('hashchange', dismiss, options);
  try {
    sessionStorage.setItem(key, JSON.stringify({order,savedAt:Date.now()}));
    beforeOpen();
    document.body.append(dialog);
    dialog.showModal();
  } catch (error) {
    dismiss();
    throw error;
  }
}
