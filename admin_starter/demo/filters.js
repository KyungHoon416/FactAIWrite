const periods = new Map()
const periodKey = () => page === 5 ? 'coupon' + tab : page

function timeFields() {
  return [null, {
    at: '가입일',
    left: '탈퇴일'
  }, {
    at: '교정일'
  }, {
    at: '결제일'
  }, {
    at: tab ? '초대 가입일' : '유입일 · 가입일 · 사용일'
  }, tab ? {
    at: '지급일',
    used: '사용일',
    end: '사용 기한'
  } : {
    at: '등록일'
  }, {
    at: '접수일'
  }, {
    at: '최종 수정일'
  }, {
    at: '작업일'
  }, {
    at: '최종 수정일'
  }, {
    at: '최종 수정일'
  }][page]
}

function currentPeriod() {
  return periods.get(periodKey()) || {
    field: page === 1 && tab === 3 ? 'left' : 'at',
    start: '',
    end: '',
    preset: 'all'
  }
}

function periodActive() {
  let p = currentPeriod();
  return !!(p.start || p.end)
}

function inPeriod(x) {
  const {
    field,
    start,
    end
  } = currentPeriod()
  if (!start && !end) return true
  const day = (x[field] || '').slice(0, 10)
  return !!day && (!start || day >= start) && (!end || day <= end)
}

function pickPeriod(f) {
  let v = f.preset.value
  if (v === 'custom') return
  f.from.value = v === 'all' ? '' : date(1 - Number(v))
  f.until.value = v === 'all' ? '' : date()
}

function submitPeriod(f) {
  const start = f.from.value,
    end = f.until.value
  if (start && end && start > end) {
    toast('시작일은 종료일보다 늦을 수 없습니다.');
    f.from.focus();
    return
  }
  if (page === 1) {
    joinedVia = f.source.value;
    methodFilter = f.method.value;
    planName = f.product?.value || null;
    planFilter = f.kind?.value || '';
    segment = null
    if (planFilter === '이용권 없음') planName = null
  }
  periods.set(periodKey(), {
    field: f.basis.value,
    start,
    end,
    preset: start || end ? f.preset.value : 'all'
  })
  if (page === 1 && f.basis.value === 'left' && periodActive() && tab !== 3) {
    tab = 3;
    planName = segment = null;
    planFilter = ''
  }
  limit = 15;
  filter = '';
  render()
}

function clearPeriod() {
  periods.delete(periodKey());
  limit = 15;
  filter = '';
  render()
}

function sideDates() {
  let p = currentPeriod(),
    fields = Object.entries(timeFields())
  return `<form class="dates" onsubmit="event.preventDefault();submitPeriod(this)">
 ${page===1?memberFilters():''}
 ${fields.length>1?'<select aria-label="조회 기준" name=basis>'+fields.map(([k,v])=>'<option value="'+k+'" '+(k===p.field?'selected':'')+'>'+v+'</option>').join('')+'</select>':'<b>'+fields[0][1]+'</b><input type=hidden name=basis value=at>'}
 <select name=preset aria-label="조회 기간" onchange="pickPeriod(this.form)">${['all',7,14,30,90,'custom'].map(v=>'<option value="'+v+'" '+(String(v)===p.preset?'selected':'')+'>'+(v==='all'?'전체 기간':v==='custom'?'직접 선택':'최근 '+v+'일')+'</option>').join('')}</select>
 <label>시작일<input name=from type=date value="${p.start}" oninput="this.form.preset.value='custom'"></label>
 <label>종료일<input name=until type=date value="${p.end}" oninput="this.form.preset.value='custom'"></label>
 <button class=primary>조회</button><button type=button onclick="clearPeriod()">기간 초기화</button>${page===1?btn('전체 초기화','resetMembers()'):''}
 ${[7,9,10].includes(page)||page===5&&!tab?'<small style="width:100%;color:#617089">날짜 기록이 없는 항목은 전체 기간에서만 표시됩니다.</small>':''}</form>`
}

let joinedVia = '',
  methodFilter = ''

function signupMethodOf(m) {
  if(live)return m.signupMethod
  if (signupMethods.includes(m.signupMethod)) return m.signupMethod
  // Existing prototype fixtures predate the signup method field.
  const i = m.id - 1001
  if (i >= 0 && i < 426 && (m.email || m.oldMail) === 'writer' + (i + 1) + '@example.com') return signupMethods[i % signupMethods.length]
  return '확인 불가'
}
const joinLabel = m => live ? '—' : db.ref.some(r => r.to === m.id) ? '친구 초대' : '일반'

function memberMatch(m) {
  if (methodFilter && signupMethodOf(m) !== methodFilter) return false
  if (!inPeriod(m) || joinedVia && joinedVia !== joinLabel(m)) return false
  if (planName === null && !planFilter) return true
  return m.status !== '탈퇴' && benefits(m).some(b => (!planFilter || b.type === planFilter) && planMatches(b, planName))
}

function memberFilters() {
  const names = new Set(db.plans.map(x => x.name))
  for (const m of db.m)
    for (const b of benefits(m))
      if (b.name) names.add(b.name)
  if (planName) names.add(planName)
  const select = (label, name, items, chosen) => `<label>${label}<select name="${name}" style="max-width:220px" ${name==='kind'?"onchange=\"if(this.value==='이용권 없음')this.form.product.value=''\"":name==='product'?"onchange=\"if(this.value&&this.form.kind.value==='이용권 없음')this.form.kind.value=''\"":''}><option value="">전체</option>${items.map(s=>`<option value="${esc(s)}" ${chosen===s?'selected':''}>${esc(s)}</option>`).join('')}</select></label>`
  return '<div class="tool" style="flex-basis:100%;flex-wrap:wrap;padding-bottom:12px;border-bottom:1px solid var(--line)">' + select('가입 경로', 'source', live ? [] : ['일반', '친구 초대'], joinedVia) + select('가입 방식', 'method', [...signupMethods, '확인 불가'], methodFilter) + (tab === 3 ? '' : select('현재 요금제', 'product', [...names], planName) + select('이용 구분', 'kind', ['무료', '유료', '관리자 무상', '쿠폰', '이용권 없음'], planFilter)) + '</div>'
}

function memberTab(t) {
  if (periods.has(1) && t !== tab) periods.get(1).field = t === 3 ? 'left' : 'at'
  if (t === 3) {
    planName = null;
    planFilter = ''
  }
  tab = t;
  segment = null;
  limit = 15;
  render()
}

function resetMembers() {
  periods.delete(1);
  go(1, tab)
}
