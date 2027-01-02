let planFilter = '',
  selectedMembers = new Set(),
  fixedId = null
const csStyle = document.createElement('style')
csStyle.textContent = `
.planLine{display:flex;align-items:center;gap:8px;min-height:31px}.planLine+.planLine{margin-top:4px}.planLine b{font-size:14px}.planLine .manual{background:#f2edff;color:#7641c5}.planLine .gift{background:#fff1d9;color:#a85c02}.planLine .paid{background:#e8f0ff;color:#244ed2}.couponGrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(315px,100%),1fr));gap:16px}.couponGrid .card{display:flex;flex-direction:column}.couponGrid .ticket{margin:0 0 14px;background:linear-gradient(110deg,#254fde,#5c84ff)}.couponGrid .ticket b{overflow-wrap:anywhere;margin-right:27%;font-size:19px}.couponGrid .ticket svg{width:29%}.couponGrid .tool{margin-top:auto;padding-top:14px}.couponGrid .tool button{flex:1}.cpBox{width:min(530px,95vw)}.cpBox .notice,.cpBox h2,.cpBox b{overflow-wrap:anywhere}.cpBox .info{flex-wrap:wrap}.cpBox .tool button{flex:1}.cpBox textarea{min-height:65px}.cpBox select{width:100%}.cpBox .pick{display:flex;margin:0;padding:10px;align-items:center;border-bottom:1px solid var(--line);cursor:pointer}.pick small{display:block;overflow-wrap:anywhere}.pick input{flex-shrink:0}.pick:hover{background:#f5f8ff}.pick:has(input:checked){background:#eef3ff}.pick:has(input:disabled){color:#8995a9}.pick .pill{margin-left:auto}.memberPick{max-height:200px;overflow:auto;border:1px solid var(--line);border-radius:10px}.pickLabel{margin:12px 0 6px}.chosen{display:flex;gap:6px;flex-wrap:wrap;max-height:110px;overflow:auto;padding-top:6px}.chosen button{font-size:13px;padding:5px 8px}.cpBox .error{color:#c33c2a}.passList>.row{flex-wrap:wrap}.wallet{background:#f7f9ff;padding:10px 13px;border-radius:9px;margin-top:12px}.wallet summary{font-size:14px;color:#3054bb}.wallet .row{border-top:1px solid var(--line);margin-top:9px;padding-top:10px;overflow-wrap:anywhere}.wallet small{display:block}.cpBox .footnote{padding:9px 0;font-size:13px;color:#67758c}.cpBox label{min-width:0}.cpBox .fields{grid-template-columns:1fr 1fr}.cpBox .fields input{width:100%}`
document.head.append(csStyle)
db.templates ??= []
if (!db.couponHistoryLoaded) {
  for (const m of db.m) {
    if (m.until || m.status === '탈퇴') continue
    let dates = db.cp.filter(c => !c.template && c.id === m.id && c.used).map(c => c.used).sort()
    for (let d of dates) {
      if (!m.until || m.until < d) m.couponStart = d
      m.until = monthEnd(m.until >= d ? shift(m.until, 1) : d)
    }
  }
  db.couponHistoryLoaded = true
  localStorage.setItem(key, JSON.stringify(db))
}

