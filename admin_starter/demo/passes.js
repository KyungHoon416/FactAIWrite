const passStyle = document.createElement('style')
passStyle.textContent = `
dialog.memberBox{width:min(850px,95vw);padding:26px}dialog.memberBox>.row{padding-bottom:14px;border-bottom:1px solid var(--line)}.memberLayout{display:grid;grid-template-columns:minmax(220px, .85fr) minmax(0,1.45fr);gap:26px}.profile{min-width:0;overflow-wrap:anywhere}.profile .info{font-size:13px}.profile textarea{min-height:70px}.profile .tool button{font-size:13px;padding:7px 9px}.profile h2{margin-top:12px}.passCard{padding:16px;background:#f6f9ff;border:1px solid #dae5ff;border-radius:13px;margin:12px 0;overflow-wrap:anywhere}.passCard .row span:first-child{flex-shrink:0}.passCard h3{min-width:0}.quota{font-size:24px;letter-spacing:-.7px;margin:12px 0 6px;font-weight:700;color:#3158db}.track{height:6px;border-radius:6px;background:#dce5f8;overflow:hidden;margin-bottom:12px}.track i{display:block;height:100%;background:#4569f5}.passCard .info{padding:4px 0}.passCard button{padding:6px 11px;font-size:13px}.passCard .row{flex-wrap:wrap}.passList{min-width:0}.passList details{padding-bottom:5px}.passList .past{background:#fafbfd;border-color:var(--line)}.past .quota{color:#52637b}.logText{white-space:pre-wrap;overflow-wrap:anywhere;min-width:230px}.historyEntry{border-top:1px solid var(--line);padding:11px 0;font-size:14px;overflow-wrap:anywhere}.passForm .info{flex-wrap:wrap;overflow-wrap:anywhere}.passForm textarea{min-height:78px}.passForm select{width:100%}.passForm .tool button{flex:1}.passForm .notice{margin-top:10px}.passForm .notice .info{padding:3px 0}.passForm .notice b{text-align:right}.passForm h3{overflow-wrap:anywhere}.passForm{min-width:0}.passForm label{min-width:0}.memberBox .profile .info span{flex-shrink:0}
@media(max-width:710px){dialog.memberBox{padding:17px}.memberLayout{display:flex;flex-direction:column;gap:16px}.profile{order:2}.passList{order:1}.memberBox h2{font-size:17px}.passCard .info{font-size:13px}.memberBox .primary{font-size:13px}}
`
document.head.append(passStyle)

function initialPass(m) {
  m.passes = []
  if (m.status === '탈퇴') return
  const purchase = db.pay.find(x => x.id === m.id && x.status !== '환불 승인')
  const plan = purchase ? (purchase.item === '20회권' ? db.plans[1] : db.plans[2]) : db.plans[0]
  if (!plan || (!purchase && !plan.live)) return
  const start = (purchase || m).at.slice(0, 10),
    end = shift(start, plan.days - 1)
  const done = db.ed.filter(e => e.id === m.id && e.status === '완료' && e.at.slice(0, 10) >= start && e.at.slice(0, 10) <= end).length
  m.passes.push({
    name: plan.name,
    start,
    end,
    count: plan.count,
    chars: plan.chars,
    used: plan.count ? Math.min(done, plan.count) : done,
    origin: purchase ? '결제' : '가입 혜택'
  })
}
if (db.m.some(m => !m.passes)) {
  db.m.filter(m => !m.passes).forEach(initialPass)
  localStorage.setItem(key, JSON.stringify(db))
}
const remaining = x => x.count ? Math.max(0, x.count - x.used) + '회' : '무제한'
const passState = x => x.end < date() ? '기간 만료' : x.start > date() ? '시작 예정' : x.count && x.used >= x.count ? '횟수 소진' : '이용 중'

