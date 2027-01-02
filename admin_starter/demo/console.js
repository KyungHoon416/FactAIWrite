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
  btn = (s, f, c = '') => `<button type=button class="${c}" onclick="${f}">${s}</button>`,
  pill = (s, c = '') => `<span class="pill ${c}">${esc(s)}</span>`,
  row = (a, b) => `<div class="row info"><span>${a}</span><b>${b}</b></div>`,
  pages = ['대시보드', '회원 관리', 'AI 교정 내역', '결제 관리', '친구 초대', '쿠폰 관리', '고객센터', '콘텐츠 · 약관', '관리자 이력'],
  key = 'factops-2027-01-v1'
const live = window.liveAdmin
let db = live ? live.data : JSON.parse(localStorage.getItem(key) || 'null'),
  page = 0,
  tab = 0,
  range = 7,
  query = '',
  filter = '',
  limit = 15,
  timer, exportRows
const signupMethods = ['이메일', '네이버', '카카오', '구글', '애플']

function seed() {
  let m = [],
    ref = [],
    cp = [],
    ed = [],
    pay = [],
    names = '서윤 민준 하늘 지우 도윤 연두 지민 소라 구름 다온 하린 나무 유진 은우 봄날 재이 수현 수빈 한결 주원 온유 다희 새벽 윤서 해솔 이안 유나 별빛 준호 현우'.split(' ')
  for (let i = 0; i < 426; i++) {
    let n = 425 - i,
      d = n < 100 ? [8, 21, 32, 46, 55, 68, 76, 89, 94, 100].findIndex(x => n < x) : 10 + Math.floor((n - 100) / 4);
    m.push({
      id: i + 1001,
      signupMethod: signupMethods[i % signupMethods.length],
      name: names[n % 30] + (n >= 30 ? Math.floor(n / 30) : ''),
      email: 'writer' + (i + 1) + '@example.com',
      at: date(-d) + ' ' + String(19 - n % 10).padStart(2, '0') + ':15',
      status: '정상',
      ad: i % 3 === 0,
      note: ''
    })
  }
  for (let i of [2, 8, 25, 39, 67, 90, 103, 110, 150, 220, 311]) {
    let m1 = m[425 - i];
    m1.left = date() + ' 20:00';
    m1.status = '탈퇴';
    m1.oldMail = m1.email;
    m1.email = '';
    m1.name = '탈퇴 회원';
    m1.ad = false
  }
  for (let i of [4, 31, 85, 153, 310]) m[425 - i].status = '이용 제한'
  for (let i = 0; i < 60; i++) {
    let t = date(-i),
      count = [7, 5, 9, 6, 4, 8, 3, 6, 4, 5, 9, 3, 6, 4][i % 14];
    for (let k = 0; k < count * 3 + 9; k++) ed.push({
      id: 1001 + (i * 17 + k * 11) % Math.max(1, 420 - i * 5),
      at: t + ' ' + String(19 - k % 18).padStart(2, '0') + ':02',
      size: 110 + (i * 37 + k * 61) % 850,
      status: k === 17 && i % 3 === 0 ? '실패' : '완료'
    })
    if (i < 10)
      for (let k = 0; k < Math.min(count, m.filter(x => x.at.startsWith(t)).length); k++) {
        let user = m.filter(x => x.at.startsWith(t)).reverse()[k],
          id = 1170 + (k * 7 + i * 3) % 90;
        ref.push({
          id,
          to: user.id,
          at: user.at,
          status: '지급 완료'
        });
        cp.push({
          id,
          at: user.at,
          end: shift(t, 29),
          used: (k + i) % 3 === 1 ? t : ''
        })
      }
    if (i % 3 !== 1) pay.push({
      id: 1001 + i,
      at: t + ' 10:30',
      item: i % 2 ? 'Plus 월간' : '20회권',
      amount: i % 2 ? 9900 : 5000,
      status: i % 7 === 0 ? '환불 요청' : '결제 완료'
    })
  }
  return {
    m,
    ref,
    cp,
    ed,
    pay,
    cfg: {
      title: '친구 초대 이벤트',
      on: true,
      start: date(-9) + 'T00:00',
      end: date(80) + 'T23:59',
      max: 5,
      total: 1000,
      ttl: 30,
      reset: '이벤트 전체 기간',
      desc: '친구가 초대 링크로 처음 가입하면 초대한 회원에게 1개월 무료 쿠폰을 드립니다.'
    },
    logs: [],
    asks: ['초대 쿠폰을 어디서 사용하나요?', '문서 교정 결과 복사 문의', '이용권 만료일 확인 방법'].map((title, i) => ({
      title,
      id: 1350 + i,
      at: date(-i),
      answer: ''
    })),
    docs: [{
      kind: 'FAQ',
      title: '쿠폰 사용 방법',
      body: '마이페이지에서 내 쿠폰을 선택해 주세요.',
      live: true
    }],
    visits: ref.map((r, i) => ({
      ...r,
      count: 2 + i % 4
    }))
  }
}
if (!db) {
  db = seed();
  localStorage.setItem(key, JSON.stringify(db))
}
const member = id => db.m.find(x => x.id === id),
  nick = id => esc(member(id)?.name),
  status = c => c.used ? '사용 완료' : c.revoked ? '회수' : date() > c.end ? '기간 만료' : '사용 가능',
  issued = (id) => db.cp.filter(c => !c.template && (!id || c.id === id) && (!id || db.cfg.reset !== '매월' || c.at.slice(0, 7) === date().slice(0, 7))).length,
  phase = () => !db.cfg.on ? '중지' : now() < db.cfg.start ? '예정' : now() > db.cfg.end ? '종료' : db.cfg.total && issued() >= db.cfg.total ? '한도 도달' : '진행 중'

