import {gateway, orderKey, paymentForm} from './gateway.js';

const status = document.getElementById('payment-status');
const main = document.querySelector('main');
const embedded = window.parent !== window;
function closeWindow() {
  if (embedded) window.parent.postMessage('welcome:close',location.origin);
}
function restart() {
  main.hidden = false;
  status.textContent = embedded ? '결제창을 열지 못했습니다. 창을 닫고 다시 시도해 주세요.' : '결제를 다시 시작해 주세요';
  main.querySelector('a').hidden = embedded;
}
async function checkout() {
  const id = new URLSearchParams(location.hash.slice(1)).get('order');
  if (!id) return restart();
  const key = orderKey(id);
  const raw = sessionStorage.getItem(key);
  sessionStorage.removeItem(key);
  if (!raw) return restart();
  const {order,savedAt} = JSON.parse(raw);
  const age = Date.now()-savedAt;
  const pc = order?.pg?.pc;
  if (!Number.isFinite(savedAt) || age < 0 || age >= 30*60*1000 || order.order_id !== id ||
      order.test || order.mode !== 'one_time' || order.pg?.provider !== 'welcomepayments' || pc?.form?.oid !== id)
    return restart();
  const urls = gateway(order.pg.env);
  if (pc.script_url !== urls.script || pc.close_script_url !== urls.close) return restart();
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
  // The SDK removes its modal when the PG's own close control calls viewOff().
  let modal;
  const watch = new MutationObserver(() => {
    if (modal && !modal.isConnected) {
      watch.disconnect();
      closeWindow();
      return;
    }
    modal = document.getElementById('inicisModalDiv');
    if (modal && modal.getClientRects().length) main.hidden = true;
  });
  watch.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['style','class']});
  window.INIStdPay.pay(form.id);
  window.setTimeout(() => {
    if (!main.hidden) {
      watch.disconnect();
      restart();
    }
  }, 20000);
}
window.addEventListener('keydown',event=>{ if (event.key === 'Escape') closeWindow(); });
window.addEventListener('pageshow',event=>{ if (event.persisted) location.reload(); });
checkout().catch(restart);