function passCard(x, id, i, enabled) {
  const state = passState(x),
    cur = state === '이용 중',
    extend = enabled && (cur || state === '시작 예정') && i >= 0
  return `<article class="passCard ${cur?'':'past'}"><div class=row><h3>${esc(x.name)}</h3>${pill(state,cur?'green':state==='시작 예정'?'blue':'')}</div><small>${esc(x.origin)}${x.chars?' · 1회 최대 '+fmt(x.chars)+'자':''}</small><div class=quota>${remaining(x)} <small>${x.count?'남음 / 총 '+fmt(x.count)+'회':'교정'}</small></div>${x.count?'<div class=track><i style="width:'+Math.max(0,100-x.used*100/x.count)+'%"></i></div>':''}${row('이용 기간',(x.start||'시작일 미기록')+' ~ '+x.end)}<div class="row info"><span>${cur?'오늘 포함 '+(1+Math.round((Date.parse(x.end)-Date.parse(date()))/day))+'일 남음':state}</span>${extend?btn('기간 연장','passForm('+id+','+i+')'):''}</div></article>`
}

function detail(id) {
  if(live)return live.detail(member(id))
  const m = member(id),
    normal = m.status === '정상',
    left = m.status === '탈퇴',
    k = db.ed.filter(x => x.id === id && x.status === '완료'),
    cs = db.cp.filter(x => x.id === id)
  let current = '',
    next = '',
    past = ''
  m.passes.forEach((x, i) => {
    let card = passCard(x, id, i, normal),
      s = passState(x);
    if (s === '이용 중') current += card;
    else if (s === '시작 예정') next += card;
    else past += card
  })
  let history = db.logs.filter(x => x.memberId === id).map(x => '<div class=historyEntry><small>' + x.at + ' · 관리자</small><br>' + esc(x.s) + '</div>').join('')
  let profile = `<section class=profile><div class=row><span class=avatar>${esc(Array.from(m.name)[0])}</span>${pill(m.status,normal?'green':left?'':'red')}</div><h2>${nick(id)}</h2><p>${esc(m.email||'—')}</p>${row('가입 경로',joinLabel(m))+row('가입 방식',signupMethodOf(m))+row('가입일시',m.at)+row('탈퇴일시',m.left||'—')+row('이메일 수신 동의',left?'—':m.ad?'동의':'미동의')+row('교정 완료',k.length+'회')+row('초대 성공',db.ref.filter(x=>x.id===id).length+'명')+row('사용 가능 쿠폰',cs.filter(c=>status(c)==='사용 가능').length+'매')+row('전체 발급 쿠폰',cs.length+'매')+row('무료 쿠폰 종료일',m.until||'—')}${left?'':'<label>관리자 메모<textarea id=note>'+esc(m.note)+'</textarea></label><div class=tool>'+btn('메모 저장','memo('+id+')')+btn(normal?'이용 제한':'제한 해제','restrict('+id+')')+btn('초대 테스트','testInvite('+id+')')+'</div>'}</section>`
  let panel = left ? '<div class=notice>탈퇴 회원은 이용권을 지급하거나 연장할 수 없습니다.</div>' : `
 ${normal?'':'<div class=notice>이용 제한 중입니다. 제한을 해제하면 이용권 관리가 가능합니다.</div>'}
 <div class=row><h2>현재 요금제</h2><div class=tool>${normal?btn('쿠폰 지급','sendCoupon(null,'+id+')','blue')+btn('+ 이용권 지급','passForm('+id+',-1)','primary'):''}</div></div>
 ${wallet(id)}${current||(m.until>=date()?'':'<p class=answer>현재 이용 중인 요금제가 없습니다.</p>')}
 ${m.until>=date()?'<div class=notice>무료 쿠폰 적용 중 · '+(m.couponStart?m.couponStart+' ~ ':'')+m.until+'까지</div>':''}
 ${next?'<h3>시작 예정</h3>'+next:''}
 ${past?'<details><summary>만료·소진 이용권</summary>'+past+'</details>':''}`
  modal('회원 상세 · #' + id + ' · ' + nick(id), '<div class=memberLayout>' + profile + '<section class=passList>' + panel + '<details ' + (history ? 'open' : '') + '><summary>지급·연장 이력</summary>' + (history || '<p>처리 내역이 없습니다.</p>') + '</details></section></div>')
  $('modal').className = 'memberBox';
  $('modal').scrollTop = 0
}
let noteDraft

