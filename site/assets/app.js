// Fruit Context site: theme, copy buttons, mobile menu and the live fold demo. No dependencies.
const $ = (s, el = document) => el.querySelector(s);

/* Theme */
const themeBtn = $('#theme');
const currentTheme = () => document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
const paintTheme = () => { if (themeBtn) { const d = currentTheme() === 'dark'; themeBtn.setAttribute('aria-label', d ? 'Switch to light mode' : 'Switch to dark mode'); themeBtn.setAttribute('aria-pressed', String(d)); } };
themeBtn?.addEventListener('click', () => { const n = currentTheme() === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = n; try { localStorage.setItem('theme', n); } catch {} paintTheme(); });
paintTheme();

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
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') set(false); });
}

/* Live demo: the real engine, loaded when the demo scrolls into view */
const demo = $('#demo-app');
if (demo) {
  const inEl = $('#in'), outEl = $('#out'), tokIn = $('#tok-in'), tokOut = $('#tok-out'), meter = $('#meter'), budget = $('#budget');
  budget.value = Number(budget.dataset.value);
  let engine, kind = 'logs', timer;
  const cache = {};
  const fmt = (n) => n.toLocaleString('en');
  const run = () => {
    if (!engine) return;
    const text = inEl.value;
    if (!text.trim()) { outEl.textContent = 'Paste a log, JSON or HTML on the left.'; tokIn.textContent = tokOut.textContent = '0 tokens'; meter.style.width = '100%'; return; }
    const k = kind === 'paste' ? engine.guess(text) : kind;
    let out;
    try { out = engine.fold(k, text, Number(budget.value)); } catch (err) { out = String(err.message || err); }
    const a = engine.countTokens(text), b = engine.countTokens(out);
    outEl.textContent = out;
    tokIn.textContent = `≈ ${fmt(a)} tokens`;
    tokOut.textContent = b < a ? `≈ ${fmt(b)} tokens · −${Math.round((1 - b / a) * 100)}%` : `≈ ${fmt(b)} tokens`;
    meter.style.width = `${Math.max(1, Math.min(100, (b / a) * 100))}%`;
  };
  const load = async (btn) => {
    for (const b of demo.querySelectorAll('[role=tab]')) b.setAttribute('aria-selected', String(b === btn));
    kind = btn.dataset.kind;
    if (kind === 'paste') { inEl.readOnly = false; inEl.value = ''; inEl.placeholder = 'Paste a log, JSON or HTML here…'; inEl.focus(); run(); return; }
    inEl.readOnly = true;
    const f = btn.dataset.sample;
    outEl.textContent = 'Loading…';
    cache[f] ??= await (await fetch(`/samples/${f}`)).text();
    inEl.value = cache[f];
    meter.style.width = '100%';
    setTimeout(run, 60);
  };
  demo.addEventListener('click', (e) => { const b = e.target.closest('[role=tab]'); if (b) load(b); });
  inEl.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 250); });
  // Fruit Design select: click, arrows, Home/End, Enter/Space, Escape, click outside
  const trig = budget.querySelector('.fd-select-trigger'), pop = budget.querySelector('.fd-pop'), opts = [...budget.querySelectorAll('[role=option]')];
  let act = 0;
  const setAct = (i) => { act = (i + opts.length) % opts.length; opts.forEach((o, j) => o.classList.toggle('fd-option--active', j === act)); trig.setAttribute('aria-activedescendant', opts[act].id); };
  const openPop = (o) => { pop.hidden = !o; trig.setAttribute('aria-expanded', String(o)); if (o) setAct(opts.findIndex((x) => x.getAttribute('aria-selected') === 'true')); else trig.removeAttribute('aria-activedescendant'); };
  const pick = (o) => { opts.forEach((x) => x.setAttribute('aria-selected', String(x === o))); budget.value = Number(o.dataset.value); $('#budget-v').textContent = o.textContent; openPop(false); trig.focus(); run(); };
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
  const start = async () => { engine ??= await import('./engine.js'); load(demo.querySelector('[aria-selected=true]')); };
  let started = false;
  const go = () => { if (!started) { started = true; start(); } };
  new IntersectionObserver((ents, obs) => { if (ents.some((x) => x.isIntersecting)) { obs.disconnect(); go(); } }, { rootMargin: '300px' }).observe(demo);
  setTimeout(go, 2500);
}
