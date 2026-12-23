// Fruit Context site: theme, copy buttons, mobile menu and the live fold demo. No dependencies.
const $ = (s, el = document) => el.querySelector(s);

/* Theme */
const themeBtn = $('#theme');
const currentTheme = () => document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
const paintTheme = () => { if (themeBtn) { const d = currentTheme() === 'dark'; themeBtn.setAttribute('aria-label', d ? 'Switch to light mode' : 'Switch to dark mode'); themeBtn.setAttribute('aria-pressed', String(d)); } };
themeBtn?.addEventListener('click', () => { const n = currentTheme() === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = n; try { localStorage.setItem('theme', n); } catch {} paintTheme(); });
paintTheme();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paintTheme);

/* Copy */
const live = $('#live');
const announce = (m) => { if (live) { live.textContent = ''; setTimeout(() => (live.textContent = m), 30); } };
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch {
    const ta = document.createElement('textarea'); ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.append(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch {} ta.remove(); return ok;
  }
}
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-copy]'); if (!btn) return;
  const ok = await copyText($(btn.dataset.copy)?.textContent ?? '');
  const label = btn.dataset.label || btn.textContent; btn.dataset.label = label;
  btn.textContent = ok ? 'Copied' : 'Copy failed'; btn.classList.toggle('copied', ok);
  announce(ok ? 'Copied to clipboard' : 'Copy failed. Select the text and copy it by hand.');
  setTimeout(() => { btn.textContent = label; btn.classList.remove('copied'); }, 1600);
});

/* Mobile menu */
const menuBtn = $('#menu'), side = $('#side');
if (menuBtn && side) {
  const set = (o) => { document.body.classList.toggle('menu-open', o); menuBtn.setAttribute('aria-expanded', String(o)); menuBtn.setAttribute('aria-label', o ? 'Close menu' : 'Open menu'); };
  menuBtn.addEventListener('click', () => set(!document.body.classList.contains('menu-open')));
  side.addEventListener('click', (e) => { if (e.target.closest('a')) set(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('menu-open')) { set(false); menuBtn.focus(); } });
}

/* A link to a question opens it (fruit-context doctor links to #troubleshooting) */
const openTarget = () => { let id = ''; try { id = decodeURIComponent(location.hash.slice(1)); } catch {} const d = id && document.getElementById(id); if (d instanceof HTMLDetailsElement) { d.open = true; d.scrollIntoView(); } };
addEventListener('hashchange', openTarget);
openTarget();

