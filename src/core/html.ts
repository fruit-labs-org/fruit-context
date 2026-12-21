// HTML compression: drops scripts, styles, SVG and hidden nodes, then writes the page as a
// readable outline (headings, text, links, buttons, inputs, tables) with ids and test ids
// kept so the agent can still target elements. Repeated sibling cards are folded.
import { parseDocument } from 'htmlparser2';
import type { AnyNode, Element } from 'domhandler';
import { selectAll } from 'css-select';
import { countTokens, clipToTokens } from './tokens.js';

export interface HtmlOptions {
  maxTokens?: number;
  selector?: string;
  focus?: string;
  ref?: string;
  keepAttrs?: boolean;
}

const DROP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'object', 'embed', 'link', 'meta', 'head', 'path', 'source', 'track', 'picture>source']);
const BLOCK = new Set(['div', 'section', 'article', 'main', 'header', 'footer', 'nav', 'aside', 'p', 'ul', 'ol', 'li', 'form', 'fieldset', 'table', 'tr', 'dl', 'dt', 'dd', 'figure', 'figcaption', 'blockquote', 'pre', 'details', 'summary', 'dialog', 'body', 'html']);
const LANDMARK = new Set(['header', 'nav', 'main', 'footer', 'aside', 'form', 'dialog', 'section', 'article']);

function isEl(n: AnyNode): n is Element {
  return n.type === 'tag' || n.type === 'script' || n.type === 'style';
}
function hidden(el: Element): boolean {
  const a = el.attribs;
  return 'hidden' in a || a['aria-hidden'] === 'true' || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(a.style ?? '') || (el.name === 'input' && a.type === 'hidden');
}
function textOf(n: AnyNode): string {
  if (n.type === 'text') return (n as unknown as { data: string }).data;
  if (isEl(n) && n.name === 'img') return n.attribs.alt ?? '';
  if (isEl(n) && !DROP.has(n.name)) return n.children.map(textOf).join(' ');
  return '';
}
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

function sig(el: Element): string {
  return el.name + '.' + (el.attribs.class ?? '').split(/\s+/).filter((c) => c && !/\d/.test(c)).sort().join('.');
}

function idTag(el: Element): string {
  const a = el.attribs;
  const bits: string[] = [];
  if (a.id) bits.push('#' + a.id);
  const t = a['data-testid'] ?? a['data-test'] ?? a['data-cy'] ?? a['data-test-id'];
  if (t) bits.push(`[testid=${t}]`);
  return bits.length ? ' ' + bits.join('') : '';
}

class Outliner {
  lines: string[] = [];
  constructor(private maxText: number, private foldAfter: number, private collapseChrome = false) {}