function toast(s) {
  $('toast').textContent = s;
  $('toast').hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => $('toast').hidden = true, 3300)
}

function save(s) {
  if(live)return live.readOnly()
  db.logs.unshift({
    at: stamp(),
    s
  });
  localStorage.setItem(key, JSON.stringify(db));
  $('modal').close();
  render();
  toast(s)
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
  } [i]) + '</div>' : '') + btn(ic(i === 9 ? 14 : i === 10 ? 2 : i) + pages[i], 'go(' + i + ')', page === i ? 'on' : '')).join('') + '</nav><div class=foot>' + btn(ic(8) + (live ? '운영 환경 설정' : '테스트 환경 설정'), 'settings()', 'nav') + '</div>'
  $('head').innerHTML = `<div class=flex>${btn(ic(11),"$('side').classList.toggle('show')",'mobile plain')}<form class=search onsubmit="event.preventDefault();go(1,0,this.q.value.trim())">${ic(9)}<input name=q placeholder="닉네임, 이메일 검색" aria-label="회원 통합 검색"></form></div><div class=flex>${pill(live?'운영 환경':'테스트 환경','blue')}${btn(ic(10,22),'alerts()',db.asks.some(x=>!x.answer)||db.pay.some(x=>x.status==='환불 요청')?'plain notif':'plain')}<span class=avatar>관</span><h3 class=hide>관리자</h3></div>`
  $('app').innerHTML = page === 5 ? couponPage() : page === 9 ? plans() : page === 10 ? faq() : page === 0 ? dash() : page === 4 ? promo() : listing();
  if (page && !(page === 4 && tab === 1)) $("app").querySelector(".title").insertAdjacentHTML("afterend", sideDates());
  observeSignupChart()
  if ($('tbl')) draw()
  if(live)live.afterRender()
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

