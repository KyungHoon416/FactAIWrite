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

// The wallet popup must find the PG iframe as a direct child of the merchant
// window. Run the SDK only in the dedicated, top-level FactAI checkout.
export function openCardWindow(order, beforeOpen) {
  const {pg, order_id:id} = order;
  const urls = gateway(pg?.env);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id || '') || order.test || order.mode !== 'one_time' ||
      pg.provider !== 'welcomepayments' || pg.pc?.script_url !== urls.script ||
      pg.pc.close_script_url !== urls.close || pg.pc.form?.oid !== id)
    throw new Error('결제창 주소와 주문 정보를 확인해 주세요.');
  const key = orderKey(id);
  try {
    sessionStorage.setItem(key, JSON.stringify({order,savedAt:Date.now()}));
    beforeOpen();
    location.assign('/payments/checkout.html#order=' + encodeURIComponent(id));
  } catch (error) {
    sessionStorage.removeItem(key);
    throw error;
  }
}
