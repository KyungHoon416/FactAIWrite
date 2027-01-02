let periodEnd = date(),
  periodStart = date(-6),
  unit = 'day',
  channel = 4
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1
const percent = (n, d) => d ? (100 * n / d).toFixed(2) + '%' : '—'
const pretty = d => d.replaceAll('-', '.')
const st = document.createElement('style')
st.textContent = `
.dates,.metrics,.plotKey,.flowRow,.dates label{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.dates{background:#fff;border:1px solid var(--line);padding:14px 18px;border-radius:14px;margin:0 0 18px}.dates label{margin:0;color:#536178;gap:7px}.dates input{padding:7px 10px}.dates select{margin-right:auto}.dates button{padding:8px 15px}.stats{margin-bottom:20px}.stats>.row{flex-wrap:wrap}.stats .mode{flex-wrap:wrap}.metrics,.flowRow{margin:18px 0;gap:12px}.metrics>div,.flowRow>div{flex:1 1 145px;background:#f6f8fc;padding:14px 17px;border-radius:11px}.metrics b,.flowRow b{display:block;font-size:24px;margin-top:3px;letter-spacing:-.7px}.metrics>div:nth-child(2){color:#315ee8;background:#edf3ff}.metrics>div:nth-child(3){color:#7750cb;background:#f5f1ff}.stats .plotKey{font-size:13px;color:#536178;gap:16px;margin:14px 0}.plotKey .mode{margin-left:auto}.cvPlot{overflow:auto;padding:4px 0}.cvPlot svg{display:block;width:100%;height:245px}.cvPlot text{font:13px Arial,sans-serif;fill:#61718a}.cvPlot g[role=button]{cursor:pointer}.cvPlot g[role=button]:hover .bg,.cvPlot g:focus .bg{fill:#eef3ff}.cvPlot g:focus{outline:none}.flowRow>div{padding:18px;background:#f7f9fd}.flowRow b{font-size:21px}.flowRow .meter{display:block;margin:10px 0;height:9px;background:#e5ebf5}.flowRow i{height:9px;border-radius:6px;display:block}.stats details{margin-top:16px;padding-bottom:0}.stats summary{font-size:14px}.stats td,.stats th{padding:11px 13px}.stats .subtle{font-size:13px;color:#62728c}.stats .mode button{padding:6px 12px}.stats .mode .on{color:#2457ed}.dates .invalid{color:#c43d26;width:100%;font-size:14px}.stats .flowRow small{display:block}.dateModal{width:min(780px,95vw)}.dateModal .wrap{max-height:53vh}.dateModal td,.dateModal th{padding:10px 12px}.dates input:invalid{border-color:#e66a56}
@media(max-width:700px){.dates label{justify-content:space-between;width:100%}.dates input{flex:1}.dates select{width:100%}.dates button{flex:1}.metrics,.flowRow{gap:6px}.metrics>div,.flowRow>div{padding:10px;flex-basis:100px}.metrics b,.flowRow b{font-size:19px}.stats .mode button{font-size:13px;padding:6px 9px}.plotKey .mode{margin-left:0}.stats .plotKey{gap:8px}}
`
document.head.append(st)

function dates() {
  const quick = [7, 14, 30, 90]
  return `<form class=dates onsubmit="applyDates(event)"><span class=flex>${ic(15)}<h3>조회 기간</h3></span><select aria-label="조회 기간" onchange="preset(this.value)">${quick.map(d=>'<option value="'+d+'" '+(periodEnd===date()&&range===d?'selected':'')+'>최근 '+d+'일</option>').join('')}<option value="custom" ${periodEnd!==date()||!quick.includes(range)?'selected':''}>직접 선택</option></select><label>시작일<input type=date required name=from max="${date()}" min="2000-01-01" value="${periodStart}" onchange="customDate(this)"></label><span class=hide>~</span><label>종료일<input type=date required name=to max="${date()}" min="2000-01-01" value="${periodEnd}" onchange="customDate(this)"></label><button class=primary>조회</button>${btn('초기화','preset(7)')}<span hidden id=dateError class=invalid role=alert></span></form>`
}

function customDate(el) {
  el.form.querySelector('select').value = 'custom';
  $('dateError').hidden = true
}

function preset(n) {
  if (n === 'custom') {
    $('app').querySelector('[name=from]').focus();
    return
  }
  setDates(date(1 - n), date())
}

function applyDates(e) {
  e.preventDefault();
  setDates(e.target.elements.from.value, e.target.elements.to.value)
}

function setDates(a, b) {
  let n = daysBetween(a, b)
  if (n < 1 || n > 366 || b > date() || !Number.isFinite(n)) {
    $('dateError').hidden = false;
    $('dateError').textContent = n < 1 ? '종료일은 시작일과 같거나 이후여야 합니다.' : '오늘까지 최대 366일을 선택하세요.';
    return
  }
  periodStart = a;
  periodEnd = b;
  range = n;
  unit = n > 100 ? 'month' : n > 31 ? 'week' : 'day';
  render()
}

