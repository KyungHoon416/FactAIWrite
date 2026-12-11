window.launchPayment = async function launchPayment(order, beforeOpen) {
  const {gateway, orderKey, paymentForm} = await import('/payments/gateway.js');
  const pg = order.pg;
  if (pg?.provider !== 'welcomepayments' || pg.env !== window.HWTAuth.paymentMode)
    throw new Error('결제 환경을 다시 확인해 주세요.');
  const urls = gateway(pg.env);
  const mobileDevice = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (order.mode === 'one_time' && !mobileDevice && pg.pc) {
    if (pg.pc.script_url !== urls.script || pg.pc.close_script_url !== urls.close)
      throw new Error('결제창 주소를 확인할 수 없습니다.');
    sessionStorage.setItem(orderKey(order.order_id),JSON.stringify({order,savedAt:Date.now()}));
    try {
      beforeOpen();
      location.assign('/payments/checkout.html#order='+encodeURIComponent(order.order_id));
    } catch (error) {
      sessionStorage.removeItem(orderKey(order.order_id));
      throw error;
    }
    return;
  }
  if (pg.mobile.action !== urls.action) throw new Error('모바일 결제창 주소를 확인할 수 없습니다.');
  const form = paymentForm(pg.mobile.form);
  form.action = urls.action;
  form.setAttribute('accept-charset','EUC-KR');
  beforeOpen();
  document.body.append(form);
  HTMLFormElement.prototype.submit.call(form);
};
