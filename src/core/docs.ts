// Documentation search: splits Markdown/RST/text into sections by heading and ranks them
// with BM25. Used for project docs, dependency READMEs and a local Fruit Brain.
import { join, relative, sep } from 'node:path';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { listFiles, readText, SKIP_DIRS } from './files.js';
import { countTokens, clipToTokens } from './tokens.js';

interface Section {
  file: string;
  heading: string;
  start: number;
  end: number;
  text: string;
  tf: Map<string, number>;
  len: number;
}
interface Index {
  sig: string;
  sections: Section[];
  df: Map<string, number>;
  avg: number;
}

const DOC = /\.(md|mdx|markdown|rst|txt|adoc)$/i;
const STOP = new Set('the a an and or of to in is it for on with as be by this that are from at not your you can use if when we will all have has was'.split(' '));

export function tokenize(s: string): string[] {
  return s
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((w) => w.length > 1 && !STOP.has(w));
}

function sectionize(file: string, src: string): Section[] {
  // YAML frontmatter: keep only the description, as one line (same line count, so L numbers stay right)
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(src);
  if (fm) {
    const desc = /^description:\s*["']?(.*?)["']?\s*$/m.exec(fm[1])?.[1];
    const n = fm[0].split('\n').length - 1;
    src = (desc ? `> ${desc}` : '') + '\n'.repeat(n) + src.slice(fm[0].length);
  }
  const lines = src.split('\n');
  const out: Section[] = [];
  let cur: { heading: string; start: number; body: string[] } = { heading: file.split('/').pop()!, start: 1, body: [] };
  let fence = false;
  const flush = (end: number) => {
    const text = cur.body.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!text && cur.heading === file.split('/').pop()) return;
    const toks = [...tokenize(cur.heading), ...tokenize(cur.heading), ...tokenize(cur.heading), ...tokenize(text), ...tokenize(file)];
    const tf = new Map<string, number>();
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    out.push({ file, heading: cur.heading, start: cur.start, end, text, tf, len: toks.length });
  };
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const h = !fence && /^(#{1,4})\s+(.+)/.exec(l);
    const rst = !fence && i > 0 && /^(=+|-+|~+)\s*$/.test(l) && lines[i - 1].trim() && l.trim().length >= lines[i - 1].trim().length;
    if (h || rst) {
      if (rst) cur.body.pop();
      flush(i);
      cur = { heading: h ? h[2].trim() : lines[i - 1].trim(), start: h ? i + 1 : i, body: [] };
    } else cur.body.push(l);
  });
  flush(lines.length);
  return out;
}

const indexes = new Map<string, Index>();

function buildIndex(key: string, files: { rel: string; abs: string }[]): Index {
  let sig = '';
  for (const f of files) {
    try {
      sig += f.rel + statSync(f.abs).mtimeMs;
    } catch {
      /* gone */
    }
  }
  const hit = indexes.get(key);
  if (hit && hit.sig === sig) return hit;
  const sections: Section[] = [];
  for (const f of files) {
    const src = readText(f.abs, 1_000_000);
    if (src) sections.push(...sectionize(f.rel, src));
  }
  const df = new Map<string, number>();
  for (const s of sections) for (const t of s.tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  const idx = { sig, sections, df, avg: sections.reduce((n, s) => n + s.len, 0) / Math.max(1, sections.length) };
  indexes.set(key, idx);
  return idx;
}

function bm25(idx: Index, query: string): { s: Section; score: number }[] {
  const q = [...new Set(tokenize(query))];
  const N = idx.sections.length;
  const k1 = 1.2;
  const b = 0.75;
  const scored = idx.sections.map((s) => {
    let score = 0;
    for (const t of q) {
      const f = s.tf.get(t);
      if (!f) continue;
      const df = idx.df.get(t) ?? 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      score += (idf * (f * (k1 + 1))) / (f + k1 * (1 - b + (b * s.len) / idx.avg));
    }
    const phrase = query.toLowerCase();
    if (q.length > 1 && (s.text.toLowerCase().includes(phrase) || s.heading.toLowerCase().includes(phrase))) score *= 1.5;
    return { s, score };
  });
  return scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
}

function render(title: string, hits: { s: Section; score: number }[], maxTokens: number, maxSections: number): string {
  const out = [title];
  if (!hits.length) return title + '\nno matching sections';
  let used = countTokens(title);
  const per = Math.max(150, Math.floor((maxTokens - used) / Math.min(maxSections, hits.length)));
  let shown = 0;
  for (const { s } of hits.slice(0, maxSections)) {
    const head = `\n## ${s.file} › ${s.heading}  (L${s.start}-${s.end})`;
    const body = clipToTokens(s.text, per);
    const block = head + '\n' + body.text + (body.clipped ? '\n…' : '');
    const t = countTokens(block);
    if (used + t > maxTokens) break;
    out.push(block);
    used += t;
    shown++;
  }
  const more = hits.length - shown;
  if (more > 0) out.push(`\n… ${more} more sections: ` + hits.slice(shown, shown + 8).map((h) => `${h.s.file} › ${h.s.heading}`).join('; '));
  return out.join('\n');
}

export function searchDocs(root: string, query: string, opts: { maxTokens?: number; includeDeps?: boolean; maxSections?: number } = {}): string {
  const files = listFiles(root)
    .filter((f) => DOC.test(f) && !/(^|\/)(CHANGELOG|LICENSE|LICENCE|NOTICE|THIRD[-_]PARTY)/i.test(f))
    .map((rel) => ({ rel, abs: join(root, rel) }));
  if (opts.includeDeps) {
    try {
      const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
      for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
        for (const r of ['README.md', 'readme.md', 'Readme.md']) {
          const abs = join(root, 'node_modules', name, r);
          if (existsSync(abs)) {
            files.push({ rel: `node_modules/${name}/${r}`, abs });
            break;
          }
        }
      }
    } catch {
      /* no package.json */
    }
  }
  const idx = buildIndex('docs:' + root + (opts.includeDeps ? ':deps' : ''), files);
  return render(`docs search "${query}": ${idx.sections.length} sections in ${files.length} files`, bm25(idx, query), opts.maxTokens ?? 1800, opts.maxSections ?? 6);
}

// ---------------- Fruit Brain ----------------

function walkMd(dir: string, out: string[] = [], depth = 0): string[] {
  if (depth > 6 || out.length > 5000) return out;
  let ents;
  try {
    ents = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of ents) {
    if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory() || (e.isSymbolicLink() && isDir(p))) walkMd(p, out, depth + 1);
    else if (/\.md$/i.test(e.name)) out.push(p);
  }
  return out;
}
function isDir(p: string) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function searchBrain(brainDir: string, query: string, opts: { maxTokens?: number } = {}): string {
  const files = walkMd(brainDir).map((abs) => ({ abs, rel: relative(brainDir, abs).split(sep).join('/') }));
  const idx = buildIndex('brain:' + brainDir, files);
  const hits = bm25(idx, query);
  // memory notes and index lines are the most valuable: nudge them up
  for (const h of hits) if (/^Memory\//i.test(h.s.file)) h.score *= 1.3;
  hits.sort((a, b) => b.score - a.score);
  return render(`brain search "${query}" in ${brainDir}: ${files.length} notes`, hits, opts.maxTokens ?? 1500, 6);
}
