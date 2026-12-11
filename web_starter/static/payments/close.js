// The gateway returns to the same closeUrl in test and live environments.
const closeScript = sessionStorage.getItem('welcome-close-script');
if (['https://tstdpay.paywelcome.co.kr/stdjs/INIStdPay_close.js',
     'https://stdpay.paywelcome.co.kr/stdjs/INIStdPay_close.js'].includes(closeScript)) {
  const script = document.createElement('script');
  script.src = closeScript;
  document.head.append(script);
}
