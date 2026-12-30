// Presentation only. The editor owns document contents, request state and decisions.
(() => {
  'use strict';
  const id = name => document.getElementById(name);
  const desk = id('editor-view');
  if (!desk) return;
  const nav = id('desk-nav'), menu = id('desk-menu');
  const fields = desk.querySelector('.desk-fields');
  const tabs = Array.from(desk.querySelectorAll('[data-view]'));
  const execution = id('execution'), wait = id('desk-wait');

  const pick = id('pick'), fileNote = id('file-status');
  const waitTitle = id('wait-heading'), waitMessage = id('wait-message');
  const reviewTitle = waitTitle.textContent, reviewMessage = waitMessage.textContent;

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
  const steps = [
    ['input', review, id('sample-hint'), 'sample-instruction'],
    ['review', apply, id('sample-apply-hint'), 'apply-instruction'],
    ['done', back, id('sample-back-hint'), 'back-instruction'],
  ];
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

  // Pair only the fixed walkthrough's underlines and rows. No edits are toggled.
  const comparison = document.createElement('span');
  comparison.className = 'sample-comparison';
  comparison.setAttribute('aria-hidden', 'true');
  comparison.hidden = true;
  id('status').after(comparison);
  let pairs = [], activePair = null;
  function compare(pair) {
    if (activePair === pair) return;
    if (pair) desk.classList.add('manual-comparison');
    for (const item of pairs) {
      item.word.classList.toggle('sample-highlight', item === pair);
      item.row.classList.toggle('sample-highlight', item === pair);
    }
    activePair = pair;
    comparison.hidden = !pair;
    comparison.replaceChildren();
    if (pair) comparison.append(pair.row.querySelector('.choice-diff').cloneNode(true));
  }
  function linkSuggestions() {
    const rows = id('list').querySelectorAll('.edit-card');
    const words = id('preview').querySelectorAll('u');
    if (rows.length !== words.length) return;
    words.forEach((word, i) => {
      const row = rows[i], pair = {word, row};
      pairs.push(pair);
      word.tabIndex = 0;
      row.id = 'sample-edit-' + i;
      word.setAttribute('aria-describedby', row.id);
      word.addEventListener('focus', () => compare(pair));
      word.addEventListener('blur', () => { if (activePair === pair) compare(null); });
      for (const part of [word,row]) {
        part.addEventListener('pointerenter', event => {
          if (event.pointerType === 'mouse') compare(pair);
        });
        part.addEventListener('pointerleave', event => {
          if (event.pointerType === 'mouse' && activePair === pair && document.activeElement !== word) compare(null);
        });
        part.addEventListener('click', () => compare(pair));
      }
    });
  }
  desk.addEventListener('pointerdown', event => {
    if (activePair && !event.target.closest('.sample-highlight')) compare(null);
  });

  function showTutorial(stage) {
    const sample = desk.classList.contains('is-sample');
    const origin = stage === 'input' ? desk.querySelector('.desk-mate') :
      stage === 'review' ? wait.querySelector('.desk-lane i') : guide;
    const start = sample && stage !== 'loading' ? origin.getBoundingClientRect() : null;
    compare(null);
    pairs = [];
    desk.classList.remove('manual-comparison');
    if (sample && stage === 'review') linkSuggestions();
    back.hidden = stage === 'input' || stage === 'loading';
    for (const [name, button, tip, description] of steps) {
      tip.hidden = !sample || name !== stage;
      button.classList.toggle('sample-next', !tip.hidden);
      if (tip.hidden) button.removeAttribute('aria-describedby');
      else button.setAttribute('aria-describedby', description);
    }
    moveGuide(steps.find(([, , tip]) => !tip.hidden)?.[2], start);
  }
  // Each hint extends the target of its native button without adding another tab stop.
  for (const [, button, tip] of steps) {
    tip.addEventListener('click', event => {
      if (!tip.hidden && !event.target.closest('button')) button.click();
    });
  }
  id('example').addEventListener('click', () => {
    if (!desk.classList.contains('is-sample')) return;
    showTutorial('input');
    review.focus({preventScroll:true});
    review.scrollIntoView?.({block:'nearest'});
  });
  function dismissHint() {
    const current = steps.find(([, , tip]) => !tip.hidden);
    if (!current) return;
    const [name, button, tip] = current;
    if (name === 'input') { id('sample-cancel').click(); return; }
    tip.hidden = true;
    moveGuide(null);
    button.classList.remove('sample-next');
    button.removeAttribute('aria-describedby');
    button.focus({preventScroll:true});
  }
  id('sample-back-hint').querySelector('.tip-close').addEventListener('click', dismissHint);
  desk.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (activePair) compare(null);
    else dismissHint();
  });

  const workspace = desk.querySelector('.workspace'), result = desk.querySelector('.result-panel');
  const suggestions = desk.querySelector('.edits'), source = desk.querySelector('.source-panel');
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

  function pane(name) {
    desk.dataset.pane = name;
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.view === name));
  }
  for (const tab of tabs) tab.addEventListener('click', () => pane(tab.dataset.view));
  id('view-result').addEventListener('click', () => pane('preview'));
  function useAnchor() {
    if (location.hash === '#source' || location.hash === '#analysis') pane('source');
    if (location.hash === '#result') pane('preview');
    desk.classList.toggle('show-guide', location.hash === '#guide');
    showMenu(false);
  }
  window.addEventListener('hashchange', useAnchor);
  useAnchor();

  function refresh() {
    const reviewing = execution.getAttribute('aria-busy') === 'true';
    const reading = pick.disabled && !reviewing;
    const busy = reviewing || reading;
    if (busy) {
      const title = reading ? '파일을 읽고 있어요' : reviewTitle;
      const message = reading ? fileNote.textContent : reviewMessage;
      if (waitTitle.textContent !== title) waitTitle.textContent = title;
      if (waitMessage.textContent !== message) waitMessage.textContent = message;
    }
    const stage = busy ? 'loading' : id('step-apply').classList.contains('current') ? 'done' :
      id('step-review').classList.contains('current') ? 'review' :
      id('step-input').classList.contains('in-place') ? 'compose' : 'input';
    desk.classList.toggle('no-suggestions', stage === 'review' && id('total').textContent === '0');
    const changed = desk.dataset.stage !== stage;
    const stacked = !!suggestions.querySelector('.r56-member');
    if (stacked !== desk.classList.contains('stacked-review')) stackReview(stacked);
    const sample = desk.classList.contains('is-sample');
    if (changed || (!sample && !id('sample-hint').hidden)) showTutorial(stage);
    if (changed) {
      desk.dataset.stage = stage;
      fields.inert = busy;
      wait.hidden = !busy;
      if (stage === 'review' || stage === 'done') pane('preview');
      if (stage === 'compose') pane('source');
      if (!desk.hidden && busy) {
        // Keep the entire jump visible, even after scrolling down to the review button.
        const bounds = wait.getBoundingClientRect();
        if (bounds.bottom + window.scrollY <= window.innerHeight) {
          window.scrollTo({top:0, behavior:'instant'});
        } else if (bounds.top < 0 || bounds.bottom > window.innerHeight) {
          wait.scrollIntoView?.({block:'center', behavior:'instant'});
        }
      }
      if (!desk.hidden && (stage === 'review' || stage === 'done')) {
        const target = sample ? (stage === 'review' ? apply : back) :
          id(stacked && stage === 'review' ? 'suggestions-heading' : 'preview');
        if (stacked) id('source').scrollTop = 0;
        target.focus({preventScroll:true});
        if (stacked && stage === 'done') result.scrollIntoView({block:'start',behavior:'instant'});
        else window.scrollTo({top:0, behavior:'instant'});
        if (sample && stage === 'review' && apply.getBoundingClientRect().bottom > window.innerHeight) {
          apply.scrollIntoView?.({block:'nearest', behavior:'instant'});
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