function graph(a, b) {
  let W = 620,
    H = 205,
    max = Math.ceil(Math.max(4, ...a, ...b) / 4) * 4,
    x = i => 42 + i * 560 / (a.length - 1),
    y = v => H - 180 * v / max,
    pts = s => s.map((v, i) => x(i) + ',' + y(v)).join(' ')
  return `<svg class=chart viewBox="0 0 620 248"><defs><linearGradient id=fill x2="0" y2="1"><stop stop-color="#4877ff" stop-opacity=".2"/><stop offset="1" stop-color="#4877ff" stop-opacity=".01"/></linearGradient></defs>` + [0, 1, 2, 3, 4].map(i => `<path d="M42 ${y(i*max/4)}H602" stroke="#e4e9f2" stroke-dasharray="4 4"/><text x="27" text-anchor="end" y="${y(i*max/4)+4}">${i*max/4}</text>`).join('') + `<polygon points="42,205 ${pts(a)} 602,205" fill="url(#fill)"/>` + [a, b].map((s, j) => `<polyline fill="none" stroke="${colors[j]}" stroke-width="3" points="${pts(s)}" stroke-linejoin="round" stroke-linecap="round"/>`).join('') + a.map((n, i) => `<g><title>${date(i+1-a.length)} · 신규 회원 ${n}명 · 초대 가입 ${b[i]}명</title><line x1="${x(i)}" x2="${x(i)}" y1="15" y2="205" stroke="transparent"/><rect x="${x(i)-10}" y="8" width="20" height="210" fill="transparent"/>${[n,b[i]].map((v,j)=>`<circle cx="${x(i)}" cy="${y(v)}" r="4.5" style="opacity:${a.length===7?1:0}" fill="white" stroke="${colors[j]}" stroke-width="2.5"/>`).join('')}${i%Math.ceil(a.length/7)===0?'<text x="'+x(i)+'" y="234" text-anchor="middle">'+date(i+1-a.length).slice(5).replace('-','/')+'</text>':''}</g>`).join('') + '</svg>'
}

function kpi(name, value, i, foot, a) {
  let c = colors[i],
    min = Math.min(...a),
    max = Math.max(...a);
  if (!a.length) return `<div class="card kpi"><div class=flex><span class=icon style="background:${c}15;color:${c}">${ic([1,14,4,5][i])}</span><h3>${name}</h3></div><b>${fmt(value)}</b><small>${foot}</small></div>`
  return `<div class="card kpi"><div class=flex><span class=icon style="background:${c}15;color:${c}">${ic([1,14,4,5][i])}</span><h3>${name}</h3></div><b>${fmt(value)}</b><small>${foot}</small><svg class=spark viewBox="0 0 100 40"><defs><linearGradient id="g${i}" x2="0" y2="1"><stop stop-color="${c}" stop-opacity=".22"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient></defs><path d="M${a.map((v,j)=>j*98/Math.max(1,a.length-1)+','+(31-26*(v-min)/(max-min||1))).join(' L')} V40 H0Z" fill="url(#g${i})"/><polyline points="${a.map((v,j)=>j*98/Math.max(1,a.length-1)+','+(31-26*(v-min)/(max-min||1))).join(' ')}" stroke="${c}" fill="none" stroke-width="2.5" stroke-linejoin="round"/></svg></div>`
}
const ticket = () => `<div class=ticket><small>친구 초대 리워드</small><b>1개월 무료 쿠폰</b><svg viewBox="0 0 120 100"><circle fill="#ffffff14" cx="84" cy="74" r="60"/><g transform="rotate(-19 64 50)"><path id="coupon" fill="#fff" d="M26 27Q26 22 32 22H100Q106 22 106 28V42A8 8 0 0 0 106 58V72Q106 78 100 78H32Q26 78 26 72V58A8 8 0 0 0 26 42Z"/><path stroke="#93abff" stroke-width="2" stroke-dasharray="4 4" d="M83 25V76"/><path fill="#4775ff" d="M55 33L60 44L73 45L63 54L66 66L55 59L44 66L47 54L37 45L50 44Z"/></g><path fill="#ffd674" d="M15 15l3 7 7 3-7 3-3 7-3-7-7-3 7-3zM103 69l3 7 7 3-7 3-3 7-3-7-7-3 7-3z"/></svg></div>`

