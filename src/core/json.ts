// JSON compression: renders JSON as compact indented text. Uniform arrays of objects become
// tables with column stats, long arrays are sampled, long strings clipped, empty fields
// dropped, and repeated sub-objects point back to their first copy. Fits a token budget.
import { countTokens, clipToTokens } from './tokens.js';

export interface JsonOptions {
  maxTokens?: number;
  path?: string;
  keys?: string[];
  keepEmpty?: boolean;
  ref?: string;
}

interface Level {
  cols: number;
  arr: number;
  rows: number;
  str: number;
  depth: number;
}
const LEVELS: Level[] = [
  { cols: 12, arr: 10, rows: 25, str: 400, depth: 12 },
  { cols: 10, arr: 5, rows: 12, str: 200, depth: 8 },
  { cols: 8, arr: 3, rows: 6, str: 120, depth: 6 },
  { cols: 6, arr: 2, rows: 3, str: 80, depth: 4 },
  { cols: 5, arr: 1, rows: 2, str: 50, depth: 3 },
  { cols: 4, arr: 1, rows: 1, str: 40, depth: 2 },
];

export function parseJsonLoose(text: string): unknown {
  const t = text.trim().replace(/^\uFEFF/, '');
  try {
    return JSON.parse(t);
  } catch (e) {
    // NDJSON / JSON Lines
    const lines = t.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length > 1) {
      try {
        return lines.map((l) => JSON.parse(l));
      } catch {
        /* fall through */
      }
    }
    throw new Error('Not valid JSON: ' + (e as Error).message);
  }
}

/** Select a sub-tree: "data.items[0].name", "items[*].id", "$.a.b". */
export function selectPath(v: unknown, path: string): unknown {
  const parts = path
    .replace(/^\$\.?/, '')
    .split(/\.|(?=\[)/)
    .filter(Boolean);
  let cur: unknown[] = [v];
  let multi = false;
  for (const p of parts) {
    const next: unknown[] = [];
    const m = /^\[(\*|-?\d+)\]$/.exec(p);
    for (const c of cur) {
      if (m) {
        if (!Array.isArray(c)) continue;
        if (m[1] === '*') {
          next.push(...c);
          multi = true;
        } else {
          const i = Number(m[1]);
          next.push(c[i < 0 ? c.length + i : i]);
        }
      } else if (p === '*' && c && typeof c === 'object') {
        next.push(...Object.values(c));
        multi = true;
      } else if (c && typeof c === 'object' && p in (c as object)) {
        next.push((c as Record<string, unknown>)[p]);
      }
    }
    cur = next;
  }
  return multi ? cur : cur[0];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isPrim = (v: unknown) => v === null || typeof v !== 'object';
const isEmpty = (v: unknown) => v === null || v === '' || (Array.isArray(v) && v.length === 0) || (isObj(v) && Object.keys(v).length === 0);

/** TypeScript-like schema of a value, merged across array items. */
export function schemaOf(v: unknown, depth = 0): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) {
    if (!v.length) return '[]';
    const types = new Set<string>();
    if (v.every(isObj) && depth < 4) {
      const keys = new Map<string, Set<string>>();
      const sample = v.length > 200 ? v.filter((_, i) => i % Math.ceil(v.length / 200) === 0) : v;
      for (const o of sample) for (const [k, x] of Object.entries(o)) (keys.get(k) ?? keys.set(k, new Set()).get(k)!).add(schemaOf(x, depth + 1));
      const fields = [...keys].map(([k, t]) => {
        const opt = sample.some((o) => !(k in o)) ? '?' : '';
        return `${k}${opt}: ${[...t].join(' | ')}`;
      });
      return `{${fields.join(', ')}}[]`;
    }
    for (const x of v.slice(0, 50)) types.add(schemaOf(x, depth + 1));
    const t = [...types].join(' | ');
    return types.size > 1 ? `(${t})[]` : `${t}[]`;
  }
  if (isObj(v)) {
    if (depth >= 4) return `{…${Object.keys(v).length} keys}`;
    return `{${Object.entries(v)
      .map(([k, x]) => `${k}: ${schemaOf(x, depth + 1)}`)
      .join(', ')}}`;
  }
  return typeof v;
}

