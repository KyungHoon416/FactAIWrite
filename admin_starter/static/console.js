const $ = id => document.getElementById(id),
  esc = s => String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", "&#39;"),
  fmt = n => n.toLocaleString('ko-KR'),
  day = 86400000,
  now = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 16),
  date = (i = 0) => new Date(Date.now() + 32400000 + i * day).toISOString().slice(0, 10),
  stamp = () => now().replace('T', ' '),
  shift = (s, n) => new Date(Date.parse(s) + day * n).toISOString().slice(0, 10),
  monthEnd = s => {
    let d = new Date(s),
      x = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + 1);
    d.setUTCDate(Math.min(x, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
    return shift(d.toISOString().slice(0, 10), -1)
  }
const paths = ['M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z', 'M15 21v-2a5 5 0 00-5-5H7a5 5 0 00-5 5v2M12 7a4 4 0 11-8 0 4 4 0 018 0M16 4a4 4 0 010 7M17 14q5 0 5 7', 'M5 3h10l4 4v14H5zM9 11h6M9 15h4M14 3v5h5', 'M2 5h20v14H2zM2 10h20M6 15h4', 'M3 9h18v12H3zM2 6h20v5H2zM12 6v15M12 6C2 6 8-4 12 6C22 6 16-4 12 6', 'M2 5h20v5a2 2 0 000 4v5H2v-5a2 2 0 000-4zM15 8v2m0 4v2', 'M21 11a9 9 0 01-12 9l-6 1 1-6a9 9 0 1117-4M8 11h8', 'M3 4h18v16H3zM3 9h18M9 9v11', 'M3 11a9 9 0 119 10M3 5v6h6M12 7v5l3 2', 'M17 10a7 7 0 11-14 0 7 7 0 0114 0M15 15l6 6', 'M4 17h16l-2-4V9a6 6 0 00-12 0v4zM10 20q2 3 4 0', 'M3 6h18M3 12h18M3 18h18', 'M5 5l14 14M5 19L19 5', 'M12 3v12m-5-5 5 5 5-5M3 16v5h18v-5', 'M4 20V10m7 10V4m7 16v-7', 'M3 6h18v15H3zM3 11h18M8 3v5M16 3v5']
const ic = (i, n = 19) => `<svg width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${paths[i]}"/></svg>`,
  btn = (s, f, c = '') => `<button type=button class="${c}" data-action="${esc(f)}">${s}</button>`,
  pill = (s, c = '') => `<span class="pill ${c}">${esc(s)}</span>`,
  row = (a, b) => `<div class="row info"><span>${a}</span><b>${b}</b></div>`,
  pages = ['대시보드', '회원 관리', 'AI 교정 내역', '결제 관리', '친구 초대', '쿠폰 관리', '고객센터', '콘텐츠 · 약관', '관리자 이력']
const live = window.liveAdmin
let db = live.data,
  page = 0,
  tab = 0,
  range = 7,
  query = '',
  filter = '',
  limit = 15,
  timer, exportRows
const signupMethods = ['이메일', '네이버', '카카오', '구글', '애플']

const member = id => db.m.find(x => x.id === id),
  nick = id => esc(member(id)?.name)
function toast(s) {
  $('toast').textContent = s;
  $('toast').hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => $('toast').hidden = true, 3300)
}

function modal(title, body) {
  $("modal").className = "";
  $('modal').innerHTML = '<div class=row><h2>' + title + '</h2>' + btn(ic(12), 'closeBox()', 'plain') + '</div>' + body;
  $('modal').querySelector('.plain')?.setAttribute('aria-label', '닫기');
  $('modal').showModal()
}

function closeBox() {
  $('modal').close()
}

function go(i, t = 0, q = '', pn = null, seg = null) {
  if (i === 1 && (q || pn || seg) && page !== 1) periods.delete(1);
  if (i === 1 && page === 1 && tab !== t && periods.has(1)) periods.get(1).field = t === 3 ? 'left' : 'at';
  joinedVia = methodFilter = '';
  segment = seg;
  planName = pn;
  planFilter = '';
  page = i;
  tab = t;
  query = q;
  filter = '';
  limit = 15;
  closeBox();
  $('side').classList.remove('show');
  render();
  window.scrollTo(0, 0)
}