function eventCard() {
  let c = db.cfg;
  return `<div class=card><div class=row><h2>${esc(c.title)}</h2>${pill(phase(),phase()==='진행 중'?'green':'')}</div>${ticket()}${row('이벤트 기간',c.start.slice(0,10).replaceAll('-','.')+' ~ '+c.end.slice(0,10).replaceAll('-','.'))+row('회원별 지급 한도',(c.reset==='매월'?'월 ':'')+(c.max?c.max+'회':'무제한'))+row('누적 지급',issued()+'매'+(c.total?' / '+fmt(c.total)+'매':''))}<div style="height:6px;border-radius:8px;background:#edf1fa;margin:6px 0 10px"><div style="height:100%;border-radius:8px;width:${c.total?Math.min(100,issued()*100/c.total):100}%;background:#426afa"></div></div>${btn('이벤트 설정','go(4,1)','full blue')}</div>`
}

function dash() {
  if(live)return live.dashboard()
  let active = db.m.filter(m => m.at.slice(0, 10) <= periodEnd && (!m.left || m.left.slice(0, 10) > periodEnd)),
    data = [active, db.ed, db.ref, db.cp];
  return title('대시보드') + dates() +
    '<div class=grid>' + data.map((d, i) => {
      let ar = series(d, range * 2),
        n = sum(ar.slice(range)),
        pre = sum(ar.slice(0, range)),
        delta = n - pre;
      return kpi(['종료일 기준 회원', 'AI 교정 요청', '초대 링크 가입', '쿠폰 지급'][i], i ? n : d.length, i, i ? '<strong style="color:' + (delta >= 0 ? '#008765' : '#de5745') + '">' + (delta > 0 ? '+' : '') + (pre ? (delta / pre * 100).toFixed(1) + '%' : delta + '건') + '</strong>　직전 기간 대비' : '<strong style="color:#345df4">+' + n + '명</strong>　기간 내 가입·잔존', ar.slice(range))
    }).join('') + '</div>' + '<div class="card stats"><div class=row><h2>회원 가입 추이</h2>' + btn('회원 보기', 'go(1)', 'link') + '</div>' + signupPanel() + '</div><div class=split>' + invitationPanel() + eventCard() + '</div>' + usagePanel() + table('최근 가입 회원', btn('전체 보기', 'go(1)', 'link'), ['회원 번호', '닉네임', '회원 상태', '현재 이용 요금제', '이메일', '가입일시'], db.m.slice(-6).reverse().map(m => [m.id, nick(m.id), mrow(m)[5], planBadge(m), esc(m.email || "—"), m.at]), db.m.slice(-6).reverse().map(m => 'detail(' + m.id + ')'))
}

function table(s, tools, cols, rows, click = []) {
  return '<section class="card table"><div class=row><h2>' + s + '</h2><div class=tool>' + tools + '</div></div><div class=wrap><table><thead><tr>' + cols.map(c => '<th>' + c + '</th>').join('') + '</tr></thead><tbody>' + rows.map((r, i) => '<tr ' + (click[i] ? 'data-click tabindex=0 onclick="' + click[i] + '" onkeydown="if(event.key===\'Enter\')this.click()"' : '') + '>' + r.map(c => '<td>' + c + '</td>').join('') + '</tr>').join('') + (rows.length ? '' : '<tr><td colspan=9 style="text-align:center;padding:42px">조회된 내역이 없습니다.</td></tr>') + '</tbody></table></div></section>'
}

function tabs(names) {
  return '<div class=tabbar>' + names.map((s, i) => btn(s, 'go(' + page + ',' + i + ')', i === tab ? 'on' : '')).join('') + '</div>'
}

