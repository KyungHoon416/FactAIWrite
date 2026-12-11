import {gateway} from './gateway.js';

const env = sessionStorage.getItem('welcome-close-env');
if (env === 'test' || env === 'live') {
  const script = document.createElement('script');
  script.src = gateway(env).close;
  document.head.append(script);
}