function spanBins() {
  let out = [],
    s = periodStart
  while (s <= periodEnd) {
    let e = s
    if (unit === 'week') e = shift(s, (7 - new Date(s).getUTCDay()) % 7)
    if (unit === 'month') {
      let d = new Date(s);
      d.setUTCMonth(d.getUTCMonth() + 1, 0);
      e = d.toISOString().slice(0, 10)
    }
    if (e > periodEnd) e = periodEnd;
    out.push({
      s,
      e
    });
    s = shift(e, 1)
  }
  return out
}

function statData() {
  const first = new Map(),
    referred = new Set(db.ref.map(x => x.to))
  for (let x of db.pay) {
    if (x.amount <= 0 || !['결제 완료', '환불 요청', '환불 반려'].includes(x.status)) continue
    if (!first.has(x.id) || first.get(x.id).at > x.at) first.set(x.id, x)
  }
  return db.m.map(m => ({
    m,
    signup: m.at.slice(0, 10),
    left: m.left?.slice(0, 10),
    order: first.get(m.id),
    invited: referred.has(m.id)
  }))
}

function summarize(data, s, e, mode) {
  const inside = x => x >= s && x <= e
  const audience = data.filter(x => mode === 0 || mode === 4 || (mode === 1 ? x.invited : !x.invited))
  const free = audience.filter(x => x.signup <= e && (!x.left || x.left >= s) && (!x.order || x.order.at.slice(0, 10) >= s))
  const paid = free.filter(x => x.order && inside(x.order.at.slice(0, 10)) && x.order.at >= x.m.at && (!x.m.left || x.order.at <= x.m.left))
  const visits = db.visits.filter(x => inside(x.at.slice(0, 10)))
  const joined = data.filter(x => x.invited && inside(x.signup))
  const converted = joined.filter(x => x.order && inside(x.order.at.slice(0, 10)) && x.order.at >= x.m.at && (!x.m.left || x.order.at <= x.m.left))
  const count = sum(visits.map(v => v.count))
  const entry = mode === 3
  return {
    s,
    e,
    free,
    paid,
    joined,
    converted,
    count,
    num: entry ? joined.length : paid.length,
    base: entry ? count : free.length,
    signup: data.filter(x => inside(x.signup)).length
  }
}
const labelDate = x => x.slice(5).replace('-', '/'),
  spanLabel = o => o.s === o.e ? o.s : o.s + ' ~ ' + o.e
const signSeries = [{
    name: '전체 신규 가입',
    color: '#315ff6',
    read: r => r.signup
  },
  {
    name: '초대 링크 가입',
    color: '#8656dd',
    read: r => r.joined.length
  },
  {
    name: '일반 가입',
    color: '#008977',
    read: r => r.signup - r.joined.length
  }
]

function signupLines(rows) {
  const w = rows.length * 53 + 80,
    step = (w - 80) / rows.length
  const max = Math.max(4, Math.ceil(Math.max(...rows.map(r => r.signup)) / 4) * 4)
  const x = i => 54 + step * (i + .5),
    y = v => 201 - 174 * v / max
  let grid = '',
    targets = '',
    lines = '',
    dots = ''
  for (let k = 0; k <= 4; k++) {
    const h = y(max * k / 4)
    grid += `<path d="M54 ${h}H${w-26}" stroke="#e3e9f3" stroke-dasharray="4 4"/><text x="45" y="${h+4}" text-anchor="end">${fmt(max*k/4)}명</text>`
  }
  rows.forEach((r, i) => {
    const label = unit === 'month' ? r.s.slice(2, 7).replace('-', '/') : labelDate(r.s)
    const txt = [spanLabel(r), ...signSeries.map((s,i) => s.name + ' ' + (live && i ? '미집계' : fmt(s.read(r))+'명'))].join(' · ')
    targets += `<g role="button" tabindex="0" aria-label="${txt}" onclick="statDetail(${i},true)" onkeydown="if(event.key==='Enter')statDetail(${i},true)"><title>${txt}</title><rect class=bg x="${x(i)-step/2}" y="12" width="${step}" height="218" fill="transparent"/><text x="${x(i)}" y="226" text-anchor="middle">${label}</text></g>`
  })
  signSeries.forEach(({
    name,
    color,
    read
  }, j) => {
    if(live && j)return
    const points = rows.map((r, i) => x(i) + ',' + y(read(r))).join(' ')
    lines += `<polyline aria-label="${name}" points="${points}" fill="none" stroke="${color}" stroke-width="2.8" stroke-linejoin="round" vector-effect="non-scaling-stroke" stroke-dasharray="${['none','8 4','3 3'][j]}"/>`
    rows.forEach((r, i) => {
      dots += `<circle cx="${x(i)}" cy="${y(read(r))}" r="${[5.5,4,2.5][j]}" fill="${j===2?color:'white'}" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke"/>`
    })
  })
  return `<div class="cvPlot"><svg aria-label="가입 추이" style="min-width:${w}px">${grid+targets}<g pointer-events="none">${lines+dots}</g></svg></div>`
}

