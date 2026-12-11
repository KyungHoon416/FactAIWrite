export function gateway(env) {
  const hosts = {test:['tstdpay','tmobile'],live:['stdpay','mobile']};
  if (!Object.hasOwn(hosts,env)) throw new Error('결제 환경을 확인할 수 없습니다.');
  const [pc,mobile] = hosts[env];
  const scripts = 'https://'+pc+'.paywelcome.co.kr/stdjs/';
  return {
    script:scripts+'INIStdPay.js',
    close:scripts+'INIStdPay_close.js',
    action:'https://'+mobile+'.paywelcome.co.kr/smart/wcard/'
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