function benefits(m) {
  if(live)return m.benefits
  if (m.status === '탈퇴') return [{
    type: '—',
    name: '',
    left: '—',
    end: '—'
  }]
  let items = m.passes.filter(x => passState(x) === '이용 중').map(x => ({
    type: x.origin === '결제' ? '유료' : x.origin === '관리자 지급' ? '관리자 무상' : x.origin.startsWith('쿠폰') ? '쿠폰' : '무료',
    name: x.name,
    left: remaining(x),
    end: x.end
  }))
  if (m.until >= date()) items.push({
    type: '쿠폰',
    name: '1개월 무료',
    left: '기간제',
    end: m.until
  })
  return items.length ? items : [{
    type: '이용권 없음',
    name: '',
    left: '—',
    end: '—'
  }]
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
const cName = c => c.name || '친구 초대 1개월 무료',
  benefitText = x => x.plan ? x.plan.name + ' · ' + x.plan.days + '일 · ' + cap(x.plan.count, '회') + ' · 1회 ' + fmt(x.plan.chars) + '자' : '1개월 무료 이용',
  available = t => t.on && (!t.max || issuedCount(t) < t.max),
  issuedCount = t => db.cp.filter(c => c.template === t.id).length,
  template = id => db.templates.find(t => t.id === id)

function couponPage() {
  let top = title('쿠폰 관리', (tab ? btn(ic(13, 16) + 'CSV 다운로드', 'csv()') : '') + btn('쿠폰 지급', 'sendCoupon()', 'blue') + btn('+ 쿠폰 등록', 'newCoupon()', 'primary')) + tabs(['등록 쿠폰', '지급 내역'])
  if (tab) return top + listBody()
  return top + '<p class=note>쿠폰은 회원이 사용할 때 혜택이 시작됩니다. 즉시 적용할 때는 회원 상세에서 이용권을 지급하세요.</p><div class=couponGrid>' + (db.templates.filter(inPeriod).map(t => {
    let n = issuedCount(t)
    return `<article class=card>${ticket().replace('친구 초대 리워드','관리자 지급').replace('1개월 무료 쿠폰',()=>esc(t.name))}<div class=row>${pill(!t.on?'지급 중지':available(t)?'지급 가능':'한도 도달',available(t)?'green':'')}<small>등록일 ${t.at.slice(0,10)}</small></div><p style="overflow-wrap:anywhere">${esc(benefitText(t))}</p>${row('사용 기한','지급일 포함 '+t.ttl+'일')+row('누적 지급',n+'매 / '+cap(t.max,'매'))+row('회원별 지급 기준','1인 1매')}<div class=tool>${btn(t.on?'지급 중지':'지급 재개','switchCoupon('+t.id+')')+(available(t)?btn('회원 선택 후 지급','sendCoupon('+t.id+')','primary'):btn('지급 내역','go(5,1,decodeURIComponent(\''+encodeURIComponent(t.name).replaceAll("'","%27")+'\'))'))}</div></article>`
  }).join('') || (periodActive() ? '<div class=card>해당 기간에 등록한 쿠폰이 없습니다.</div>' : '')) + (periodActive() ? '' : '<article class=card>' + ticket() + row('자동 지급', '초대 링크로 신규 가입 시') + row('지급 대상', '초대한 회원') + row('누적 지급', issued() + '매') + '<div class=tool>' + btn('친구 초대 설정', 'go(4,1)') + '</div></article>') + '</div>'
}

function box(s, html) {
  modal(s, html);
  $('modal').className = 'cpBox';
  $('modal').scrollTop = 0
}

function newCoupon() {
  if (page !== 5) go(5);
  box('쿠폰 등록', `<form onsubmit="registerCoupon(event)"><label>쿠폰명<input name=label required maxlength=40 placeholder="예) 오픈 기념 교정 쿠폰"></label><label>사용 시 적용할 혜택<select name=benefit onchange="describeCoupon(this)"><option value="">1개월 무료 이용</option>${db.plans.map((x,i)=>x.live?'<option value="'+i+'">'+esc(x.name)+' · '+x.days+'일 · '+cap(x.count,'회')+'</option>':'').join('')}</select></label><div id=benefitPreview class=notice>사용일부터 1개월간 무료로 이용합니다. 무료 쿠폰을 사용 중이면 기존 종료일 다음 날부터 연장됩니다.</div><div class=fields>${num('사용 기한 (일)','ttl',30,1,3650)}<label>최대 지급 수량 (매)<input name=max type=number min=1 max=1000000 placeholder="무제한"></label></div><p>사용 기한은 지급일을 포함합니다. 같은 쿠폰은 회원당 한 번만 지급할 수 있습니다.</p><p class=error id=err></p><div class=tool>${btn('취소','closeBox()')}<button>등록</button><button name=issue value=yes class=primary>등록 후 지급</button></div></form>`)
}

function describeCoupon(el) {
  $('benefitPreview').textContent = el.value === '' ? '사용일부터 1개월 무료 이용 · 기존 무료 쿠폰 종료일 다음 날부터 연장' : '사용 시 ' + benefitText({
    plan: db.plans[el.value]
  }) + ' 적용. 등록 당시 조건으로 무상 지급됩니다.'
}

function registerCoupon(e) {
  e.preventDefault();
  let f = e.target.elements,
    name = f.label.value.trim()
  if (!name || name === '친구 초대 1개월 무료' || db.templates.some(t => t.name.toLowerCase() === name.toLowerCase())) return $('err').textContent = '쿠폰명을 입력하거나 이미 등록된 이름을 변경하세요.'
  let t = {
    name,
    ttl: +f.ttl.value,
    max: +f.max.value,
    id: db.templates.length + 1,
    at: stamp(),
    on: true,
    plan: f.benefit.value === '' ? null : {
      ...db.plans[f.benefit.value]
    }
  }
  db.templates.unshift(t);
  tab = 0;
  filter = query = '';
  save('쿠폰 등록 · ' + name);
  if (e.submitter?.value === 'yes') sendCoupon(t.id)
}

function switchCoupon(id) {
  let t = template(id);
  t.on = !t.on;
  save(t.name + (t.on ? ' 지급 재개' : ' 지급 중지'))
}

function sendCoupon(id = null, mid = null) {
  fixedId = mid;
  selectedMembers = new Set(mid ? [mid] : [])
  let opts = db.templates.filter(available)
  if (!opts.length) {
    fixedId = null;
    return box('쿠폰 지급', '<p>직접 지급할 수 있는 쿠폰이 없습니다. 쿠폰을 등록하거나 지급 중지를 해제하세요.</p>' + btn('쿠폰 등록', 'newCoupon()', 'primary full') + btn('등록 쿠폰 보기', 'go(5)', 'full'))
  }
  box('쿠폰 지급', `<form onsubmit="give(event)"><label>지급할 쿠폰<select name=coupon id=pickCoupon onchange="changeCoupon()">${opts.map(t=>'<option value="'+t.id+'" '+(t.id===id?'selected':'')+'>'+esc(t.name)+'</option>').join('')}</select></label><div class=notice id=info></div>${mid?'':'<label class=pickLabel>지급 대상 검색<input id=look placeholder="회원 번호, 닉네임, 이메일" oninput="pickList()"></label>'}<div id=pickList class=memberPick></div><div id=chosen class=chosen></div><label>지급 사유<textarea required name=reason maxlength=200 placeholder="예) 고객 문의 보상"></textarea></label><p class=error id=err></p><div class=tool>${btn('취소','closeBox()')}<button id=issue class=primary>지급 확정</button></div></form>`);
  changeCoupon()
}

function issueBlock(t, m) {
  return m.status !== '정상' ? m.status : db.cp.some(c => c.template === t.id && c.id === m.id) ? '이미 지급' : ''
}

function changeCoupon() {
  let t = template(+$('pickCoupon').value)
  selectedMembers = new Set(fixedId && !issueBlock(t, member(fixedId)) ? [fixedId] : [])
  $('info').innerHTML = esc(benefitText(t)) + '<br>사용 기한 ' + shift(date(), t.ttl - 1) + '까지 · 지급 가능 ' + (t.max ? t.max - issuedCount(t) + '매' : '무제한')
  pickList()
}

function pickList() {
  let t = template(+$('pickCoupon').value),
    q = $('look')?.value.trim().toLowerCase() || ''
  let ms = fixedId ? [member(fixedId)] : db.m.slice().reverse().filter(m => [m.id, m.name, m.email].join(' ').toLowerCase().includes(q))
  $('pickList').innerHTML = ms.map(m => {
    let why = issueBlock(t, m);
    return `<label class=pick>${fixedId?'':'<input type=checkbox '+(why?'disabled':'')+(selectedMembers.has(m.id)?' checked':'')+' onchange="choose('+m.id+',this.checked)">'}<span>${nick(m.id)} #${m.id}<small>${esc(m.email)}</small></span>${why?pill(why):''}</label>`
  }).join('') || '<p>검색 결과가 없습니다.</p>'
  updateSelection()
}

function choose(id, b) {
  if (b) selectedMembers.add(id);
  else selectedMembers.delete(id);
  updateSelection()
}

function updateSelection() {
  let n = selectedMembers.size,
    t = template(+$('pickCoupon').value),
    over = t.max && n + issuedCount(t) > t.max
  $('chosen').innerHTML = fixedId ? '' : [...selectedMembers].map(id => btn(nick(id) + ' #' + id + ' ×', 'selectedMembers.delete(' + id + ');pickList()', 'blue')).join('')
  $('err').textContent = over ? '남은 지급 수량을 초과했습니다. 선택한 회원을 줄이세요.' : ''
  $('issue').disabled = !n || !!over;
  $('issue').textContent = n + '명에게 지급 확정'
}

function give(e) {
  e.preventDefault();
  let t = template(+$('pickCoupon').value),
    reason = e.target.elements.reason.value.trim(),
    ids = [...selectedMembers]
  if (!reason) return $('err').textContent = '지급 사유를 입력하세요.'
  if (!available(t) || !ids.length || t.max && ids.length + issuedCount(t) > t.max || ids.some(id => issueBlock(t, member(id)))) return $('err').textContent = '지급 한도와 회원 상태를 다시 확인하세요.'
  let at = stamp()
  for (let id of ids) {
    db.cp.unshift({
      id,
      at,
      end: shift(date(), t.ttl - 1),
      used: '',
      name: t.name,
      template: t.id,
      reason,
      plan: t.plan
    });
    db.logs.unshift({
      memberId: id,
      at,
      s: '#' + id + ' 쿠폰 지급 · ' + t.name + ' · ' + reason
    })
  }
  if (fixedId) {
    localStorage.setItem(key, JSON.stringify(db));
    closeBox();
    render();
    detail(fixedId)
  } else {
    tab = 1;
    filter = '';
    query = t.name;
    limit = 15;
    save(t.name + ' · ' + ids.length + '명 지급 완료')
  }
}

function wallet(id) {
  const list = db.cp.map((c, i) => ({
    c,
    i
  })).filter(({
    c
  }) => c.id === id && status(c) === '사용 가능')
  return list.length ? '<details class=wallet><summary>사용 가능 쿠폰 ' + list.length + '매</summary>' + list.map(({
    c,
    i
  }) => '<div class=row><b>' + esc(cName(c)) + '<small>' + c.end + '까지</small></b>' + btn('상세', 'coupon(' + i + ')') + '</div>').join('') + '</details>' : ''
}

function coupon(i) {
  let c = db.cp[i],
    m = member(c.id)
  box(esc(cName(c)), row('회원', nick(c.id) + ' #' + c.id) + row('회원 상태', m.status) + row('지급 경로', c.template ? '관리자' : '친구 초대') + row('쿠폰 상태', status(c)) + row('지급일시', c.at) + row('사용 기한', c.end) + row('사용일', c.used || '—') + '<div class=notice>' + esc(benefitText(c)) + (c.reason ? '<br>지급 사유 · ' + esc(c.reason) : '') + '</div>' + (status(c) === '사용 가능' ? '<p class=footnote>사용 테스트 시 해당 회원의 이용 내역에 혜택이 적용됩니다.</p><div class=tool>' + btn('회수', 'use(' + i + ',true)') + (m.status === '정상' ? btn('사용 테스트', 'use(' + i + ',false)', 'primary') : '') + '</div>' : '') + btn('회원 상세 보기', 'detail(' + m.id + ')', 'link full'))
}

function use(i, revoke) {
  let c = db.cp[i],
    m = member(c.id)
  if (status(c) !== '사용 가능' || !confirm(revoke ? '쿠폰을 회수할까요?' : '회원에게 ' + benefitText(c) + ' 혜택을 적용할까요?')) return
  if (revoke) c.revoked = true
  else {
    if (m.status !== '정상') return
    c.used = date()
    if (c.plan) {
      let x = c.plan;
      m.passes.unshift({
        name: x.name,
        origin: '쿠폰 · ' + c.name,
        chars: x.chars,
        count: x.count,
        used: 0,
        start: date(),
        end: shift(date(), x.days - 1)
      })
    } else {
      if (!m.until || m.until < date()) m.couponStart = date();
      m.until = monthEnd(m.until >= date() ? shift(m.until, 1) : date())
    }
  }
  let s = '#' + m.id + ' · ' + cName(c) + ' · ' + status(c)
  db.logs.unshift({
    at: stamp(),
    memberId: m.id,
    s
  });
  localStorage.setItem(key, JSON.stringify(db));
  closeBox();
  render();
  if (page === 1 || page === 0) detail(m.id);
  else toast(s)
}

let planName = null,
  planKeys = []
const usageStyle = document.createElement('style')
usageStyle.textContent = `
.usage{margin:0 0 20px}.usage .row{flex-wrap:wrap;margin-bottom:10px}.usageCards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(154px,100%),1fr));gap:10px}.usageCards button{white-space:normal;display:block;text-align:left;padding:14px 16px;border-radius:13px;border:1px solid #dfe6f1;overflow-wrap:anywhere;color:#52627b;line-height:1.4}.usageCards button.active{background:#edf3ff;border-color:#426bfa;color:#244ddd;box-shadow:0 0 0 1px #426bfa inset}.usageCards button b{font-size:24px;color:#1c2d4c;margin-right:4px}.usageCards button.active b{color:#244ddd}.usageCards button div{margin-top:8px}.usageCards i{display:inline-block;width:9px;height:9px;background:var(--tone);border-radius:3px;margin-right:7px}.usageCards button:hover{border-color:#426bfa}.usage small{line-height:1.4}.usage .help{display:block;margin-top:9px}.planGrid .seeUsers{width:100%;margin:0 0 10px;justify-content:space-between;flex:0 0 auto;background:#edf3ff;color:#294ed0;border:0}.planGrid .seeUsers b{font-size:16px}.planLine.selectedPlan{background:#edf3ff;border-radius:6px;padding:2px 7px;color:#264ccc}.memberTable td,.memberTable th{padding-inline:14px}.memberTable .wrap{max-height:66vh}.memberTable th{position:sticky;top:0;z-index:1}.memberTable .planLine{min-width:max-content;white-space:nowrap;overflow-wrap:normal}.memberTable .planLine b{line-height:1.4;white-space:nowrap}.memberTable .table>.row{flex-wrap:wrap}
@media(max-width:650px){.usageCards{grid-template-columns:1fr 1fr}.usageCards button{padding:10px}.usageCards button b{font-size:20px}.memberTable td,.memberTable th{padding-inline:8px}.memberTable td:first-child,.memberTable th:first-child{display:none}.memberTable .planLine{min-width:max-content}.memberTable td:nth-child(2){max-width:90px;white-space:normal;overflow-wrap:anywhere}}
`
document.head.append(usageStyle)

function planMatches(b, name) {
  return name === null || b.name === name
}

function userCount(name) {
  return db.m.filter(m => m.status === '정상' && benefits(m).some(b => planMatches(b, name))).length
}
let byType = false,
  segment = null
usageStyle.textContent += `
.usage{padding:22px 24px}.usage .row{margin-bottom:14px}.mode{display:flex;background:#eff3f9;border-radius:9px;padding:3px}.mode button{background:transparent;border:none;color:#5a6881;padding:6px 14px}.mode .on{background:white;color:#2c56de;box-shadow:0 1px 4px #213f7320}.visual{display:grid;grid-template-columns:minmax(220px,30%) 1fr;align-items:center;gap:5%}.ring{min-width:0;position:relative;max-width:234px;margin:0 auto;width:100%}.ring svg{width:100%;display:block}.ring path{cursor:pointer;transition:opacity .16s}.ring path:hover,.ring path:focus{opacity:.73;outline:none}.centerNum{position:absolute;inset:23%;display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:none}.centerNum strong{font:700 31px Arial;color:#152542}.centerNum small{font-size:14px}.keyRows{display:grid;gap:3px}.keyRows button{display:grid;grid-template-columns:minmax(106px,1.5fr) minmax(60px,1fr) 72px 64px;gap:13px;align-items:center;border:1px solid transparent;text-align:left;padding:10px 12px;border-radius:9px}.keyRows button:hover,.keyRows button.chosenKey{background:#f2f6ff;border-color:#dce7ff}.keyRows button span:first-child{display:flex;align-items:center;gap:10px;white-space:normal;overflow-wrap:anywhere}.keyRows i{display:inline-block;width:11px;height:11px;flex:none;border-radius:4px;background:var(--tone)}.keyRows b,.keyRows em{font-style:normal;text-align:right;font-variant-numeric:tabular-nums}.keyRows em{color:#63738b;font-weight:500}.meter{height:7px;border-radius:8px;background:#eff2f8}.meter i{height:100%;display:block}.usageFooter{border-top:1px solid #edf0f6;margin-top:16px;padding-top:13px;display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap}.usageFooter .link{white-space:normal}.usage .muted{margin-bottom:12px}.keyRows button:disabled{opacity:.65}.keyRows button:disabled:hover{background:white;border-color:transparent}
@media(max-width:800px){.visual{grid-template-columns:1fr;gap:8px}.ring{width:183px}.keyRows button{padding:8px 3px;grid-template-columns:minmax(87px,1fr) minmax(25px,.45fr) 52px 51px;gap:5px;font-size:13px}.keyRows button span:first-child{gap:5px}.usage h2{font-size:17px}.mode button{padding:5px 10px}.centerNum strong{font-size:26px}}
`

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
    if (n) arcs += `<path d="${slicePath(part+gap,part+share-gap)}" fill="none" stroke="${color}" stroke-width="${segment===k?37:31}" opacity="${segment&&segment!==k?.42:1}" role="button" aria-label="${info}" tabindex="0" onclick="choosePlan(${i})" onkeydown="if(event.key==='Enter')choosePlan(${i})"><title>${info}</title></path>`
    part += share
    legend += `<button type=button style="--tone:${color}" class="${segment===k?'chosenKey':''}" aria-pressed="${segment===k}" onclick="choosePlan(${i})" ${n?'':'disabled'}><span><i></i>${name}</span><span class=meter><i style="width:${share*100}%"></i></span><b>${fmt(n)}명</b><em>${pct}</em></button>`
  })
  const idx = planKeys.push('none') - 1
  return `<section class="usage card"><div class=row><h2>${restricted?'이용 제한 회원의 요금제 보유 비중':byType?'무료·유료 이용 비중':'요금제별 이용 비중'}</h2><div class=mode>${btn('요금제별','switchMode(false)',byType?'':'on')+btn('이용 구분별','switchMode(true)',byType?'on':'')}</div></div><div class=muted>오늘 · ${restricted?'이용 제한':'정상'} 회원 ${fmt(list.length)}명 중 이용권 보유자 기준</div><div class=visual><div class=ring><svg viewBox="0 0 224 224"><circle cx="112" cy="112" r="89" stroke="#eef2fa" stroke-width="30" fill="none"/>${arcs}</svg><div class=centerNum><small>${restricted?'이용권 보유':'현재 이용'}</small><strong>${fmt(total)}<small>명</small></strong></div></div><div class=keyRows>${total?legend:'<p>유효한 이용권을 보유한 회원이 없습니다.</p>'}</div></div><div class=usageFooter><small>서로 다른 ${byType?'이용 구분':'요금제'}을 함께 쓰는 회원은 복수 이용으로 한 번만 집계됩니다.</small><div class=flex>${btn('이용권 없음 '+fmt(none)+'명','choosePlan('+idx+')',segment==='none'?'on':'link')}${segment!==null||planName!==null?btn('선택 해제','choosePlan(-1)'):''}</div></div></section>`.replace('요금제을', '요금제를')
}
