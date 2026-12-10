// In-memory simulation of the future authenticated payments API, scoped to one member.
window.createPaymentPreview = function (uid, currentUid) {
  const orders = new Map();
  let subscription = null;
  const today = () => new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Seoul'}).format(new Date());
  function period(cycle) {
    const start = today();
    const [year, month, day] = start.split('-').map(Number);
    const target = month - 1 + (cycle === 'yearly' ? 12 : 1);
    const lastDay = new Date(Date.UTC(year, target + 1, 0)).getUTCDate();
    const next = Date.UTC(year, target, Math.min(day, lastDay));
    const iso = ms => new Date(ms).toISOString().slice(0, 10);
    return {start, end:iso(next - 86400000), next:iso(next)};
  }
  function member() {
    if (!uid || currentUid() !== uid) throw new Error('다시 로그인해 주세요.');
  }
  async function request(method, path, body) {
    member();
    if (method === 'POST' && path === '/api/payments/orders') {
      const plans = await window.HWTAuth.plans();
      member();
      const {plan_code, cycle, mode} = body;
      const plan = plans.find(p => p.code === plan_code);
      const amount = plan?.prices?.[cycle];
      if (!['plus','team'].includes(plan_code) || !['monthly','yearly'].includes(cycle) ||
          !['one_time','recurring'].includes(mode) || !Number.isSafeInteger(amount) || amount <= 0)
        throw new Error('주문 조건을 확인할 수 없습니다.');
      const order = {order_id:crypto.randomUUID(), plan_code, name:plan.name, currency:plan.currency || 'KRW',
        cycle, amount, mode, pg:{provider:'welcomepayments', simulation:true}, status:'pending', ...period(cycle)};
      orders.set(order.order_id, order);
      return {...order};
    }
    if (method === 'GET' && path.startsWith('/api/payments/orders/')) {
      const order = orders.get(path.slice('/api/payments/orders/'.length));
      if (!order) throw new Error('주문을 찾을 수 없습니다.');
      return {...order};
    }
    if (method === 'GET' && path === '/api/payments/history')
      return [...orders.values()].filter(o => ['paid','failed','refunded'].includes(o.status)).reverse().map(o => ({...o}));
    if (subscription?.end < today()) subscription = null;
    if (method === 'GET' && path === '/api/payments/subscription') return subscription && {...subscription};
    if (method === 'POST' && path === '/api/payments/subscription/cancel' && subscription?.mode === 'recurring') {
      subscription.cancelled = true;
      return {...subscription};
    }
    throw new Error('모의 결제 요청을 처리하지 못했습니다.');
  }
  function simulateGateway(orderId, outcome) {
    member();
    const order = orders.get(orderId);
    if (!order || order.status !== 'pending') return;
    order.status = outcome;
    if (outcome === 'paid') subscription = {...order, cancelled:false};
    if (outcome === 'failed') order.reason = '모의 결제 승인이 거절되었습니다.';
  }
  return {request, simulateGateway, period};
};