function title(s, tools = '') {
  return '<div class=title><h1>' + s + '</h1><div class=tool>' + tools + '</div></div>'
}

function render() {
  $('side').innerHTML = '<div class=logo><svg width="31" height="34" viewBox="0 0 32 34"><path fill="#315ff6" d="M1 8Q1 1 8 1H31L25 9H10V14H24L18 22H10V32H1Z"/><path fill="#76a5ff" d="M14 32L24 20H32L22 32Z"/></svg>FactAI <small>ADMIN</small></div><nav>' + [0, 1, 2, 9, 3, 4, 5, 6, 10, 7, 8].map(i => ({
    0: '서비스',
    4: '프로모션',
    6: '운영 관리'
  } [i] ? '<div class=group>' + ({
    0: '서비스',
    4: '프로모션',
    6: '운영 관리'
  } [i]) + '</div>' : '') + btn(ic(i === 9 ? 14 : i === 10 ? 2 : i) + pages[i], 'go(' + i + ')', page === i ? 'on' : '')).join('') + '</nav><div class=foot>' + btn(ic(8) + ('운영 환경 설정'), 'settings()', 'nav') + '</div>'
  $('head').innerHTML = `<div class=flex>${btn(ic(11),"menu",'mobile plain')}<form class=search>${ic(9)}<input name=q placeholder="닉네임, 이메일 검색" aria-label="회원 통합 검색"></form></div><div class=flex>${pill('운영 환경','blue')}${btn(ic(10,22),'alerts()',db.asks.some(x=>!x.answer)||db.pay.some(x=>x.status==='환불 요청')?'plain notif':'plain')}<span class=avatar>관</span><h3 class=hide>관리자</h3></div>`
  $('app').innerHTML = page === 5 ? couponPage() : page === 9 ? live.plans() : page === 10 ? faq() : page === 0 ? live.dashboard() : page === 4 ? live.promotion() : listing();
  if (page && !(page === 4 && tab === 1)) $("app").querySelector(".title").insertAdjacentHTML("afterend", sideDates());
  observeSignupChart()
  if ($('tbl')) draw()
  if(page===0){
    for (const el of $('app').querySelectorAll('[data-tone]')) el.style.setProperty('--tone',el.dataset.tone)
    for (const el of $('app').querySelectorAll('[data-share]')) el.style.width=Number(el.dataset.share)+'%'
  }
  live.afterRender()
  const menu = document.querySelector('.mobile')
  menu.setAttribute('aria-label', '메뉴 열기')
  menu.setAttribute('aria-controls', 'side')
  document.querySelector('#head .plain:not(.mobile)').setAttribute('aria-label', '처리 대기 알림')
  document.querySelectorAll('#side nav button').forEach(b => {
    if (b.classList.contains('on')) b.setAttribute('aria-current', 'page')
  })
}

const colors = ['#3866f6', '#8759ef', '#09ad93', '#fa8a32'],
  sum = a => a.reduce((s, n) => s + n, 0),
  series = (list, n = range) => {
    let counts = new Map();
    for (let x of list) {
      let d = x.at.slice(0, 10);
      counts.set(d, (counts.get(d) || 0) + 1)
    }
    return Array.from({
      length: n
    }, (_, i) => counts.get(shift(periodEnd, i + 1 - n)) || 0)
  }

