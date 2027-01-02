pages.push('요금제 설정', 'FAQ 관리')
if (!db.plans) {
  db.plans = [{
    name: '첫 가입 무료',
    price: 0,
    chars: 500,
    count: 20,
    days: 30,
    live: true
  }, {
    name: '교정 20회권',
    price: 5000,
    chars: 500,
    count: 20,
    days: 30,
    live: true
  }, {
    name: 'Plus',
    price: 9900,
    chars: 1000,
    count: 0,
    days: 30,
    live: false
  }]
  db.docs.forEach(x => {
    if (x.kind === 'FAQ') x.cat = '쿠폰'
  })
  localStorage.setItem(key, JSON.stringify(db))
}
const style = document.createElement('style')
style.textContent = '.planGrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(310px,100%),1fr));gap:18px;margin:20px 0}.planGrid article{display:flex;flex-direction:column;overflow-wrap:anywhere}.price{font-size:27px;margin:18px 0}.planGrid .tool{margin-top:auto;padding-top:18px}.planGrid button{flex:1}.planGrid h2{min-width:0}.note{font-size:14px;color:#596985;margin:12px 0 18px}.fields{display:grid;grid-template-columns:1fr 1fr;gap:12px}.fields label{min-width:0;margin:6px 0}details{border-top:1px solid var(--line);padding:16px 0;overflow-wrap:anywhere}summary{cursor:pointer;font-weight:600}details p,.answer{white-space:pre-wrap;overflow-wrap:anywhere}.answer{padding:14px;background:#f6f8fc;border-radius:10px;font-size:14px;margin:14px 0}.checkResult{margin:12px 0}.faqItem{display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--line);gap:16px;padding:20px 0;flex-wrap:wrap}.faqItem>div:first-child{min-width:0;flex:1 1 280px;overflow-wrap:anywhere}.faqItem p{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.faqItem h3{margin-top:8px}.faqItem:last-child{border:none}.faqItem small{margin-left:8px}.grid2{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:15px}@media(max-width:760px){.grid2{grid-template-columns:1fr}}'
document.head.append(style)
const showFlag = x => pill(x.live ? '게시 중' : '비공개', x.live ? 'green' : ''),
  cap = (n, u) => n ? fmt(n) + u : '무제한'

function plans() {
  if(live)return live.plans()
  return title('요금제 설정', btn('이용 조건 테스트', 'simulate()') + btn('+ 요금제 등록', 'editPlan(-1)', 'primary')) +
    '<div class=notice>테스트 요금제입니다. 가격은 부가세 포함이며 이용 기간은 시작일을 1일로 계산합니다. 친구 초대 쿠폰은 별도로 1개월이 적용됩니다.</div><div class=planGrid>' +
    (db.plans.map((x, i) => !inPeriod(x) ? "" : `<article class=card><div class=row><h2>${esc(x.name)}</h2>${showFlag(x)}</div><b class=price>${x.price?fmt(x.price)+'원':'무료'}</b><button class=seeUsers onclick="go(1,1,'',db.plans[${i}].name)">이용 회원 보기 <b>${userCount(x.name)}명</b></button><div class=divider>${row('1회 최대 글자 수',fmt(x.chars)+'자')+row('기간 내 교정 횟수',cap(x.count,'회'))+row('이용 기간',fmt(x.days)+'일')}</div><p>${x.at?'수정일시 '+x.at:'기본 예시'}</p><div class=tool>${btn(x.live?'비공개 전환':'게시하기','toggleItem('+i+',false)')+btn('수정','editPlan('+i+')','blue')}</div></article>`).join('') || '<div class=card>해당 기간에 수정한 요금제가 없습니다.</div>') + '</div><h2>사용자 화면 미리보기</h2><p class=note>조회 결과 중 게시 중인 요금제만 표시됩니다.</p><div class=card>' + (db.plans.map((x, i) => x.live && inPeriod(x) ? `<div class=faqItem><div><h2>${esc(x.name)}</h2><p>1회 ${fmt(x.chars)}자 · ${x.count?fmt(x.count)+'회':'횟수 무제한'} · ${x.days}일</p></div><div class=flex><b>${x.price?fmt(x.price)+'원':'무료'}</b>${btn('조건 확인','simulate('+i+')')}</div></div>` : '').join('') || '게시 중인 요금제가 없습니다.') + '</div>'
}