function passForm(id, i) {
  const m = member(id),
    x = m.passes[i],
    grant = i === -1
  if (m.status !== '정상') return
  noteDraft = $('note')?.value ?? m.note
  const options = db.plans.map((p, j) => p.live ? '<option value="' + j + '">' + esc(p.name) + ' · ' + cap(p.count, '회') + ' / ' + p.days + '일</option>' : '').join('')
  const fields = grant ? `<label>지급할 요금제<select required name=plan>${options}</select></label><label>이용 시작일<input required type=date name=start min="${date()}" max="2100-12-31" value="${date()}"></label><p>관리자 무상 지급입니다. 기존 이용권은 유지되며 기간이 겹치면 두 이용권이 함께 표시됩니다.</p>` : `<label>추가 이용 일수<input required type=number name=days min=1 max=3650 value=7></label><p>기존 종료일에 입력한 일수를 더합니다. 교정 횟수는 그대로 유지됩니다.</p>`
  modal(grant ? '이용권 지급' : '기간 연장', !options && grant ? '<p>게시 중인 요금제가 없습니다.</p>' + btn('요금제 설정', 'go(9)') : `<form class=passForm onsubmit="applyPass(event,${id},${i})"><h3>${nick(id)} · #${id}</h3><p>${esc(m.email)}</p>${fields}<div class=notice id=passPreview></div><label>처리 사유 (필수)<textarea name=reason maxlength=250 required placeholder="예) 교정 서비스 장애 보상"></textarea></label><p role=alert id=passError style="color:#bd4228"></p><div class=tool>${btn('취소','backDetail('+id+')')}<button class=primary>${grant?'지급 확정':'연장 확정'}</button></div></form>`)
  const f = $('modal').querySelector('form');
  if (!f) return
  f.oninput = () => previewPass(f, m, i);
  f.oninput()
}

function backDetail(id) {
  detail(id);
  if ($('note')) $('note').value = noteDraft
}

function previewPass(f, m, i) {
  const grant = i === -1,
    v = f.elements,
    x = grant ? db.plans[v.plan.value] : m.passes[i],
    start = grant ? v.start.value : x.start,
    n = grant ? x.days : +v.days.value
  $('passError').textContent = ''
  if (!x || !(grant ? v.start : v.days).validity.valid || start.length !== 10) {
    $('passPreview').textContent = '올바른 날짜 또는 연장 일수를 입력하세요.';
    return
  }
  const end = grant ? shift(start, n - 1) : shift(x.end, n)
  if (end.length !== 10 || end < start) {
    $('passPreview').textContent = '종료일을 확인하세요.';
    return
  }
  const before = m.passes.filter(y => passState(y) === '이용 중').map(y => esc(y.name) + ' ' + remaining(y)).join(', ') || '없음'
  $('passPreview').innerHTML = (grant ? row('현재 이용권', before) : row('기존 종료일', x.end)) + row(grant ? '추가 이용권' : '연장 대상', esc(x.name)) + row('처리 후 이용 기간', start + ' ~ ' + end) + row('잔여 교정 횟수', grant ? cap(x.count, '회') : remaining(x)) + row('1회 최대 글자 수', fmt(x.chars) + '자')
  return {
    start,
    end,
    x,
    n
  }
}

function applyPass(e, id, i) {
  e.preventDefault()
  const m = member(id),
    f = e.target,
    reason = f.elements.reason.value.trim(),
    change = previewPass(f, m, i)
  if (!change || m.status !== '정상') return
  if (!reason) {
    $('passError').textContent = '처리 사유를 입력하세요.';
    return
  }
  const {
    start,
    end,
    x,
    n
  } = change
  let info
  if (i === -1) {
    if (!x.live || start < date()) return
    m.passes.unshift({
      name: x.name,
      chars: x.chars,
      count: x.count,
      used: 0,
      start,
      end,
      origin: '관리자 지급'
    })
    info = '이용권 지급 · ' + x.name + ' · ' + cap(x.count, '회') + ' · ' + start + ' ~ ' + end
  } else {
    if (!['시작 예정', '이용 중'].includes(passState(x))) return
    info = '기간 연장 · ' + x.name + ' · ' + n + '일 · ' + x.end + ' → ' + end + ' · 잔여 ' + remaining(x)
    x.end = end
  }
  db.logs.unshift({
    memberId: id,
    at: stamp(),
    s: '#' + id + ' ' + info + ' · 사유 ' + reason
  })
  localStorage.setItem(key, JSON.stringify(db));
  closeBox();
  render();
  backDetail(id)
}