function kpi(name, value, i, foot, a) {
  let c = colors[i],
    min = Math.min(...a),
    max = Math.max(...a);
  if (!a.length) return `<div class="card kpi"><div class=flex><span class=icon data-kpi="${i}">${ic([1,14,4,5][i])}</span><h3>${name}</h3></div><b>${fmt(value)}</b><small>${foot}</small></div>`
  return `<div class="card kpi"><div class=flex><span class=icon data-kpi="${i}">${ic([1,14,4,5][i])}</span><h3>${name}</h3></div><b>${fmt(value)}</b><small>${foot}</small><svg class=spark viewBox="0 0 100 40"><defs><linearGradient id="g${i}" x2="0" y2="1"><stop stop-color="${c}" stop-opacity=".22"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient></defs><path d="M${a.map((v,j)=>j*98/Math.max(1,a.length-1)+','+(31-26*(v-min)/(max-min||1))).join(' L')} V40 H0Z" fill="url(#g${i})"/><polyline points="${a.map((v,j)=>j*98/Math.max(1,a.length-1)+','+(31-26*(v-min)/(max-min||1))).join(' ')}" stroke="${c}" fill="none" stroke-width="2.5" stroke-linejoin="round"/></svg></div>`
}
const ticket = () => `<div class=ticket><small>친구 초대 리워드</small><b>1개월 무료 쿠폰</b><svg viewBox="0 0 120 100"><circle fill="#ffffff14" cx="84" cy="74" r="60"/><g transform="rotate(-19 64 50)"><path id="coupon" fill="#fff" d="M26 27Q26 22 32 22H100Q106 22 106 28V42A8 8 0 0 0 106 58V72Q106 78 100 78H32Q26 78 26 72V58A8 8 0 0 0 26 42Z"/><path stroke="#93abff" stroke-width="2" stroke-dasharray="4 4" d="M83 25V76"/><path fill="#4775ff" d="M55 33L60 44L73 45L63 54L66 66L55 59L44 66L47 54L37 45L50 44Z"/></g><path fill="#ffd674" d="M15 15l3 7 7 3-7 3-3 7-3-7-7-3 7-3zM103 69l3 7 7 3-7 3-3 7-3-7-7-3 7-3z"/></svg></div>`

function table(s, tools, cols, rows, click = []) {
  return '<section class="card table"><div class=row><h2>' + s + '</h2><div class=tool>' + tools + '</div></div><div class=wrap><table><thead><tr>' + cols.map(c => '<th>' + c + '</th>').join('') + '</tr></thead><tbody>' + rows.map((r, i) => '<tr ' + (click[i] ? 'data-click tabindex=0 data-action="' + click[i] + '"' : '') + '>' + r.map(c => '<td>' + c + '</td>').join('') + '</tr>').join('') + (rows.length ? '' : '<tr><td colspan=9 class=emptyTable>조회된 내역이 없습니다.</td></tr>') + '</tbody></table></div></section>'
}

function tabs(names) {
  return '<div class=tabbar>' + names.map((s, i) => btn(s, 'go(' + page + ',' + i + ')', i === tab ? 'on' : '')).join('') + '</div>'
}

function mrow(m) {
  return [live ? esc(m.account) : m.id, '<b>' + nick(m.id) + '</b>', esc(m.email || '—'), m.at, joinLabel(m), pill(m.status, m.status === '정상' ? 'green' : m.status === '탈퇴' ? '' : 'red'), m.left || '—']
}

function listing() {
  return title(pages[page], page === 7 ? btn('새 글 등록', 'doc(-1)', 'primary') : btn(ic(13, 16) + 'CSV 다운로드', 'csv()')) + (page === 1 ? '<div class=tabbar>' + ['전체', '정상', '이용 제한', '탈퇴'].map((s, i) => btn(s + ' ' + db.m.filter(m => memberMatch(m) && (!i || m.status === s)).length, 'memberTab(' + i + ')', tab === i ? 'on' : '')).join('') + '</div>' : '') + listBody()
}

function listBody() {
  return '<div id=tbl></div>'
}