function promo() {
  if(live)return live.promotion()
  let c = db.cfg,
    refs = db.ref.filter(inPeriod),
    v = sum(db.visits.filter(inPeriod).map(x => x.count)),
    s = title('친구 초대', btn('초대 링크 테스트', 'testInvite()', 'primary')) + tabs(['이벤트 현황', '이벤트 설정', '초대 이력']);
  if (tab === 2) return s + listBody()
  if (!tab) return s + '<div class=split><div class=card><h2>초대 성과</h2><p>조회 기간 기준</p>' + row('링크 유입', v + '회') + row('신규 가입', refs.length + '명') + row('가입 전환율', (v ? 100 * refs.length / v : 0).toFixed(1) + '%') + row('지급 제외', refs.filter(x => x.status !== '지급 완료').length + '건') + row('쿠폰 사용', db.cp.filter(x => !x.template && x.used && inPeriod({
    at: x.used
  })).length + '매') + '<div class=notice>' + esc(c.desc) + '</div>' + btn('초대 이력 보기', 'go(4,2)', 'full') + '</div>' + eventCard() + '</div>'
  return s + `<div class=split><form class=card onsubmit="configure(event)"><div class=row><h2>지급 조건</h2><label class=flex><input type=checkbox name=on ${c.on?'checked':''}>이벤트 활성화</label></div><div class=notice>초대 링크로 신규 가입이 완료되면 초대한 회원에게만 1개월 무료 쿠폰 1매 지급</div><label>이벤트명<input required maxlength=35 name=title value="${esc(c.title)}"></label><div class=two><label>시작일시 (한국 시간)<input type=datetime-local required name=start value="${c.start}"></label><label>종료일시 (한국 시간)<input required type=datetime-local name=end value="${c.end}"></label></div><div class=two><label>회원별 최대 지급 횟수<input name=max type=number min=1 placeholder="무제한" value="${c.max||''}"></label><label>횟수 집계 기준<select name=reset>${[c.reset,c.reset==='매월'?'이벤트 전체 기간':'매월'].map(x=>'<option>'+x+'</option>').join('')}</select></label><label>전체 쿠폰 한도 (매)<input name=total type=number min=1 placeholder="무제한" value="${c.total||''}"></label><label>사용 기한 (발급일 포함, 일)<input required name=ttl type=number min=1 max=3650 value="${c.ttl}"></label></div><p>한도를 비우면 무제한입니다. 기존 발급 건은 유지되며 변경된 조건은 다음 가입부터 적용됩니다.</p><label>안내 문구<textarea required name=desc>${esc(c.desc)}</textarea></label><div class=tool>${btn('취소','go(4)')}<button class=primary>설정 저장</button></div></form><div>${eventCard()}</div></div>`
}

