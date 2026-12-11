/* Only the two contracted Welcome Payments environments may receive a payment form. */
window.launchPayment = async function launchPayment(order, beforeOpen) {
  const pg = order.pg;
  const test = pg?.env === 'test';
  if (pg?.provider !== 'welcomepayments' || !['test','live'].includes(pg.env) ||
      pg.env !== window.HWTAuth.paymentMode) throw new Error('결제 환경을 다시 확인해 주세요.');
  const mobileDevice = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const pc = order.mode === 'one_time' && !mobileDevice && pg.pc;
  const form = document.createElement('form');
  form.method = 'POST';
  form.hidden = true;
  for (const [name,value] of Object.entries((pc || pg.mobile).form)) {
    const input = document.createElement('input');
    input.type = 'hidden'; input.name = name; input.value = value;
    form.append(input);
  }
  if (!pc) {
    const action = 'https://' + (test ? 'tmobile' : 'mobile') + '.paywelcome.co.kr/smart/wcard/';
    if (pg.mobile.action !== action) throw new Error('모바일 결제창 주소를 확인할 수 없습니다.');
    form.action = action;
    form.setAttribute('accept-charset','EUC-KR');
    beforeOpen();
    document.body.append(form);
    HTMLFormElement.prototype.submit.call(form);
    return;
  }
  const base = 'https://' + (test ? 'tstdpay' : 'stdpay') + '.paywelcome.co.kr/stdjs/';
  if (pc.script_url !== base+'INIStdPay.js' || pc.close_script_url !== base+'INIStdPay_close.js')
    throw new Error('결제창 주소를 확인할 수 없습니다.');
  if (!window.INIStdPay?.pay) {
    await new Promise((resolve,reject)=>{
      const script = document.createElement('script');
      script.onload = resolve;
      script.onerror = () => {script.remove(); reject(new Error('결제창을 불러오지 못했습니다. 다시 시도해 주세요.'));};
      script.src = pc.script_url;
      document.head.append(script);
    });
  }
  if (!window.INIStdPay?.pay) throw new Error('결제창을 열 수 없습니다.');
  sessionStorage.setItem('welcome-close-script',pc.close_script_url);
  beforeOpen();
  document.getElementById('welcome-pay-form')?.remove();
  form.id = 'welcome-pay-form';
  document.body.append(form);
  window.INIStdPay.pay(form.id);
};