function draw() {
  let cols, rows = [],
    actions = [],
    states = [],
    idx = -1

  function add(r, f) {
    rows.push(r);
    actions.push(f)
  }
  if(page!==1) {
    const result=live.list(page,add)
    cols=result.cols; idx=result.idx??-1
  } else if (page === 1) {
    cols = ['회원 번호', '닉네임', '회원 상태', '가입 경로', '가입 방식', '현재 요금제', '잔여 횟수', '이용 종료일', '이메일', '가입일시', '탈퇴일시', '관리'];
    db.m.slice().reverse().filter(m => memberMatch(m) && segmentMatch(m) && (!tab || m.status === ['', '정상', '이용 제한', '탈퇴'][tab])).forEach(m => add([...memberCells(m), btn('상세', 'detail(' + m.id + ')', 'link')], 'detail(' + m.id + ')'))
  }
  let plain = s => {
      let e = document.createElement('div');
      e.innerHTML = s;
      return e.textContent
    },
    data = rows.map((r, i) => ({
      r,
      f: actions[i],
      t: r.map(plain)
    }));
  if (idx >= 0) states = [...new Set(data.map(x => x.t[idx]))];
  data = data.filter(x => (!filter || x.t[idx] === filter) && x.t.join(' ').toLowerCase().includes(query.toLowerCase()));
  exportRows = [cols, ...data.map(x => x.t)].map(r => [1, 5].includes(page) ? r.slice(0, -1) : r)
  let tools = `<form class=tool>${states.length?'<select aria-label="상태 선택"><option value="">전체 상태</option>'+states.map(s=>'<option '+(filter===s?'selected':'')+'>'+esc(s)+'</option>').join('')+'</select>':''}<input name=q aria-label="목록 검색" placeholder="${page===1?'닉네임, 이메일, 요금제명':'검색어 입력'}" value="${esc(query)}"><button>검색</button>${query||filter||page===1&&segment!==null?btn('초기화',page===1?'clearMemberSearch()':'go('+page+','+tab+')'):''}</form>`
  if(live && live.message(page)) { $('tbl').innerHTML='<div class=card>'+esc(live.message(page))+'</div>'; exportRows=[]; return }
  $('tbl').className = page === 1 ? 'memberTable' : '';
  $('tbl').innerHTML = (page === 1 ? usagePanel() : '') + table((page === 1 && (segment !== null || planName !== null) ? esc(segment !== null ? segTitle(segment) : planName || '이용권 없음') + ' · ' : '') + '총 ' + fmt(data.length) + '건', tools, cols, data.slice(0, limit).map(x => x.r), data.map(x => x.f)) + (data.length > limit ? btn('더 보기', 'more', 'full') : '')
  for (const el of $('tbl').querySelectorAll('[data-tone]')) el.style.setProperty('--tone',el.dataset.tone)
  for (const el of $('tbl').querySelectorAll('[data-share]')) el.style.width=Number(el.dataset.share)+'%'
}

function csv() {
  if(live && !exportRows?.length)return live.readOnly()
  let a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + exportRows.map(r => r.map(c => '"' + String(c).replace(/^[\s]*[=+@-]/, "'$&").replaceAll('"', '""') + '"').join(',')).join('\n')], {
    type: 'text/csv'
  }));
  a.download = pages[page] + '_' + date() + '.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}

document.addEventListener('click', e => {
  if (!e.target.closest('aside,.mobile')) $('side')?.classList.remove('show')
})
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') $('side')?.classList.remove('show')
})