/* Live demo: the real engine, loaded when the demo scrolls into view */
const demo = $('#demo-app');
if (demo) {
  const inEl = $('#in'), outEl = $('#out'), tokIn = $('#tok-in'), tokOut = $('#tok-out'), meter = $('#meter'), budget = $('#budget'), msg = $('#demo-msg');
  const tabs = [...demo.querySelectorAll('[role=tab]')], panel = $('#demo-panel');
  const MAX = 1_000_000, MAX_LINES = 20_000; // more would freeze the page: browsers lay out a long text box slowly
  const trim = (t) => {
    let end = -1;
    for (let n = 0; n < MAX_LINES; n++) { end = t.indexOf('\n', end + 1); if (end < 0 || end >= MAX) return t.slice(0, MAX); }
    return t.slice(0, end);
  };
  budget.value = Number(budget.dataset.value);
  let engine, failed = '', kind = 'logs', timer, turn = 0, pasted = '', cut = false;
  const cache = {};
  const fmt = (n) => `≈ ${n.toLocaleString('en')} token${n === 1 ? '' : 's'}`;
  const note = (t) => { msg.textContent = t; msg.hidden = !t; };
  const show = (text, before = '…', after = '…') => { outEl.textContent = text; tokIn.textContent = before; tokOut.textContent = after; meter.style.width = '100%'; };
  const run = (say = false) => {
    if (!engine) return show(failed || 'Loading…');
    const text = inEl.value;
    if (!text.trim()) return show('Paste a log, JSON or HTML in the Before box.', '0 tokens', '0 tokens');
    const k = kind === 'paste' ? engine.guess(text) : kind;
    const a = engine.countTokens(text);
    let out;
    try { out = engine.fold(k, text, budget.value); } catch (err) {
      if (k === 'json' && kind === 'paste' && cut) return show('This JSON is too long for the demo, and JSON that is cut off cannot be read. Use the package for files this big.', fmt(a), 'not folded');
      show(`This looks like ${k === 'html' ? 'HTML' : k === 'json' ? 'JSON' : 'a log'}, but it could not be read.\n${err.message || err}`, fmt(a), 'not folded');
      if (say) announce('The text could not be read.');
      return;
    }
    const b = engine.countTokens(out);
    outEl.textContent = out;
    outEl.scrollTop = outEl.scrollLeft = 0;
    tokIn.textContent = fmt(a);
    // never claim 100%: something is always left
    tokOut.textContent = b < a ? `${fmt(b)} · −${Math.min(99, Math.round((1 - b / a) * 100))}%` : out === text ? `${fmt(b)} · already short` : fmt(b);
    meter.style.width = `${Math.max(1, Math.min(100, (b / a) * 100))}%`;
    if (say) announce(`Before: ${fmt(a)}. After: ${tokOut.textContent}`);
  };
  const select = (btn) => { for (const b of tabs) { b.setAttribute('aria-selected', String(b === btn)); b.tabIndex = b === btn ? 0 : -1; } panel.setAttribute('aria-labelledby', btn.id); };
  const load = async (btn, { focus = false, say = true } = {}) => {
    clearTimeout(timer);
    if (kind === 'paste' && !inEl.readOnly) pasted = inEl.value;
    const mine = ++turn; // a slow sample must not overwrite a tab picked later
    select(btn); note('');
    kind = btn.dataset.kind;
    inEl.scrollTop = inEl.scrollLeft = 0;
    if (kind === 'paste') { inEl.readOnly = false; inEl.value = pasted; note(cut ? tooLong : ''); inEl.placeholder = 'Paste a log, JSON or HTML here…'; if (focus) inEl.focus(); run(say); return; }
    inEl.readOnly = true;
    const f = btn.dataset.sample;
    if (cache[f] === undefined) {
      inEl.value = ''; inEl.placeholder = ''; show('Loading…');
      try {
        const r = await fetch(`/samples/${f}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        cache[f] = await r.text();
      } catch { if (mine === turn) show('This sample could not be loaded. Check your connection and pick it again.'); return; }
      if (mine !== turn) return;
    }
    inEl.value = cache[f];
    run(say);
  };
  tabs.forEach((b, i) => {
    b.addEventListener('click', () => load(b, { focus: true }));
    b.addEventListener('keydown', (e) => {
      const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      const n = tabs[(to + tabs.length) % tabs.length];
      n.focus(); load(n);
    });
  });
  const tooLong = 'Only the first 1 million characters or 20,000 lines are used here. For bigger files, use the package.';
  const changed = (wait) => { note(cut ? tooLong : ''); clearTimeout(timer); timer = setTimeout(run, wait, true); };
  inEl.addEventListener('paste', (e) => {
    const t = e.clipboardData?.getData('text') ?? '';
    if (inEl.readOnly || trim(t).length === t.length) return;
    e.preventDefault(); inEl.value = trim(t); cut = true; changed(50); // before the browser puts all of it in the box
  });
  inEl.addEventListener('input', () => {
    const t = trim(inEl.value);
    cut = t.length < inEl.value.length;
    if (cut) inEl.value = t;
    changed(250);
  });
  // Fruit Design select: click, arrows, Home/End, Enter/Space, Escape, click outside
  const trig = budget.querySelector('.fd-select-trigger'), pop = budget.querySelector('.fd-pop'), opts = [...budget.querySelectorAll('[role=option]')];
  let act = 0;
  const setAct = (i) => { act = (i + opts.length) % opts.length; opts.forEach((o, j) => o.classList.toggle('fd-option--active', j === act)); trig.setAttribute('aria-activedescendant', opts[act].id); };
  const openPop = (o) => { pop.hidden = !o; trig.setAttribute('aria-expanded', String(o)); if (o) setAct(opts.findIndex((x) => x.getAttribute('aria-selected') === 'true')); else trig.removeAttribute('aria-activedescendant'); };
  const pick = (o) => { opts.forEach((x) => x.setAttribute('aria-selected', String(x === o))); budget.value = Number(o.dataset.value); $('#budget-v').textContent = o.textContent; openPop(false); trig.focus(); run(true); };
  trig.addEventListener('click', () => openPop(pop.hidden));
  trig.addEventListener('keydown', (e) => {
    const open = !pop.hidden;
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); if (!open) openPop(true); else setAct(act + (e.key === 'ArrowDown' ? 1 : -1)); }
    else if (e.key === 'Home' && open) { e.preventDefault(); setAct(0); }
    else if (e.key === 'End' && open) { e.preventDefault(); setAct(opts.length - 1); }
    else if ((e.key === 'Enter' || e.key === ' ') ) { e.preventDefault(); open ? pick(opts[act]) : openPop(true); }
    else if (e.key === 'Escape' && open) { e.stopPropagation(); openPop(false); }
    else if (e.key === 'Tab' && open) openPop(false);
  });
  opts.forEach((o, i) => { o.addEventListener('mousedown', (e) => e.preventDefault()); o.addEventListener('mouseenter', () => setAct(i)); o.addEventListener('click', () => pick(o)); });
  document.addEventListener('click', (e) => { if (!budget.contains(e.target)) openPop(false); });
  const start = async () => {
    try { engine = await import('./engine.js'); } catch { failed = 'The demo could not be loaded. Check your connection and reload the page.'; show(failed); announce(failed); return; }
    // keep what the visitor already picked or typed while the engine was loading
    if (turn) { if (kind === 'paste' || inEl.value) run(); } else load(tabs[0], { say: false });
  };
  let started = false;
  const go = () => { if (!started) { started = true; start(); } };
  new IntersectionObserver((ents, obs) => { if (ents.some((x) => x.isIntersecting)) { obs.disconnect(); go(); } }, { rootMargin: '300px' }).observe(demo);
  setTimeout(go, 2500);
}
