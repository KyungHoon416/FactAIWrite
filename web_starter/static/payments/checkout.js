import {gateway, orderKey, paymentForm} from './gateway.js';

const status = document.getElementById('payment-status');
const summary = document.getElementById('payment-summary');
const help = document.getElementById('payment-help');
const actions = document.getElementById('payment-actions');
const result = document.getElementById('payment-result');
const id = new URLSearchParams(location.hash.slice(1)).get('order');
const validId = /^[A-Za-z0-9_-]{1,64}$/.test(id || '');

function showActions(title) {
  status.textContent = title;
  help.textContent = validId
    ? '인증을 마쳤다면 다시 결제하지 말고 주문 상태를 먼저 확인해 주세요.'
    : '요금제에서 이용권을 선택해 주세요.';
  if (validId) {
    result.href = '/pages/billing/#billing?payment=' + encodeURIComponent(id);
    result.hidden = false;
  }
  actions.hidden = false;
}

async function checkout() {
  if (window !== window.top || !validId) return showActions('결제를 다시 시작해 주세요');
  const key = orderKey(id);
  const raw = sessionStorage.getItem(key);
  sessionStorage.removeItem(key);
  if (!raw) return showActions('결제 요청 정보를 찾을 수 없습니다.');
  const {order,savedAt} = JSON.parse(raw);
  const age = Date.now() - savedAt;
  const pc = order?.pg?.pc;
  if (!Number.isFinite(savedAt) || age < 0 || age >= 30*60*1000 || order.order_id !== id ||
      order.test || order.mode !== 'one_time' || order.pg?.provider !== 'welcomepayments' || pc?.form?.oid !== id)
    return showActions('결제를 다시 시작해 주세요');
  const urls = gateway(order.pg.env);
  if (pc.script_url !== urls.script || pc.close_script_url !== urls.close ||
      pc.form.returnUrl !== location.origin + '/api/payments/welcome/return' ||
      pc.form.closeUrl !== location.origin + '/payments/close.html' ||
      !Number.isSafeInteger(order.amount) || order.amount <= 0 || String(order.amount) !== pc.form.price)
    return showActions('주문 정보를 확인할 수 없습니다.');

  summary.textContent = pc.form.goodname + ' · ' + order.amount.toLocaleString('ko-KR') + '원';
  summary.hidden = false;
  sessionStorage.setItem('welcome-close-env',order.pg.env);
  const form = paymentForm(pc.form);
  form.id = 'welcome-pay-form';
  document.body.append(form);
  await new Promise((resolve,reject)=>{
    const script = document.createElement('script');
    script.onload = resolve;
    script.onerror = reject;
    script.src = urls.script;
    document.head.append(script);
  });

  // The SDK owns the sole payment iframe and the popup it opens. Do not remove
  // the frame or navigate away on an intermediate wallet/iframe load.
  let modal;
  const watch = new MutationObserver(() => {
    if (modal && !modal.isConnected) {
      watch.disconnect();
      sessionStorage.removeItem('welcome-close-env');
      showActions('결제창이 닫혔습니다.');
      return;
    }
    if (!modal) {
      modal = document.getElementById('inicisModalDiv');
      if (modal) status.textContent = '웰컴페이먼츠에서 결제를 진행해 주세요.';
    }
  });
  watch.observe(document.body,{childList:true,subtree:true});
  try {
    window.INIStdPay.pay(form.id);
  } catch (error) {
    watch.disconnect();
    throw error;
  }
  window.setTimeout(() => {
    if (!modal) {
      watch.disconnect();
      showActions('결제창을 열지 못했습니다.');
    }
  }, 20000);
}

window.addEventListener('pagehide',()=>sessionStorage.removeItem('welcome-close-env'));
window.addEventListener('pageshow',event=>{ if (event.persisted) location.reload(); });
checkout().catch(()=>showActions('결제창을 열지 못했습니다.'));