pages.push('요금제 설정', 'FAQ 관리')
const showFlag = x => pill(x.live ? '게시 중' : '비공개', x.live ? 'green' : '')
function faq() {
  if(db.faqUnavailable)return title('FAQ 관리',btn('다시 불러오기','reloadFaq()'))+'<div class="notice">FAQ 목록을 불러오지 못했습니다.</div>';
  let entries = db.docs.map((x, i) => ({
      ...x,
      i
    })).filter(x => x.kind === 'FAQ' && inPeriod(x)),
    shown = entries.filter(x => (!tab || (tab === 1 ? x.live : !x.live)) && [x.cat, x.title, x.body].join(' ').toLowerCase().includes(query.toLowerCase()))
  return title('FAQ 관리', btn('새로고침','reloadFaq()') + btn('사용자 화면 미리보기', 'faqPreview()') + btn('+ FAQ 등록', 'editFAQ(-1)', 'primary')) + tabs(['전체 ' + entries.length, '게시 중 ' + entries.filter(x => x.live).length, '비공개 ' + entries.filter(x => !x.live).length]) +
    `<div class=card><form class=tool><input name=q placeholder="분류, 질문, 답변 검색" value="${esc(query)}"><button>검색</button>${query?btn('초기화','go(10,tab)'):''}</form>` + (shown.map(x => `<div class=faqItem><div>${showFlag(x)}<small>${esc(x.cat||'일반')} · ${x.at==='—'?'기본 질문':esc(x.at)}</small><h3>${esc(x.title)}</h3><p class="answer">${esc(x.body)}</p></div><div class=tool>${btn(x.live?'비공개 전환':'게시하기','toggleFAQ('+x.i+')')+btn('수정','editFAQ('+x.i+')','blue')}</div></div>`).join('') || '<p class=note>해당하는 FAQ가 없습니다.</p>') + '</div>'
}

function faqPreview() {
  modal('자주 묻는 질문', db.docs.filter(x => x.kind === 'FAQ' && x.live).map(x => `<details><summary><small>${esc(x.cat)}</small><br>${esc(x.title)}</summary><p class=answer>${esc(x.body)}</p></details>`).join('') || '<p>게시 중인 질문이 없습니다.</p>')
}

let planFilter = ''
const benefits = m => m.benefits
function couponPage(){
  const top=title('쿠폰 관리',(tab ? btn(ic(13,16)+'CSV 다운로드','csv()') : '')+btn('쿠폰 지급','sendCoupon()','blue')+btn('+ 쿠폰 등록','newCoupon()','primary'))+tabs(['등록 쿠폰','지급 내역'])
  return top+(tab ? listBody() : '<div class=couponGrid></div>')
}
const lines = (m, fn) => benefits(m).map(x => '<div class="planLine ' + (planName === x.name ? 'selectedPlan' : '') + '">' + fn(x) + '</div>').join(' ')

function planBadge(m) {
  return lines(m, x => x.type === '—' ? '—' : pill(x.type, ({
    '유료': 'paid',
    '무료': 'green',
    '쿠폰': 'gift',
    '관리자 무상': 'manual'
  })[x.type] || '') + ' <b>' + esc(x.name) + '</b>')
}

function memberCells(m) {
  let r = mrow(m);
  return [r[0], r[1], r[5], r[4], signupMethodOf(m), planBadge(m), lines(m, x => x.left), lines(m, x => x.end), r[2], r[3], r[6]]
}

function clearMemberSearch() {
  query = '';
  segment = null;
  limit = 15;
  draw()
}
function box(s, html) {
  modal(s, html);
  $('modal').className = 'cpBox';
  $('modal').scrollTop = 0
}

let planName = null,
  planKeys = []
function planMatches(b, name) {
  return name === null || b.name === name
}

function userCount(name) {
  return db.m.filter(m => m.status === '정상' && benefits(m).some(b => planMatches(b, name))).length
}
let byType = false,
  segment = null
function bucket(m) {
  const unique = [...new Set(benefits(m).filter(b => b.name).map(b => byType ? b.type : b.name))]
  if (!unique.length) return 'none'
  return unique.length > 1 ? 'multi' : 'item:' + unique[0]
}

function segTitle(k) {
  return k === 'none' ? '이용권 없음' : k === 'multi' ? '복수 이용' : k.slice(5)
}

function segmentMatch(m) {
  return segment === null || m.status === (tab === 2 ? '이용 제한' : '정상') && bucket(m) === segment
}

function switchMode(t) {
  byType = t;
  segment = null;
  limit = 15;
  render()
}

function choosePlan(i) {
  const k = planKeys[i] ?? null
  if (page === 0) {
    go(1, 1, '', null, k);
    return
  }
  segment = segment === k ? null : k;
  limit = 15;
  draw()
}

