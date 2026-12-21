// read_smart: returns a whole file only when it is small. Otherwise an outline plus the parts
// that matter for the agent's focus, picked by file type (code, Markdown, JSON, HTML, logs).
import { extname } from 'node:path';
import { countTokens, clipToTokens } from './tokens.js';
import { outline, flatten, renderOutline, langFor, leadingStart, type Sym } from './code.js';
import { parseImports } from './deps.js';
import { compressJson } from './json.js';
import { compressHtml } from './html.js';
import { compressLogs } from './logs.js';
import { tokenize } from './docs.js';

export interface SmartOptions {
  focus?: string;
  maxTokens?: number;
  ref?: string;
}

function terms(focus?: string): string[] {
  if (!focus) return [];
  return [...new Set([...tokenize(focus), ...focus.toLowerCase().split(/[\s,]+/).filter((t) => t.length > 1)])];
}

function numbered(lines: string[], from: number): string {
  return lines.map((l, i) => `${from + i}\t${l}`).join('\n');
}

export async function readSmart(path: string, src: string, opts: SmartOptions = {}): Promise<{ text: string; full: boolean }> {
  const maxTokens = opts.maxTokens ?? 2000;
  const total = countTokens(src);
  const lines = src.split('\n');
  const head = `${path}: ${lines.length} lines, ~${total.toLocaleString('en')} tokens`;
  if (total <= maxTokens) return { text: `${head} (complete)\n${src}`, full: true };
  const refNote = opts.ref ? ` · exact text: read_original("${opts.ref}", start, end)` : '';
  const ext = extname(path).toLowerCase();

  if (ext === '.json' || ext === '.jsonl' || ext === '.ndjson' || ext === '.geojson' || ext === '.har') {
    try {
      return { text: compressJson(src, { maxTokens, ref: opts.ref }), full: false };
    } catch {
      /* not JSON after all */
    }
  }
  if (ext === '.html' || ext === '.htm' || ext === '.xhtml') return { text: compressHtml(src, { maxTokens, focus: opts.focus, ref: opts.ref }), full: false };
  if (ext === '.log' || ext === '.out' || /(^|[\\/])(npm-debug|yarn-error)/.test(path)) return { text: compressLogs(src, { maxTokens, focus: opts.focus, ref: opts.ref }), full: false };

  const syms = langFor(path) ? await outline(path, src).catch(() => undefined) : undefined;
  if (syms && syms.length) return { text: codeSmart(path, src, lines, syms, head + refNote, opts, maxTokens), full: false };
  if (/\.(md|mdx|markdown|rst|txt|adoc)$/i.test(path)) return { text: mdSmart(src, lines, head + refNote, opts, maxTokens), full: false };
  return { text: textSmart(lines, head + refNote, opts, maxTokens), full: false };
}