function str(v: unknown, max: number): string {
  if (typeof v === 'string') {
    const s = v.length > max ? v.slice(0, max) + `…(+${v.length - max} chars)` : v;
    return s === '' || /[\n\r\t|"]/.test(s) || /^\s|\s$/.test(s) || /^(true|false|null|-?\d+(\.\d+)?(e-?\d+)?)$/i.test(s) ? JSON.stringify(s) : s;
  }
  return String(v);
}

const PREFERRED = /^(id|key|name|title|number|state|status|type|kind|level|severity|message|msg|error|code|path|file|line|version|email|user|login|created_at|updated_at|createdAt|updatedAt|date|time|timestamp|count|total|price|amount|value|label|slug|method|url_path|duration|size)$/i;

/** Table columns for an array of objects, best first; undefined if not table-like. */
function tableColumns(a: unknown[], maxCols: number): { cols: string[]; nested: string[]; other: string[] } | undefined {
  if (a.length < 3 || !a.every(isObj)) return;
  const rows = (a.length > 300 ? a.filter((_, i) => i % Math.ceil(a.length / 300) === 0) : a) as Record<string, unknown>[];
  const count = new Map<string, number>();
  for (const o of rows) for (const k of Object.keys(o)) count.set(k, (count.get(k) ?? 0) + 1);
  const keys = [...count].filter(([, n]) => n >= rows.length * 0.5).map(([k]) => k);
  const prim: { k: string; score: number; i: number }[] = [];
  const nested: string[] = [];
  keys.forEach((k, i) => {
    const vals = rows.map((r) => r[k]).filter((v) => v !== undefined && v !== null && v !== '');
    if (vals.length < rows.length * 0.1) return; // (almost) always empty: not worth a column
    const simple = vals.filter((v) => isPrim(v) || JSON.stringify(v).length <= 40).length;
    if (simple < vals.length * 0.8) {
      const v = vals.find((x) => !isPrim(x));
      nested.push(Array.isArray(v) ? `${k}[]` : isObj(v) ? `${k}{${Object.keys(v).slice(0, 4).join(',')}${Object.keys(v).length > 4 ? ',…' : ''}}` : k);
      return;
    }
    const strs = vals.map((v) => (typeof v === 'string' ? v : JSON.stringify(v)));
    const avg = strs.reduce((n, x) => n + x.length, 0) / Math.max(1, strs.length);
    let score = PREFERRED.test(k) ? 10 : 0;
    if (/id$/i.test(k)) score += 2;
    if (avg <= 30) score += 5;
    else if (avg > 80) score -= 5;
    if (strs.length && strs.filter((x) => /^https?:\/\//.test(x)).length > strs.length / 2) score -= 8;
    if (/node_id|_url$|^_|hash|integrity|etag|signature|avatar|gravatar/i.test(k)) score -= 6;
    if (new Set(strs).size === 1 && rows.length > 3) score -= 4; // constant column: stats line says it
    prim.push({ k, score, i });
  });
  if (prim.length < 2 && !(prim.length === 1 && !nested.length)) return;
  const chosen = [...prim].sort((x, y) => y.score - x.score).slice(0, maxCols).sort((x, y) => x.i - y.i);
  const cols = chosen.map((c) => c.k);
  const other = prim.filter((p) => !cols.includes(p.k)).map((p) => p.k);
  return { cols, nested, other };
}

function colStats(rows: Record<string, unknown>[], c: string): string {
  const vals = rows.map((r) => r[c]).filter((x) => x !== undefined && x !== null);
  if (!vals.length) return '';
  if (vals.every((x) => typeof x === 'number')) {
    const n = vals as number[];
    let lo = Infinity;
    let hi = -Infinity;
    for (const x of n) {
      if (x < lo) lo = x;
      if (x > hi) hi = x;
    }
    return lo === hi ? `${c}=${lo}` : `${c} ${lo}…${hi}`;
  }
  const distinct = new Map<string, number>();
  for (const x of vals) {
    const k = typeof x === 'string' ? x : JSON.stringify(x);
    distinct.set(k, (distinct.get(k) ?? 0) + 1);
    if (distinct.size > 6) break;
  }
  if (distinct.size <= 6)
    return `${c}: ` + [...distinct].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k.length > 30 ? k.slice(0, 30) + '…' : k} ${n}`).join(', ');
  return '';
}

class Renderer {
  seen = new Map<string, string>();
  dropped = 0;
  constructor(private lv: Level, private keepEmpty: boolean) {}

  table(v: unknown[], ni: string, keys: string[] | undefined): string | undefined {
    const tc = tableColumns(v, this.lv.cols);
    if (!tc) return;
    const rows = v as Record<string, unknown>[];
    const n = Math.min(rows.length, this.lv.rows);
    const cols = tc.cols;
    const cell = (x: unknown) => (x === undefined || x === null ? '' : isPrim(x) ? str(x, Math.min(this.lv.str, 80)) : JSON.stringify(x).slice(0, 60));
    const lines = [`[${rows.length} rows] ${keys ? 'key | ' : ''}${cols.join(' | ')}`];
    for (let i = 0; i < n; i++) lines.push(ni + (keys ? str(keys[i], 80) + ' | ' : '') + cols.map((c) => cell(rows[i][c])).join(' | '));
    if (rows.length > n) {
      const stats = cols.map((c) => colStats(rows, c)).filter(Boolean);
      lines.push(`${ni}… +${rows.length - n} more rows${stats.length ? ' · ' + stats.join(' · ') : ''}`);
    }
    if (tc.nested.length) lines.push(`${ni}nested per row: ${tc.nested.join(', ')}`);
    const extra = new Set<string>(tc.other);
    for (const r of rows.slice(0, 300)) for (const k of Object.keys(r)) if (!cols.includes(k) && !tc.nested.some((x) => x.startsWith(k + '{') || x.startsWith(k + '[') || x === k)) extra.add(k);
    if (extra.size) lines.push(`${ni}other fields: ${[...extra].slice(0, 20).join(', ')}${extra.size > 20 ? ', …' : ''}`);
    return lines.join('\n');
  }

  render(v: unknown, path: string, indent: string, depth: number): string {
    if (isPrim(v)) return str(v, this.lv.str);
    if (depth >= this.lv.depth) {
      return Array.isArray(v) ? `[${v.length} items]` : `{${Object.keys(v as object).slice(0, 6).join(', ')}${Object.keys(v as object).length > 6 ? ', …' : ''}}`;
    }
    const json = JSON.stringify(v);
    if (json.length > 120) {
      const prev = this.seen.get(json);
      if (prev) return `<same as ${prev}>`;
      this.seen.set(json, path || '$');
    }
    const ni = indent + '  ';
    if (Array.isArray(v)) {
      if (!v.length) return '[]';
      if (v.every(isPrim)) {
        const shown = v.slice(0, this.lv.arr * 4).map((x) => str(x, this.lv.str));
        const more = v.length - shown.length;
        const inline = `[${shown.join(', ')}${more > 0 ? `, …+${more}` : ''}]`;
        return inline;
      }
      const t = this.table(v, ni, undefined);
      if (t) return t;
      const n = Math.min(v.length, this.lv.arr);
      const parts = v.slice(0, n).map((x, i) => `${ni}- ${this.render(x, `${path}[${i}]`, ni + '  ', depth + 1).replace(/^\s+/, '')}`);
      if (v.length > n) parts.push(`${ni}… +${v.length - n} more items, each ${schemaOf(v.slice(n, n + 50)).replace(/\[\]$/, '').slice(0, 300)}`);
      return `[${v.length}]\n` + parts.join('\n');
    }
    const entries = Object.entries(v as Record<string, unknown>);
    // a map whose values share one shape (lockfile packages, id → record): render as a table
    if (entries.length >= 8 && entries.filter(([, x]) => isObj(x)).length >= entries.length * 0.8) {
      const t = this.table(entries.map(([, x]) => x), ni, entries.map(([k]) => k));
      if (t) return t;
    }
    const out: string[] = [];
    for (const [k, x] of entries) {
      if (!this.keepEmpty && isEmpty(x)) {
        this.dropped++;
        continue;
      }
      const key = /^[\w$-]+$/.test(k) ? k : JSON.stringify(k);
      const r = this.render(x, path ? `${path}.${k}` : k, ni, depth + 1);
      out.push(isPrim(x) || r.startsWith('[') || r.startsWith('<') || r.startsWith('{') ? `${ni}${key}: ${r}` : `${ni}${key}:\n${r}`);
    }
    return out.join('\n');
  }
}

function sizeLabel(n: number) {
  return n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n > 1e3 ? (n / 1e3).toFixed(1) + ' KB' : n + ' B';
}

export function compressJson(text: string, opts: JsonOptions = {}): string {
  const maxTokens = opts.maxTokens ?? 1500;
  let v = parseJsonLoose(text);
  if (opts.path) v = selectPath(v, opts.path);
  if (opts.keys?.length) {
    const keep = new Set(opts.keys);
    const pick = (x: unknown): unknown => (Array.isArray(x) ? x.map(pick) : isObj(x) ? Object.fromEntries(Object.entries(x).filter(([k, y]) => keep.has(k) || (!isPrim(y) && JSON.stringify(y).length > 0 && hasKey(y, keep))).map(([k, y]) => [k, keep.has(k) ? y : pick(y)])) : x);
    v = pick(v);
  }
  const top = Array.isArray(v) ? `array[${v.length}]` : isObj(v) ? `object{${Object.keys(v).length} keys}` : typeof v;
  const head = `json: ${sizeLabel(text.length)}, ${top}${opts.path ? ` at ${opts.path}` : ''}${opts.ref ? ` · full: read_original("${opts.ref}")` : ''}`;
  let out = '';
  for (const lv of LEVELS) {
    const r = new Renderer(lv, !!opts.keepEmpty);
    const body = isPrim(v) ? str(v, lv.str) : r.render(v, '', '', 0).replace(/^ {2}/gm, '');
    const schema = schemaOf(v);
    const lim = lv.str * 3;
    const schemaLine = schema.length < lim ? `\nschema: ${schema}` : `\nschema: ${schema.slice(0, lim)}…`;
    const needSchema = body.length > 1500 || body.includes('…') || body.includes('[') ;
    out = head + (r.dropped ? ` · ${r.dropped} empty/null fields hidden` : '') + (needSchema ? schemaLine : '') + '\n' + body;
    if (countTokens(out) <= maxTokens) return out;
  }
  const c = clipToTokens(out, maxTokens - 20);
  return c.text + '\n… (clipped to budget; use path= to zoom in)';
}

function hasKey(x: unknown, keep: Set<string>): boolean {
  if (Array.isArray(x)) return x.slice(0, 20).some((y) => hasKey(y, keep));
  if (isObj(x)) return Object.entries(x).some(([k, y]) => keep.has(k) || hasKey(y, keep));
  return false;
}
