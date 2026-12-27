// Presentation only. The editor owns document contents, request state and decisions.
(() => {
  'use strict';
  const id = name => document.getElementById(name);
  const desk = id('editor-view');
  if (!desk) return;
  const nav = id('desk-nav'), menu = id('desk-menu');
  const fields = desk.querySelector('.desk-fields');
  const workspace = desk.querySelector('.workspace'), result = desk.querySelector('.result-panel');
  const suggestions = desk.querySelector('.edits'), source = desk.querySelector('.source-panel');
  const tabs = Array.from(desk.querySelectorAll('[data-view]'));
  const execution = id('execution'), wait = id('desk-wait');

  const pick = id('pick'), fileNote = id('file-note');
  const waitTitle = id('wait-heading'), waitMessage = id('wait-message');
  const reviewTitle = waitTitle.textContent;

  function showMenu(open) {
    nav.hidden = !open;
    menu.setAttribute('aria-expanded', String(open));
    menu.setAttribute('aria-label', open ? '편집실 메뉴 닫기' : '편집실 메뉴 열기');
  }
  menu.addEventListener('click', () => showMenu(nav.hidden));
  function closeMenu(event) {
    if (!nav.hidden && !menu.contains(event.target) &&
        (!nav.contains(event.target) || event.type === 'click')) showMenu(false);
  }
  document.addEventListener('click', closeMenu);
  document.addEventListener('focusin', closeMenu);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !nav.hidden) {
      showMenu(false);
      menu.focus();
    }
  });

  const back = id('sample-back'), review = id('review'), apply = id('accept');
  const inputTip = id('sample-hint'), analysisTip = id('sample-analysis-hint'), chooseTip = id('sample-choose-hint');
  const toChoices = id('sample-to-choices'), toPreview = id('sample-to-preview');
  const applyTip = id('sample-apply-hint'), copyTip = id('sample-copy-hint'), backTip = id('sample-back-hint');
  const copy = id('copy'), copyInstruction = id('copy-instruction').textContent;
  const hints = [inputTip, analysisTip, chooseTip, applyTip, copyTip, backTip];
  const regions = new Map([
    [inputTip, desk.querySelector('.editor')], [chooseTip, id('suggestion-options')],
    [applyTip, result], [copyTip, result.querySelector('.panelbottom')], [backTip, desk.querySelector('.desk-heading')]
  ]);
  let dismissed = false;
  // The check travels between the existing hints. Its resting place follows the layout.
  const guide = document.createElement('span');
  guide.className = 'sample-mate';
  guide.setAttribute('aria-hidden', 'true');
  const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let flight;
  motion?.addEventListener?.('change', () => flight?.cancel());
  function moveGuide(tip, start) {
    flight?.cancel();
    if (!tip) { guide.remove(); return; }
    tip.append(guide);
    if (!start?.width || !guide.animate || motion?.matches || document.querySelector('.fa-motion.paused')) return;
    // Measure the landing after the editor has scrolled the new step into view.
    requestAnimationFrame(() => {
      if (tip.hidden || desk.hidden || guide.parentElement !== tip || motion?.matches) return;
      const end = guide.getBoundingClientRect();
      const x = start.left + start.width/2 - end.left - end.width/2;
      const y = start.top + start.height/2 - end.top - end.height/2;
      const lift = Math.min(90, Math.hypot(x,y) * .23);
      flight = guide.animate([
        {transform:'translate('+x+'px,'+y+'px) scale(1.2) rotate(-12deg)',offset:0},
        {transform:'translate('+(x*.48)+'px,'+(y*.5-lift)+'px) rotate(13deg)',offset:.42},
        {transform:'translateY(2px) scale(1.09,.9)',offset:.77},
        {transform:'translateY(-7px) rotate(-4deg)',offset:.9},
        {transform:'none',offset:1}
      ], {duration:630,easing:'ease-in-out'});
    });
  }

  function guideAction(button, visible, description) {
    button.classList.toggle('sample-next', visible && !button.disabled);
    if (visible) button.setAttribute('aria-describedby', description);
    else button.removeAttribute('aria-describedby');
  }
  function updateApplyHint() {
    guideAction(apply, !applyTip.hidden, 'apply-instruction');
    if (applyTip.hidden) return;
    const instruction = id('apply-instruction');
    const text = apply.disabled ? '제안을 한 개 이상 고르면 적용할 수 있어요.' :
      '밑줄 친 표현을 확인하고 ‘선택 적용’을 눌러 보세요.';
    if (instruction.textContent !== text) instruction.textContent = text;
  }
  // One sample review spans analysis, selection and preview. Applying the
  // sample starts the copy step. Only a successful copy unlocks the last hint.
  function showHint(tip, start = guide.getBoundingClientRect()) {
    for (const hint of hints) hint.hidden = hint !== tip;
    desk.querySelector('.sample-region')?.classList.remove('sample-region');
    const region = tip === analysisTip ? suggestions.querySelector('.r56-overview') : regions.get(tip);
    region?.classList.add('sample-region');
    guideAction(review, tip === inputTip, 'sample-instruction');
    guideAction(toChoices, tip === analysisTip, 'analysis-instruction');
    guideAction(toPreview, tip === chooseTip, 'choose-instruction');
    guideAction(copy, tip === copyTip, 'copy-instruction');
    guideAction(back, tip === backTip, 'back-instruction');
    updateApplyHint();
    moveGuide(tip, start);
  }
  function showTutorial(stage) {
    const sample = desk.classList.contains('is-sample');
    if (!sample || stage === 'input') dismissed = false;
    back.hidden = stage === 'input' || stage === 'loading';
    id('sample-finish').hidden = !sample || stage !== 'done' || !dismissed;
    if (sample && stage === 'done') id('copy-instruction').textContent = copyInstruction;
    const tip = {input:inputTip, review:analysisTip, done:copyTip}[stage];
    showHint(sample && !dismissed ? tip : null);
  }
  id('example').addEventListener('click', () => {
    if (!desk.classList.contains('is-sample')) return;
    showTutorial('input');
    function focusReview() {
      if (inputTip.hidden || desk.hidden) return;
      review.focus({preventScroll:true});
      review.scrollIntoView?.({block:'nearest'});
    }
    if (desk.dataset.stage === 'done') requestAnimationFrame(focusReview);
    else focusReview();
  });
  function dismissHint() {
    if (!inputTip.hidden) { id('sample-cancel').click(); return; }
    if (hints.every(hint => hint.hidden)) return;
    dismissed = true;
    if (chooseTip.contains(document.activeElement) || analysisTip.contains(document.activeElement))
      id('suggestions-heading').focus({preventScroll:true});
    if (applyTip.contains(document.activeElement)) id('preview').focus({preventScroll:true});
    if (desk.dataset.stage === 'done') id('sample-finish').hidden = false;
    showHint(null);
  }
  for (const tip of [analysisTip,chooseTip]) tip.querySelector('.tip-close').addEventListener('click', dismissHint);
  desk.addEventListener('keydown', event => {
    if (event.key === 'Escape') dismissHint();
  });

  function pane(name) {
    desk.dataset.pane = name;
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.view === name));
  }
  for (const tab of tabs) tab.addEventListener('click', () => pane(tab.dataset.view));
  id('view-result').addEventListener('click', () => pane('preview'));
  function showChoices() {
    if (analysisTip.hidden) return;
    showHint(chooseTip);
    chooseTip.focus({preventScroll:true});
    chooseTip.scrollIntoView?.({block:'start',behavior:'instant'});
  }
  function showPreview() {
    if (!analysisTip.hidden || !chooseTip.hidden) showHint(applyTip);
    id('preview').focus({preventScroll:true});
    result.scrollIntoView?.({block:'start'});
  }
  toChoices.addEventListener('click', showChoices);
  toPreview.addEventListener('click', showPreview);
  // Preserve the current selection when the visitor reads on without editing.
  id('preview').addEventListener('focus', () => {
    if (!chooseTip.hidden) showHint(applyTip);
  });
  window.addEventListener('scroll', () => {
    if (chooseTip.hidden || desk.hidden || chooseTip.getBoundingClientRect().bottom > 0) return;
    const text = id('preview').getBoundingClientRect();
    if (text.bottom <= window.innerHeight + 1 || text.top <= window.innerHeight / 3) {
      showHint(applyTip);
      result.scrollIntoView?.({block:'nearest',behavior:'instant'});
    }
  }, {passive:true});
  for (const [tip,button] of [[inputTip,review],[analysisTip,toChoices],[chooseTip,toPreview]]) {
    tip.addEventListener('click', event => {
      if (!tip.hidden && !event.target.closest('button')) button.click();
    });
  }
  suggestions.addEventListener('click', event => {
    if (analysisTip.hidden && chooseTip.hidden) return;
    if (!analysisTip.hidden && event.target.closest('[data-step=check] button')) showHint(chooseTip);
    // The editor updates the preview first. Do not advance to a disabled action.
    if (!apply.disabled && event.target.closest('.r56-intent button, .r56-block-title button'))
      showPreview();
  });
  copy.addEventListener('sample-copied', () => {
    if (copyTip.hidden || desk.hidden) return;
    showHint(backTip);
    id('sample-finish').hidden = false;
    back.focus({preventScroll:true});
    window.scrollTo({top:0,behavior:'instant'});
  });

  // Keep the reading order and keyboard order identical. Reuse the real
  // preview, copy and apply controls, including their existing listeners.
  function stackReview(stacked) {
    desk.classList.toggle('stacked-review', stacked);
    if (stacked) {
      suggestions.after(result);
      result.after(id('status').parentElement);
      source.querySelector('.panelhead').append(id('clear'));
    } else {
      workspace.append(result);
      desk.querySelector('.editor').after(id('status').parentElement);
      source.querySelector('.desk-action').before(id('clear'));
    }
  }
  function useAnchor() {
    if (location.hash === '#source' || location.hash === '#analysis') pane('source');
    if (location.hash === '#result') pane('preview');
    desk.classList.toggle('show-guide', location.hash === '#guide');
    showMenu(false);
  }
  window.addEventListener('hashchange', useAnchor);
  useAnchor();

  // Member reviews and the guest walkthrough share the same example carousel.
  const examples = id('wait-examples');
  const slides = Array.from(examples?.querySelectorAll('li') || []);
  const dots = slides.map(() => document.createElement('i'));
  examples?.querySelector('.wait-example-dots').append(...dots);
  let firstExample = -1, rotation;
  function showExamples(visible) {
    if (!slides.length || examples.hidden === !visible) return;
    examples.hidden = !visible;
    if (!visible) {
      clearInterval(rotation);
      return;
    }
    const start = Math.floor(Math.random() * slides.length);
    firstExample = start === firstExample ? (start + 1) % slides.length : start;
    let current = -1;
    function draw(index) {
      slides.forEach((slide, i) => {
        slide.classList.toggle('leaving', i === current);
        slide.setAttribute('aria-hidden', String(i !== index));
        dots[i].classList.toggle('current', i === index);
      });
      current = index;
    }
    draw(firstExample);
    if (slides.length === 1) return;
    rotation = setInterval(() => {
      if (document.hidden || motion?.matches || document.querySelector('.fa-motion.paused')) return;
      draw((current + 1) % slides.length);
    }, Number(examples.dataset.intervalMs) || 3000);
  }

  function refresh() {
    const reviewing = execution.getAttribute('aria-busy') === 'true';
    const reading = pick.disabled && !reviewing;
    const busy = reviewing || reading;
    const sample = desk.classList.contains('is-sample');
    showExamples(reviewing && !desk.hidden);
    if (busy) {
      const title = reading ? '파일을 읽고 있어요' : sample ? 'AI 문장은 이렇게 다듬어요.' : reviewTitle;
      const message = reading ? fileNote.textContent : sample ? '잠시 후 미리 분석한 샘플 결과가 나와요.' : '';
      if (waitTitle.textContent !== title) waitTitle.textContent = title;
      if (waitMessage.textContent !== message) waitMessage.textContent = message;
      waitMessage.hidden = !message;
    }
    const stage = busy ? 'loading' : id('step-apply').classList.contains('current') ? 'done' :
      id('step-review').classList.contains('current') ? 'review' :
      id('step-input').classList.contains('in-place') ? 'compose' : 'input';
    desk.classList.toggle('no-suggestions', stage === 'review' && id('total').textContent === '0');
    const changed = desk.dataset.stage !== stage;
    const stacked = !!suggestions.querySelector('.r56-member');
    if (stacked !== desk.classList.contains('stacked-review')) stackReview(stacked);
    if (changed || (!sample && !inputTip.hidden)) showTutorial(stage);
    else if (!applyTip.hidden) updateApplyHint();
    if (changed) {
      desk.dataset.stage = stage;
      fields.inert = busy;
      wait.hidden = !busy;
      if (stage === 'review' || stage === 'done') pane('preview');
      if (stage === 'compose') pane('source');
      if (!desk.hidden && busy) {
        if (sample && reviewing) id('sample-show-result')?.focus({preventScroll:true});
        // Keep the entire jump visible, even after scrolling down to the review button.
        const bounds = wait.getBoundingClientRect();
        if (bounds.bottom + window.scrollY <= window.innerHeight) {
          window.scrollTo({top:0, behavior:'instant'});
        } else if (bounds.top < 0 || bounds.bottom > window.innerHeight) {
          wait.scrollIntoView?.({block:'center', behavior:'instant'});
        }
      }
      if (!desk.hidden && stacked && stage === 'done') showPreview();
      else if (!desk.hidden && (stage === 'review' || stage === 'done')) {
        if (stacked) id('source').scrollTop = 0;
        const target = id(stacked ? 'suggestions-heading' : 'preview');
        target.focus({preventScroll:true});
        window.scrollTo({top:0, behavior:'instant'});
        if (sample && suggestions.querySelector('.r56-overview')?.getBoundingClientRect().bottom > window.innerHeight) {
          suggestions.scrollIntoView?.({block:'start', behavior:'instant'});
        }
      }
    }
    desk.classList.toggle('has-draft', !!id('source').value);
    desk.classList.toggle('has-error', id('badge').textContent === '교정 실패');
    if (desk.hidden) showMenu(false);
  }
  const changes = new MutationObserver(refresh);
  changes.observe(execution, {attributes:true, attributeFilter:['aria-busy']});
  changes.observe(pick, {attributes:true, attributeFilter:['disabled']});
  changes.observe(fileNote, {childList:true});
  changes.observe(id('badge'), {childList:true});
  changes.observe(desk, {attributes:true, attributeFilter:['hidden']});
  refresh();
})();