function slicePath(start, end) {
  const pt = a => [112 + 89 * Math.sin(2 * Math.PI * a), 112 - 89 * Math.cos(2 * Math.PI * a)].join(' ')
  return 'M' + pt(start) + ' A89 89 0 ' + (end - start > .5 ? 1 : 0) + ' 1 ' + pt(end)
}

function usagePanel() {
  const dashMode = page === 0
  if (!dashMode && tab === 3) return ''
  const restricted = tab === 2 && !dashMode,
    list = db.m.filter(m => (dashMode || memberMatch(m)) && m.status === (restricted ? '이용 제한' : '정상')),
    counts = new Map()
  for (const m of list) {
    let key = bucket(m);
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  const none = counts.get('none') || 0,
    total = list.length - none
  let ordered = (byType ? ['무료', '유료', '관리자 무상', '쿠폰'] : db.plans.map(x => x.name)).map(n => 'item:' + n)
  planKeys = [...new Set([...ordered, ...counts.keys()])].filter(n => n !== 'none' && (counts.has(n) || byType || db.plans.some(x => x.live && 'item:' + x.name === n) || segment === n))
  const palette = ['#3964ee', '#12af98', '#8657ed', '#fa962d', '#d74e89', '#147fab', '#808ab0']
  let part = 0,
    arcs = '',
    legend = ''
  planKeys.forEach((k, i) => {
    let n = counts.get(k) || 0,
      share = total ? n / total : 0,
      color = k === 'multi' ? '#d64377' : palette[i % palette.length],
      name = esc(segTitle(k)),
      pct = (share * 100).toFixed(1) + '%',
      info = name + ' · ' + fmt(n) + '명 · ' + pct,
      gap = share === 1 ? 0.000001 : Math.min(.0025, share / 8)
    if (n) arcs += `<path d="${slicePath(part+gap,part+share-gap)}" fill="none" stroke="${color}" stroke-width="${segment===k?37:31}" opacity="${segment&&segment!==k?.42:1}" role="button" aria-label="${info}" tabindex="0" data-action="choosePlan(${i})"><title>${info}</title></path>`
    part += share
    legend += `<button type=button data-tone="${color}" class="${segment===k?'chosenKey':''}" aria-pressed="${segment===k}" data-action="choosePlan(${i})" ${n?'':'disabled'}><span><i></i>${name}</span><span class=meter><i data-share="${share*100}"></i></span><b>${fmt(n)}명</b><em>${pct}</em></button>`
  })
  const idx = planKeys.push('none') - 1
  return `<section class="usage card"><div class=row><h2>${restricted?'이용 제한 회원의 요금제 보유 비중':byType?'무료·유료 이용 비중':'요금제별 이용 비중'}</h2><div class=mode>${btn('요금제별','switchMode(false)',byType?'':'on')+btn('이용 구분별','switchMode(true)',byType?'on':'')}</div></div><div class=muted>오늘 · ${restricted?'이용 제한':'정상'} 회원 ${fmt(list.length)}명 중 이용권 보유자 기준</div><div class=visual><div class=ring><svg viewBox="0 0 224 224"><circle cx="112" cy="112" r="89" stroke="#eef2fa" stroke-width="30" fill="none"/>${arcs}</svg><div class=centerNum><small>${restricted?'이용권 보유':'현재 이용'}</small><strong>${fmt(total)}<small>명</small></strong></div></div><div class=keyRows>${total?legend:'<p>유효한 이용권을 보유한 회원이 없습니다.</p>'}</div></div><div class=usageFooter><small>서로 다른 ${byType?'이용 구분':'요금제'}을 함께 쓰는 회원은 복수 이용으로 한 번만 집계됩니다.</small><div class=flex>${btn('이용권 없음 '+fmt(none)+'명','choosePlan('+idx+')',segment==='none'?'on':'link')}${segment!==null||planName!==null?btn('선택 해제','choosePlan(-1)'):''}</div></div></section>`.replace('요금제을', '요금제를')
}