function toggleItem(i, isFAQ) {
  let x = (isFAQ ? db.docs : db.plans)[i];
  x.live = !x.live;
  x.at = stamp();
  save((isFAQ ? 'FAQ · ' + x.title : '요금제 · ' + x.name) + (x.live ? ' 게시' : ' 비공개 전환'))
}
const num = (label, name, value, min = 1, max = 1000000) => `<label>${label}<input type=number name="${name}" min="${min}" max="${max}" required value="${value}"></label>`

function editPlan(i) {
  const x = db.plans[i] || {
    name: '',
    price: 5000,
    days: 30,
    count: 20,
    chars: 500
  }
  modal('요금제 ' + (i < 0 ? '등록' : '수정'), `<form onsubmit="planSave(event,${i})"><label>요금제명<input required maxlength=36 name=name value="${esc(x.name)}"></label><div class=fields>${num('가격 (원)','price',x.price,0,999999999)+num('이용 기간 (일)','days',x.days,1,3650)+num('1회 최대 글자 수 (자)','chars',x.chars)+num('총 교정 횟수 (회)','count',x.count,0)}</div><p>가격 0원은 무료, 교정 횟수 0회는 무제한입니다. 글자 수에는 공백과 줄바꿈이 포함됩니다.</p><label class=flex><input type=checkbox name=live ${x.live?'checked':''}>사용자 화면에 게시</label><div class=notice id=calc></div><p role=alert style="color:#b43529" id=bad></p><div class=tool>${btn('취소','closeBox()')}<button class=primary>저장</button></div></form>`)
  const f = $('modal').querySelector('form');
  f.oninput = () => {
    const d = Number(f.elements.days.value);
    $('calc').textContent = d >= 1 && d <= 3650 && Number.isInteger(d) ? '오늘 시작 시 ' + date() + ' ~ ' + date(d - 1) + '까지 이용 가능' : '이용 기간은 1~3,650일로 입력하세요.'
  };
  f.oninput()
}

function planSave(e, i) {
  e.preventDefault();
  let x = Object.fromEntries(new FormData(e.target));
  x.name = x.name.trim()
  if (!x.name || db.plans.some((y, j) => j !== i && y.name.toLowerCase() === x.name.toLowerCase())) return $('bad').textContent = '비어 있거나 중복된 요금제명입니다.'
  for (let k of ['price', 'days', 'count', 'chars']) x[k] = Number(x[k])
  x.at = stamp();
  if (i < 0) db.plans.push(x);
  else db.plans[i] = x
  save('요금제 ' + (i < 0 ? '등록' : '수정') + ' · ' + x.name + ' · ' + x.price + '원 / ' + x.chars + '자 / ' + cap(x.count, '회') + ' / ' + x.days + '일')
}

function simulate(i = db.plans.findIndex(x => x.live)) {
  const options = db.plans.map((x, j) => x.live ? '<option value="' + j + '" ' + (i === j ? 'selected' : '') + '>' + esc(x.name) + '</option>' : '').join('')
  if (!options) return toast('먼저 요금제를 게시하세요.')
  modal('이용 조건 테스트', `<form oninput="calculate(this)"><label>요금제<select name=plan>${options}</select></label><div class=fields><label>이용 시작일<input required name=start type=date value="${date()}"></label>${num('이미 사용한 횟수','used',0,0)}</div><label>테스트 문장<textarea name=content placeholder="문장을 입력하거나 아래 예시를 선택하세요."></textarea></label><div class=tool>${btn('최대 글자 수 입력','sampleText(0)')+btn('1자 초과 입력','sampleText(1)')}</div><div class="notice checkResult" id=result></div><p>오늘 기준으로 판정합니다. 실제 교정 요청이나 이용권 차감은 발생하지 않습니다.</p></form>`)
  const f = $('modal').querySelector('form');
  f.onsubmit = e => e.preventDefault();
  calculate(f)
}

function sampleText(n) {
  let f = $('modal').querySelector('form');
  f.elements.content.value = '가'.repeat(db.plans[f.elements.plan.value].chars + n);
  calculate(f)
}