// Keep SVG units equal to CSS pixels. Only horizontal positions depend on width.
const signupResize = new ResizeObserver(entries => {
  for (const {target,contentRect} of entries) {
    if (!target.isConnected || !contentRect.width) continue
    const cols = target.querySelectorAll('g[role="button"]')
    const step = (contentRect.width - 80) / cols.length
    const x = i => 54 + step * (i + 0.5)
    for (const path of target.querySelectorAll('path')) {
      path.setAttribute('d',path.getAttribute('d').split('H')[0]+'H'+(contentRect.width-26))
    }
    cols.forEach((col,i) => {
      const hit = col.querySelector('rect')
      hit.setAttribute('x',54 + step*i)
      hit.setAttribute('width',step)
      col.querySelector('text').setAttribute('x',x(i))
    })
    for (const line of target.querySelectorAll('polyline')) {
      for (let i=0;i<line.points.numberOfItems;i++) line.points.getItem(i).x=x(i)
    }
    target.querySelectorAll('circle').forEach((dot,i) => dot.setAttribute('cx',x(i%cols.length)))
  }
})

function observeSignupChart() {
  signupResize.disconnect()
  const plot = document.querySelector('.cvPlot svg')
  if (plot) signupResize.observe(plot)
}

function statDetail(i, sign = false, stage = '') {
  if(live)return live.stat(i)
  const bin = spanBins()[i] || {
      s: periodStart,
      e: periodEnd
    },
    r = summarize(statData(), bin.s, bin.e, channel)
  const all = sign ? statData().filter(x => x.signup >= bin.s && x.signup <= bin.e) : stage === 'converted' ? r.converted : stage === 'joined' || channel === 3 ? r.joined : r.paid
  let name = sign ? '신규 가입' : stage === 'converted' ? '초대 가입 후 결제' : stage === 'joined' || channel === 3 ? '초대 가입' : '첫 유료 전환'
  box(name + ' · ' + all.length + '명', '<p>' + spanLabel(r) + '</p>' + (sign || stage ? '' : row(channel === 3 ? '링크 유입' : '무료 회원', r.base + (channel === 3 ? '회' : '명')) + row('전환율', percent(r.num, r.base))) + table('회원 내역', '', ['회원', '가입 경로', '가입일', '첫 결제일', '상품'], all.map(x => [nick(x.m.id) + ' #' + x.m.id, x.invited ? '친구 초대' : '일반', x.signup, x.order && x.order.at.slice(0, 10) <= bin.e ? x.order.at.slice(0, 10) : '—', x.order && x.order.at.slice(0, 10) <= bin.e ? esc(x.order.item) : '—']), all.map(x => 'detail(' + x.m.id + ')')))
  $('modal').className = 'dateModal'
}

function signupPanel() {
  const data = statData(),
    rows = spanBins().map(x => summarize(data, x.s, x.e, 0))
  const switches = '<div class=mode>' + ['day', 'week', 'month'].map((v, i) => btn(['일별', '주별', '월별'][i], "unit='" + v + "';render()", unit === v ? 'on' : '')).join('') + '</div>'
  const legend = signSeries.map(({
    name,
    color,
    read
  }, j) => `<span style="display:inline-flex;align-items:center;gap:6px"><i style="width:24px;border-top:3px ${['solid','dashed','dotted'][j]} ${color}"></i>${name} <b>${live && j ? '미집계' : fmt(sum(rows.map(read)))+'명'}</b></span>`).join('')
  return '<div class=plotKey>' + legend + switches + '</div>' + signupLines(rows)
}

function invitationPanel() {
  const r = summarize(statData(), periodStart, periodEnd, 0)
  let flow = (label, val, sub, ratio, color, action) => `<div><small>${label}</small><b>${val}</b><span class=meter><i style="background:${color};width:${Math.min(100,ratio*100)}%"></i></span>${action?btn(sub,action,'link'):('<small>'+sub+'</small>')}</div>`
  return `<section class=card><div class=row><h2>친구 초대 성과</h2>${btn('초대 이력','go(4,2)','link')}</div><p>전체 초대 링크 · 선택 기간에 가입하고 같은 기간에 첫 결제까지 마친 회원을 집계합니다.</p><div class=flowRow>${flow('링크 유입',r.count+'회','반복 방문 포함',r.count?1:0,'#4273f8')+flow('초대 링크 가입',r.joined.length+'명','유입 대비 '+percent(r.joined.length,r.count),r.count?r.joined.length/r.count:0,'#0bb399',"statDetail(-1,false,'joined')")+flow('가입 후 첫 결제',r.converted.length+'명','초대 가입 대비 '+percent(r.converted.length,r.joined.length),r.joined.length?r.converted.length/r.joined.length:0,'#8859e9',"statDetail(-1,false,'converted')")}</div></section>`
}