function codeSmart(path: string, src: string, lines: string[], syms: Sym[], head: string, opts: SmartOptions, maxTokens: number): string {
  const imports = parseImports(path, src).map((d) => d.spec);
  const importLine = imports.length ? `imports: ${imports.slice(0, 25).join(', ')}${imports.length > 25 ? ` …+${imports.length - 25}` : ''}` : '';
  const flat = flatten(syms);
  const t = terms(opts.focus);
  // score symbols: focus terms in the name count most, then in the body
  const scored = flat.map((s, i) => {
    let score = 0;
    if (t.length) {
      const name = (s.parent ? s.parent + ' ' : '') + s.name;
      const nameToks = tokenize(name).concat(name.toLowerCase());
      const body = lines.slice(s.start - 1, s.end).join('\n').toLowerCase();
      for (const term of t) {
        if (nameToks.some((n) => n === term || n.includes(term))) score += 10;
        const m = body.split(term).length - 1;
        score += Math.min(m, 5);
      }
      if (s.children.length) score *= 0.5; // prefer the method over the whole class
    }
    return { s, score, i };
  });
  const shown = new Set<Sym>();
  const bodies: { s: Sym; text: string }[] = [];
  const fullOutline = renderOutline(syms);
  const outlineCap = Math.floor(maxTokens * 0.35);
  const compact = countTokens(fullOutline) > outlineCap;
  let used = countTokens(head + importLine) + Math.min(countTokens(fullOutline), outlineCap) + 40;
  const budget = maxTokens;
  const order = t.length ? scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score) : scored.filter((x) => !x.s.children.length || x.s.end - x.s.start < 40);
  for (const { s } of order) {
    if ([...shown].some((o) => o.start <= s.start && o.end >= s.end)) continue;
    const from = leadingStart(lines, s.start);
    const text = numbered(lines.slice(from - 1, s.end), from);
    const tk = countTokens(text) + 12;
    if (used + tk > budget) {
      if (t.length && !bodies.length) {
        // the best match is bigger than the budget: show its start
        const c = clipToTokens(text, Math.max(200, budget - used - 20));
        bodies.push({ s, text: c.text + `\n… (${s.end - s.start + 1} lines; extract_function("${s.name}") or read_original for all)` });
        shown.add(s);
      }
      if (budget - used < 150) break;
      continue;
    }
    bodies.push({ s, text });
    shown.add(s);
    used += tk;
  }
  // whatever budget is left: matching lines (±3) that no shown symbol covers
  if (t.length && budget - used > 150) {
    const covered = (ln: number) => [...shown].some((s) => s.start <= ln && s.end >= ln);
    const keep = new Set<number>();
    lines.forEach((l, i) => {
      const low = l.toLowerCase();
      if (!covered(i + 1) && t.some((x) => low.includes(x))) for (let k = Math.max(0, i - 3); k <= Math.min(lines.length - 1, i + 3); k++) if (!covered(k + 1)) keep.add(k);
    });
    const idx = [...keep].sort((a, b) => a - b);
    const chunks: number[][] = [];
    for (const i of idx) {
      const last = chunks[chunks.length - 1];
      if (last && i === last[last.length - 1] + 1) last.push(i);
      else chunks.push([i]);
    }
    for (const ch of chunks) {
      const text = numbered(ch.map((i) => lines[i]), ch[0] + 1);
      const tk = countTokens(text) + 8;
      if (used + tk > budget) break;
      const owner = symbolAtLine(flat, ch[0] + 1);
      bodies.push({ s: { name: owner ? `lines in ${owner.parent ? owner.parent + '.' : ''}${owner.name}` : 'lines', kind: 'lines', start: ch[0] + 1, end: ch[ch.length - 1] + 1, signature: '', exported: false, children: [] }, text });
      used += tk;
    }
  }
  bodies.sort((a, b) => a.s.start - b.s.start);
  let outlineTxt = renderOutline(syms, shown);
  if (compact) {
    // too many symbols: full lines for the shown/matching ones, names only for the rest
    const keep = new Set<Sym>([...shown, ...scored.filter((x) => x.score > 0).slice(0, 20).map((x) => x.s)]);
    const full = flat.filter((x) => keep.has(x)).map((x) => `L${x.start}-${x.end} ${shown.has(x) ? '✓ ' : ''}${x.parent ? x.parent + '.' : ''}${x.signature}`);
    const rest = flat.filter((x) => !keep.has(x)).map((x) => `${x.parent ? x.parent + '.' : ''}${x.name}:${x.start}`);
    const restTxt = clipToTokens(rest.join(', '), Math.max(60, outlineCap - countTokens(full.join('\n'))));
    outlineTxt = full.join('\n') + (rest.length ? `\nother symbols (name:line): ${restTxt.text}${restTxt.clipped ? ' …' : ''}` : '');
  }
  const parts = [head, importLine, `${compact ? `outline (${flat.length} symbols, ✓ = shown below)` : 'outline (✓ = shown below)'}:\n${outlineTxt}`].filter(Boolean);
  if (bodies.length) parts.push(...bodies.map((b) => `\n── ${b.s.kind !== 'lines' && b.s.parent ? b.s.parent + '.' : ''}${b.s.name} (L${b.s.start}-${b.s.end})\n${b.text}`));
  else parts.push(t.length ? `\nno symbol matches "${opts.focus}"; use search_code or extract_function` : '\nuse focus="…" or extract_function(name) for code');
  const out = parts.join('\n');
  return countTokens(out) > maxTokens * 1.15 ? clipToTokens(out, maxTokens).text + '\n… (clipped)' : out;
}