function calculate(f) {
  let v = f.elements,
    x = db.plans[v.plan.value],
    used = +v.used.value,
    len = Array.from(v.content.value).length,
    start = v.start.value
  if (!f.checkValidity() || start.length !== 10) return $('result').textContent = '시작일과 사용 횟수를 확인하세요.'
  let end = shift(start, x.days - 1),
    why = start > date() ? '시작 전' : end < date() ? '기간 만료' : x.count && used >= x.count ? '횟수 소진' : len > x.chars ? '글자 수 초과' : !v.content.value.trim() ? '문장 입력 필요' : '교정 가능'
  $('result').innerHTML = row('이용 종료일', end) + row('남은 횟수', x.count ? Math.max(0, x.count - used) + '회' : '무제한') + row('입력 글자 수', fmt(len) + ' / ' + fmt(x.chars) + '자') + pill(why, why === '교정 가능' ? 'green' : 'red')
}

function faq() {
  let entries = db.docs.map((x, i) => ({
      ...x,
      i
    })).filter(x => x.kind === 'FAQ' && inPeriod(x)),
    shown = entries.filter(x => (!tab || (tab === 1 ? x.live : !x.live)) && [x.cat, x.title, x.body].join(' ').toLowerCase().includes(query.toLowerCase()))
  return title('FAQ 관리', btn('사용자 화면 미리보기', 'faqPreview()') + btn('+ FAQ 등록', 'editFAQ(-1)', 'primary')) + tabs(['전체 ' + entries.length, '게시 중 ' + entries.filter(x => x.live).length, '비공개 ' + entries.filter(x => !x.live).length]) +
    `<div class=card><form class=tool onsubmit="event.preventDefault();query=this.q.value.trim();render()"><input name=q placeholder="분류, 질문, 답변 검색" value="${esc(query)}"><button>검색</button>${query?btn('초기화','go(10,tab)'):''}</form>` + (shown.map(x => `<div class=faqItem><div>${showFlag(x)}<small>${esc(x.cat||'일반')} · ${x.at||(live?'—':'기본 예시')}</small><h3>${esc(x.title)}</h3><p>${esc(x.body)}</p></div><div class=tool>${btn(x.live?'비공개 전환':'게시하기','toggleItem('+x.i+',true)')+btn('수정','editFAQ('+x.i+')','blue')}</div></div>`).join('') || '<p class=note>해당하는 FAQ가 없습니다.</p>') + '</div>'
}

function editFAQ(i) {
  let x = db.docs[i] || {
    cat: '일반'
  }
  modal('FAQ ' + (i < 0 ? '등록' : '수정'), `<form onsubmit="faqSave(event,${i})"><label>분류<input name=cat required maxlength=30 value="${esc(x.cat)}"></label><label>질문<input name=title required maxlength=180 value="${esc(x.title)}"></label><label>답변<textarea name=body required maxlength=5000 style="min-height:170px">${esc(x.body)}</textarea></label><label class=flex><input type=checkbox name=live ${x.live?'checked':''}>사용자 화면에 게시</label><p id=bad style="color:#b43529"></p><div class=tool>${btn('취소','closeBox()')}<button class=primary>저장</button></div></form>`)
}

function faqSave(e, i) {
  e.preventDefault();
  let x = Object.fromEntries(new FormData(e.target));
  for (let k of ['cat', 'title', 'body'])
    if (!(x[k] = x[k].trim())) return $('bad').textContent = '분류, 질문, 답변을 모두 입력하세요.'
  x.kind = 'FAQ';
  x.at = stamp();
  if (i < 0) db.docs.unshift(x);
  else db.docs[i] = x;
  tab = 0;
  query = '';
  save('FAQ ' + (i < 0 ? '등록' : '수정') + ' · ' + x.title)
}

function faqPreview() {
  modal('자주 묻는 질문', db.docs.filter(x => x.kind === 'FAQ' && x.live).map(x => `<details><summary><small>${esc(x.cat)}</small><br>${esc(x.title)}</summary><p class=answer>${esc(x.body)}</p></details>`).join('') || '<p>게시 중인 질문이 없습니다.</p>')
}