function configure(e) {
  e.preventDefault();
  let c = Object.fromEntries(new FormData(e.target));
  if (c.start >= c.end || !c.title.trim()) return toast('이벤트명과 시작·종료 일시를 확인하세요.');
  for (let k of ['max', 'total', 'ttl']) c[k] = Number(c[k]);
  db.cfg = c;
  tab = 0;
  save('초대 이벤트 설정 저장 · ' + (c.max || '무제한') + ' / ' + c.reset + ' · ' + c.start + ' ~ ' + c.end)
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
  if(live && page!==1) {
    const result=live.list(page,add)
    cols=result.cols; idx=result.idx??-1
  } else if (page === 1) {
    cols = ['회원 번호', '닉네임', '회원 상태', '가입 경로', '가입 방식', '현재 요금제', '잔여 횟수', '이용 종료일', '이메일', '가입일시', '탈퇴일시', '관리'];
    db.m.slice().reverse().filter(m => memberMatch(m) && segmentMatch(m) && (!tab || m.status === ['', '정상', '이용 제한', '탈퇴'][tab])).forEach(m => add([...memberCells(m), btn('상세', 'event.stopPropagation();detail(' + m.id + ')', 'link')], 'detail(' + m.id + ')'))
  } else if (page === 8) {
    cols = ['일시', '관리자', '작업'];
    db.logs.filter(inPeriod).forEach(x => add([x.at, '관리자', '<div class=logText>' + esc(x.s) + '</div>']))
  } else {
    let d = [null, null, db.ed, db.pay, db.ref, db.cp, db.asks, db.docs][page];
    cols = [null, null, ['교정일시', '회원 번호', '닉네임', '글자 수', '처리 결과'],
      ['결제일시', '회원', '상품', '금액', '상태', '처리'],
      ['가입일시', '초대한 회원', '가입 회원', '쿠폰 지급'],
      ['쿠폰 번호', '쿠폰명', '회원', '지급 경로', '상태', '지급일시', '사용 기한', '사용일', '관리'],
      ['접수일', '회원', '문의 내용', '답변 상태', '관리'],
      ['분류', '제목', '게시 상태', '최종 수정일', '관리']
    ][page];
    idx = [0, 0, 4, 4, 3, 4, 3, 2][page];
    d.forEach((x, i) => {
      if (!inPeriod(x)) return;
      if (page === 7 && x.kind === "FAQ") return;
      let n = nick(x.id),
        z = x.status,
        f = x.at;
      if (page === 2) add([f, x.id, n, fmt(x.size), pill(z, z === '완료' ? 'green' : 'red')], 'detail(' + x.id + ')')
      if (page === 3) add([f, n, x.item, fmt(x.amount) + '원', pill(z, z === '환불 요청' ? 'red' : ''), z === '환불 요청' ? btn('검토', 'refund(' + i + ')') : '—'])
      if (page === 4) add([f, n + ' #' + x.id, nick(x.to) + ' #' + x.to, pill(z, z === '지급 완료' ? 'green' : 'red')])
      if (page === 5) add(['C' + (10000 + d.length - i), esc(cName(x)), n + ' #' + x.id, x.template ? '관리자' : '친구 초대', pill(status(x), status(x) === '사용 가능' ? 'green' : ''), f, x.end, x.used || '—', btn('상세', 'coupon(' + i + ')')])
      if (page === 6) add([f, n, esc(x.title), pill(x.answer ? '답변 완료' : '답변 대기', x.answer ? 'green' : 'red'), btn('답변 보기', 'answer(' + i + ')')])
      if (page === 7) add([x.kind, esc(x.title), pill(x.live ? '게시 중' : '비공개', x.live ? 'green' : ''), x.at || '—', btn('수정', 'doc(' + i + ')')])
    })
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
  let tools = `<form class=tool onsubmit="event.preventDefault();query=this.q.value.trim();limit=15;draw()">${states.length?'<select aria-label="상태 선택" onchange="filter=this.value;limit=15;draw()"><option value="">전체 상태</option>'+states.map(s=>'<option '+(filter===s?'selected':'')+'>'+esc(s)+'</option>').join('')+'</select>':''}<input name=q aria-label="목록 검색" placeholder="${page===1?'닉네임, 이메일, 요금제명':'검색어 입력'}" value="${esc(query)}"><button>검색</button>${query||filter||page===1&&segment!==null?btn('초기화',page===1?'clearMemberSearch()':'go('+page+','+tab+')'):''}</form>`
  if(live && live.message(page)) { $('tbl').innerHTML='<div class=card>'+esc(live.message(page))+'</div>'; exportRows=[]; return }
  $('tbl').className = page === 1 ? 'memberTable' : '';
  $('tbl').innerHTML = (page === 1 ? usagePanel() : '') + table((page === 1 && (segment !== null || planName !== null) ? esc(segment !== null ? segTitle(segment) : planName || '이용권 없음') + ' · ' : '') + '총 ' + fmt(data.length) + '건', tools, cols, data.slice(0, limit).map(x => x.r), data.map(x => x.f)) + (data.length > limit ? btn('더 보기', 'limit+=30;draw()', 'full') : '')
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

function memo(id) {
  member(id).note = $('note').value;
  save('#' + id + ' 메모 저장')
}

function restrict(id) {
  let m = member(id);
  if (!confirm('테스트 회원 #' + id + '의 이용 상태를 변경할까요?')) return;
  m.status = m.status === '정상' ? '이용 제한' : '정상';
  save('#' + id + ' 회원 상태 변경 · ' + m.status)
}

function testInvite(id = 1170) {
  modal('초대 링크 테스트', `<p>현재 브라우저에서만 가입과 쿠폰 지급을 시험합니다. 가상 이메일을 사용하세요.</p><label>초대 회원<select id=who onchange="previewLink()">${db.m.slice().reverse().map(m=>'<option value="'+m.id+'" '+(m.id===id?'selected':'')+'>#'+m.id+' · '+nick(m.id)+' · '+m.status+'</option>').join('')}</select></label><div class=notice id=url></div><div class=tool style="margin-top:12px">${btn('링크 복사','copyLink()')+btn('초대 화면 열기','visit()','primary')}</div>`);
  previewLink()
}

function previewLink() {
  let id = +$('who').value;
  $('url').textContent = location.origin + location.pathname + '?invite=' + id
}
async function copyLink() {
  try {
    await navigator.clipboard.writeText($('url').textContent.split('  ·')[0]);
    $('url').textContent += '  · 복사 완료'
  } catch {
    $('url').textContent += '  · 주소를 직접 복사하세요.'
  }
  previewLater()
}

function previewLater() {
  setTimeout(() => {
    if ($('who')) previewLink()
  }, 1300)
}

function visit() {
  location.search = '?invite=' + $('who').value
}

function invite(id) {
  let m = member(id),
    c = db.cfg;
  $('side').remove();
  document.querySelector('main').style.margin = 0;
  $('head').innerHTML = '<b>FactAI</b>' + btn('관리자 화면', 'home()');
  if (!m) {
    $('app').innerHTML = '유효하지 않은 링크입니다.';
    return
  }
  db.visits.push({
    id,
    at: stamp(),
    count: 1
  });
  localStorage.setItem(key, JSON.stringify(db));
  $('app').innerHTML = `<form onsubmit="join(event,${id})" class=card style="max-width:440px;margin:5vh auto"><p>테스트 가입 · 실제 회원 정보 입력 금지</p><h2>${m.status==='정상'?nick(id)+'님의 초대':'신규 회원가입'}</h2>${m.status==='정상'?ticket():''}<p>${m.status==='정상'?esc(c.desc):'이 링크는 초대 보상이 적용되지 않습니다.'}</p><p>${esc(phase())} · ${c.start.slice(0,10)} ~ ${c.end.slice(0,10)} · ${c.reset} ${c.max?c.max+'회':'무제한'}</p><label>닉네임<input maxlength=25 name=nick required></label><label>이메일<input type=email name=email required placeholder="new@example.com"></label><button class="primary full">테스트 가입 완료</button><p id=err style="color:#bd4228"></p></form>`
}

function home() {
  location.href = location.pathname
}

function join(e, id) {
  e.preventDefault();
  db = JSON.parse(localStorage.getItem(key));
  let f = new FormData(e.target),
    name = f.get('nick').trim(),
    email = f.get('email').trim().toLowerCase(),
    m = member(id),
    c = db.cfg;
  if (!name || db.m.some(x => x.email === email || x.oldMail === email)) {
    $('err').textContent = !name ? '닉네임을 입력하세요.' : '이미 가입했거나 탈퇴한 이메일입니다. 쿠폰이 지급되지 않습니다.';
    return
  }
  let to = db.m.at(-1).id + 1,
    at = stamp(),
    reason = m.status !== '정상' ? '초대자 ' + m.status : phase() !== '진행 중' ? phase() : c.max && issued(id) >= c.max ? '회원 한도 도달' : '지급 완료'
  db.m.push({
    id: to,
    at,
    name,
    email,
    signupMethod: "이메일",
    status: '정상',
    ad: false,
    note: ''
  });
  initialPass(member(to));
  db.ref.unshift({
    id,
    to,
    at,
    status: reason
  });
  if (reason === '지급 완료') db.cp.unshift({
    id,
    at,
    end: shift(date(), c.ttl - 1),
    used: ''
  });
  db.logs.unshift({
    at,
    s: '신규 가입 #' + to + ' · 초대자 #' + id + ' · ' + reason
  });
  localStorage.setItem(key, JSON.stringify(db));
  $('app').innerHTML = '<div class=card><h2>가입 완료</h2><p>초대한 회원 #' + id + ' · ' + (reason === '지급 완료' ? '1개월 무료 쿠폰 1매 지급 완료' : '지급 제외 · ' + reason) + '</p>' + btn('관리자 화면으로 돌아가기', 'home()', 'primary') + '</div>'
}

function refund(i) {
  modal('환불 요청 검토', row('상품', db.pay[i].item) + row('금액', fmt(db.pay[i].amount) + '원') + '<p>테스트 기록만 변경되며 실제 결제 취소는 발생하지 않습니다.</p><div class=tool>' + btn('반려', 'decide(' + i + ',false)') + btn('승인', 'decide(' + i + ',true)', 'primary') + '</div>')
}

function decide(i, y) {
  db.pay[i].status = y ? '환불 승인' : '환불 반려';
  save('#' + db.pay[i].id + ' ' + db.pay[i].status)
}

function answer(i) {
  let x = db.asks[i];
  modal('문의 상세', '<b>' + esc(x.title) + '</b><p>테스트 답변은 외부로 전송되지 않습니다.</p><label>답변<textarea id=reply>' + esc(x.answer) + '</textarea></label>' + btn('답변 저장', 'replySave(' + i + ')', 'primary'))
}

function replySave(i) {
  if (!$('reply').value.trim()) return;
  db.asks[i].answer = $('reply').value;
  save('문의 답변 저장')
}

function doc(i) {
  if(live)return live.editor.edit(i)
  if (db.docs[i]?.kind === "FAQ") return editFAQ(i);
  let x = db.docs[i] || {};
  modal('콘텐츠 편집', `<form onsubmit="docSave(event,${i})"><label>분류<select name=kind>${['공지사항','서비스 이용약관','개인정보 처리방침','홈 안내'].map(v=>'<option '+(x.kind===v?'selected':'')+'>'+v+'</option>').join('')}</select></label><label>제목<input required name=title value="${esc(x.title)}"></label><label>내용<textarea name=body required>${esc(x.body)}</textarea></label><label class=flex><input name=live type=checkbox ${x.live?'checked':''}>테스트 게시</label><button class=primary>저장</button></form>`)
}

function docSave(e, i) {
  e.preventDefault();
  let x = Object.fromEntries(new FormData(e.target));
  x.at = stamp();
  if (i < 0) db.docs.unshift(x);
  else db.docs[i] = x;
  save(x.kind + ' 저장 · ' + x.title)
}

function alerts() {
  if(live)return live.alerts()
  modal('처리 대기', btn('환불 요청 ' + db.pay.filter(x => x.status === '환불 요청').length + '건', 'go(3)', 'full') + btn('답변 대기 ' + db.asks.filter(x => !x.answer).length + '건', 'go(6)', 'full'))
}

function settings() {
  if(live)return live.settings()
  modal('테스트 환경 설정', '<p>가상 데이터가 이 브라우저에만 저장됩니다. 실제 FACT AI 서버와 연결되지 않습니다. 다른 기기에서 열면 기록이 공유되지 않습니다.</p>' + btn('테스트 데이터 초기화', 'resetAll()', 'full'))
}

function resetAll() {
  if (confirm('이 브라우저의 테스트 변경사항을 모두 지우고 초기 상태로 돌아갈까요?')) {
    localStorage.removeItem(key);
    home()
  }
}
window.addEventListener('storage', e => {
  if (e.key === key) location.reload()
})
document.addEventListener('click', e => {
  if (!e.target.closest('aside,.mobile')) $('side')?.classList.remove('show')
})
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') $('side')?.classList.remove('show')
})