  walk(n: AnyNode, depth: number) {
    if (n.type === 'text') {
      const t = clean((n as unknown as { data: string }).data);
      if (t) this.push(depth, t.length > this.maxText ? t.slice(0, this.maxText) + '…' : t);
      return;
    }
    if (!isEl(n) || DROP.has(n.name) || hidden(n)) return;
    const el = n;
    const a = el.attribs;
    const name = el.name;
    const label = () => clean(a['aria-label'] ?? a.title ?? a.alt ?? textOf(el)).slice(0, 120);
    if (/^h[1-6]$/.test(name)) return this.push(depth, '#'.repeat(+name[1]) + ' ' + clean(textOf(el)) + idTag(el));
    if (name === 'a') {
      const href = a.href && !a.href.startsWith('javascript:') ? (a.href.length > 100 ? a.href.slice(0, 100) + '…' : a.href) : '';
      return this.push(depth, `[${label() || 'link'}](${href})${idTag(el)}`);
    }
    if (name === 'button' || a.role === 'button') return this.push(depth, `[button: ${label() || a.name || a.type || '?'}${a.disabled !== undefined ? ', disabled' : ''}]${idTag(el)}`);
    if (name === 'input' || name === 'textarea' || name === 'select') {
      const bits = [name === 'input' ? a.type || 'text' : name, a.name && `name=${a.name}`, a.placeholder && `"${a.placeholder}"`, a.value && name !== 'select' && `value="${a.value.slice(0, 60)}"`, 'required' in a && 'required', 'disabled' in a && 'disabled', 'checked' in a && 'checked'].filter(Boolean);
      if (name === 'select') {
        const opts = selectAll('option', el).map((o) => clean(textOf(o)));
        bits.push(`options: ${opts.slice(0, 8).join(' / ')}${opts.length > 8 ? ` …+${opts.length - 8}` : ''}`);
      }
      return this.push(depth, `[${bits.join(' ')}]${idTag(el)}`);
    }
    if (name === 'img') return a.alt ? this.push(depth, `![${clean(a.alt).slice(0, 80)}]`) : undefined;
    if (name === 'label') return this.push(depth, `label: ${clean(textOf(el)).slice(0, 120)}${a.for ? ` (for #${a.for})` : ''}`);
    if (name === 'table') return this.table(el, depth);
    if (name === 'pre' || name === 'code') {
      const t = textOf(el).trim();
      if (t) this.push(depth, '```\n' + (t.length > this.maxText * 4 ? t.slice(0, this.maxText * 4) + '\n…' : t) + '\n```');
      return;
    }
    let d = depth;
    // closed menus, popovers and dialogs are not on screen: one line each
    const closedMenu = (name === 'details' && !('open' in a)) || a.role === 'menu' || a.role === 'listbox' || 'popover' in a || (name === 'dialog' && !('open' in a));
    if (closedMenu) {
      const summary = name === 'details' ? selectAll('summary', el)[0] : undefined;
      const items = selectAll('a,button,[role=menuitem],[role=option],option', el).length;
      const label = clean((summary ? textOf(summary) : a['aria-label'] ?? '') || '').slice(0, 80);
      return this.push(depth, `[${name === 'dialog' ? 'closed dialog' : 'collapsed menu'}${label ? ': ' + label : ''}${items ? `, ${items} items` : ''}]${idTag(el)}`);
    }
    const chrome = name === 'nav' || name === 'footer' || name === 'aside' || a.role === 'navigation' || a.role === 'contentinfo' || a.role === 'complementary' || (name === 'header' && !el.parent?.parent);
    if (this.collapseChrome && chrome) {
      const items = selectAll('a,button,[role=button]', el).map((x) => clean(x.attribs['aria-label'] ?? textOf(x)).slice(0, 30)).filter(Boolean);
      const uniq = [...new Set(items)];
      return this.push(depth, `<${a.role ?? name}${idTag(el)}${a['aria-label'] ? ` "${a['aria-label']}"` : ''}> ${uniq.length} links/buttons: ${uniq.slice(0, 10).join(' · ')}${uniq.length > 10 ? ' …' : ''}`);
    }
    if (LANDMARK.has(name) || a.role === 'dialog' || a.role === 'navigation' || a.role === 'main') {
      this.push(depth, `<${a.role ?? name}${idTag(el)}${a['aria-label'] ? ` "${a['aria-label']}"` : ''}>`);
      d = depth + 1;
    } else if (name === 'li') {
      const start = this.lines.length;
      this.children(el, depth + 1);
      const inner = this.lines.splice(start).map((l) => l.trim());
      if (inner.length) this.push(depth, '- ' + (inner.join(' ').length < 200 ? inner.join(' ') : inner[0]));
      for (const l of inner.join(' ').length < 200 ? [] : inner.slice(1)) this.push(depth + 1, l);
      return;
    }
    this.children(el, d);
  }

  children(el: Element, depth: number) {
    const kids = el.children;
    // fold long runs of siblings that look the same (cards, rows, list items)
    const els = (kids.filter(isEl) as Element[]).filter((k) => !DROP.has(k.name) && !hidden(k));
    const counts = new Map<string, number>();
    for (const k of els) counts.set(sig(k), (counts.get(sig(k)) ?? 0) + 1);
    const shown = new Map<string, number>();
    const folded = new Map<string, number>();
    for (const k of kids) {
      if (isEl(k) && !DROP.has(k.name)) {
        const s = sig(k);
        if ((counts.get(s) ?? 0) > this.foldAfter + 1) {
          const n = (shown.get(s) ?? 0) + 1;
          shown.set(s, n);
          if (n > this.foldAfter) {
            folded.set(s, (folded.get(s) ?? 0) + 1);
            continue;
          }
        }
      }
      this.walk(k, depth);
    }
    for (const [s, n] of folded) this.push(depth, `… +${n} more similar <${s.replace(/\.$/, '')}> items`);
  }

  table(el: Element, depth: number) {
    const rows = selectAll('tr', el);
    const limit = this.foldAfter * 3;
    for (const r of rows.slice(0, limit)) {
      const cells = selectAll('th,td', r).map((c) => clean(textOf(c)).slice(0, 60));
      this.push(depth, '| ' + cells.join(' | ') + ' |');
    }
    if (rows.length > limit) this.push(depth, `… +${rows.length - limit} more rows`);
  }

  push(depth: number, s: string) {
    if (!s) return;
    const prev = this.lines[this.lines.length - 1];
    const line = '  '.repeat(Math.min(depth, 8)) + s;
    if (prev !== line) this.lines.push(line);
  }
}

export function compressHtml(html: string, opts: HtmlOptions = {}): string {
  const maxTokens = opts.maxTokens ?? 2000;
  const doc = parseDocument(html, { decodeEntities: true, lowerCaseTags: true });
  const titleEl = selectAll('title', doc)[0];
  const title = titleEl ? clean(textOf(titleEl)) : '';
  let roots: AnyNode[] = [doc];
  if (opts.selector) {
    roots = selectAll(opts.selector, doc);
    if (!roots.length) return `html: no element matches selector "${opts.selector}"`;
  }
  const elCount = selectAll('*', doc).length;
  const head = `html: ${(html.length / 1000).toFixed(1)} KB, ${elCount} elements${title ? `, title "${title}"` : ''}${opts.selector ? `, selector ${opts.selector} (${roots.length} match)` : ''}${opts.ref ? ` · full: read_original("${opts.ref}")` : ''}`;
  let out = '';
  for (const [maxText, fold, collapse] of [
    [600, 6, false],
    [600, 6, true],
    [300, 4, true],
    [160, 3, true],
    [100, 2, true],
    [60, 1, true],
  ] as const) {
    const o = new Outliner(maxText, fold, collapse);
    for (const r of roots) {
      if (isEl(r) && roots.length > 1) o.push(0, `--- ${r.name}${idTag(r)}`);
      if (r.type === 'root' || (r as AnyNode).type === 'root') o.children(r as unknown as Element, 0);
      else o.walk(r, 0);
    }
    let lines = o.lines;
    if (opts.focus) {
      const terms = opts.focus.toLowerCase().split(/[\s,]+/).filter(Boolean);
      const keep = new Set<number>();
      lines.forEach((l, i) => {
        if (/^\s*#/.test(l)) keep.add(i);
        if (terms.some((t) => l.toLowerCase().includes(t))) for (let j = Math.max(0, i - 2); j <= Math.min(lines.length - 1, i + 2); j++) keep.add(j);
      });
      lines = lines.filter((_, i) => keep.has(i));
    }
    out = head + '\n' + lines.join('\n');
    if (countTokens(out) <= maxTokens) return out;
  }
  const c = clipToTokens(out, maxTokens - 20);
  return c.text + '\n… (clipped to budget; pass selector= or focus= to zoom in)';
}
