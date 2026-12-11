import {gateway, orderKey, paymentForm} from './gateway.js';

const status = document.getElementById('payment-status');
const restart = () => { status.textContent = '결제를 다시 시작해 주세요'; };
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
      order.mode !== 'one_time' || order.pg?.provider !== 'welcomepayments' || pc?.form?.oid !== id)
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
  window.INIStdPay.pay(form.id);
  status.textContent = '웰컴페이먼츠 결제창에서 진행해 주세요.';
}
window.addEventListener('pageshow',event=>{ if (event.persisted) location.reload(); });
checkout().catch(restart);
