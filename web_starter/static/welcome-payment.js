window.launchPayment = async function launchPayment(order, beforeOpen) {
  const {gateway, openCardWindow, paymentForm} = await import('/payments/gateway.js');
  const pg = order.pg;
  if (order.test || pg?.provider !== 'welcomepayments' || pg.env !== window.HWTAuth.paymentMode)
    throw new Error('결제 환경을 다시 확인해 주세요.');
  const mobileDevice = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (order.mode === 'one_time' && !mobileDevice) {
    return openCardWindow(order, beforeOpen);
  }
  const urls = gateway(pg.env);
  if (pg.mobile.action !== urls.action) throw new Error('모바일 결제창 주소를 확인할 수 없습니다.');
  const form = paymentForm(pg.mobile.form);
  form.action = urls.action;
  form.setAttribute('accept-charset','EUC-KR');
  beforeOpen();
  document.body.append(form);
  HTMLFormElement.prototype.submit.call(form);
};