function symbolAtLine(flat: Sym[], ln: number): Sym | undefined {
  let best: Sym | undefined;
  for (const s of flat) if (s.start <= ln && s.end >= ln && (!best || s.end - s.start < best.end - best.start)) best = s;
  return best;
}

function mdSmart(src: string, lines: string[], head: string, opts: SmartOptions, maxTokens: number): string {
  const heads: { level: number; title: string; line: number }[] = [];
  let fence = false;
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const m = !fence && /^(#{1,6})\s+(.+)/.exec(l);
    if (m) heads.push({ level: m[1].length, title: m[2].trim(), line: i + 1 });
  });
  const outlineTxt = heads.map((h) => `${'  '.repeat(h.level - 1)}L${h.line} ${h.title}`).join('\n');
  const t = terms(opts.focus);
  const sections = heads.map((h, i) => ({ ...h, end: (heads[i + 1]?.line ?? lines.length + 1) - 1 }));
  if (!sections.length || sections[0].line > 1) sections.unshift({ level: 0, title: '(top)', line: 1, end: (sections[0]?.line ?? lines.length + 1) - 1 });
  const scored = sections.map((s) => {
    const body = lines.slice(s.line - 1, s.end).join('\n').toLowerCase();
    let score = 0;
    for (const term of t) score += (s.title.toLowerCase().includes(term) ? 10 : 0) + Math.min(body.split(term).length - 1, 5);
    return { s, score };
  });
  const pick = t.length ? scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score) : scored;
  let used = countTokens(head + outlineTxt) + 30;
  const shown: { line: number; text: string }[] = [];
  for (const { s } of pick) {
    const text = lines.slice(s.line - 1, s.end).join('\n').trim();
    const tk = countTokens(text);
    if (used + tk > maxTokens) {
      if (!shown.length) shown.push({ line: s.line, text: clipToTokens(text, maxTokens - used).text + '\n…' });
      if (t.length) break;
      continue;
    }
    shown.push({ line: s.line, text });
    used += tk;
  }
  shown.sort((a, b) => a.line - b.line);
  return [head, `headings:\n${outlineTxt}`, ...shown.map((s) => `\n── L${s.line}\n${s.text}`)].join('\n');
}

function textSmart(lines: string[], head: string, opts: SmartOptions, maxTokens: number): string {
  const t = terms(opts.focus);
  const keep = new Set<number>();
  if (t.length) {
    lines.forEach((l, i) => {
      const low = l.toLowerCase();
      if (t.some((x) => low.includes(x))) for (let k = Math.max(0, i - 2); k <= Math.min(lines.length - 1, i + 2); k++) keep.add(k);
    });
  }
  for (let i = 0; i < Math.min(30, lines.length); i++) keep.add(i);
  for (let i = Math.max(0, lines.length - 15); i < lines.length; i++) keep.add(i);
  const idx = [...keep].sort((a, b) => a - b);
  const out: string[] = [head];
  let prev = -1;
  for (const i of idx) {
    if (prev >= 0 && i > prev + 1) out.push(`… (${i - prev - 1} lines)`);
    out.push(`${i + 1}\t${lines[i].length > 400 ? lines[i].slice(0, 400) + '…' : lines[i]}`);
    prev = i;
  }
  const txt = out.join('\n');
  return countTokens(txt) > maxTokens ? clipToTokens(txt, maxTokens).text + '\n… (clipped)' : txt;
}
