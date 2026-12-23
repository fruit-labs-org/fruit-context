// Log compression: strips ANSI codes and progress redraws, folds stack traces into their
// error, groups repeated lines by a normalised template, and returns errors first, then
// warnings, then the last lines, then the rest, inside a token budget.
import { countTokens, roughTokens, clipToTokens } from './tokens.js';

export interface LogOptions {
  maxTokens?: number;
  focus?: string;
  tailLines?: number;
  format?: 'text' | 'json';
  ref?: string;
  stackFrames?: number;
}

type Severity = 'error' | 'warn' | 'info';
interface Entry {
  header: string;
  cont: string[];
  line: number; // 1-based
  message: string;
}
export interface LogGroup {
  severity: Severity;
  count: number;
  firstLine: number;
  lastLine: number;
  message: string;
  header: string;
  frames: string[];
  locations: string[];
}
export interface LogSummary {
  totalLines: number;
  groups: LogGroup[];
  tail: string[];
  focusHits: { line: number; text: string }[];
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-9A-B]/g;
const FRAME = /^\s+(at\s|File "|\.\.\.\s*\d+\s+more|from\s|in\s|-->|\d+:\s|#\d+\s)|^\s*Caused by[: ]|^\s+\^+\s*$|^\s+[│|]/;
const ERR =
  /\b(error|errors|err!|fatal|exception|panic(?:ked)?|traceback|uncaught|unhandled|failed|failure|failing|critical|severe|econnrefused|etimedout|enoent|eaddrinuse|econnreset|segmentation fault|access denied|permission denied|refused|timed? ?out|unable to|cannot|can't)\b|[✗✖×❌]|\bE\d{4}\b|\bFAIL\b/i;
const NOT_ERR = /\b0 (errors?|failed|failures|failing|vulnerabilities)\b|\b(errors?|failed|failures):?\s*0\b|\bno errors?\b|\bwithout errors?\b|error[_-]?(handler|page|boundary)\b/i;
const WARN = /\b(warn|warning|warnings|deprecated|deprecation)\b|⚠/i;
const LOC = /((?:[A-Za-z]:)?[\w@./\\-]*[\w-]+\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|cs|rb|php|c|cc|cpp|h|hpp|swift|vue|svelte|scala|ex|exs|dart|lua))(?:[:(](\d+))(?:[:,](\d+))?/;

export function stripAnsi(s: string): string {
  return s.replace(ANSI, '');
}

/** Normalise the variable parts of a line so repeats share one template. */
export function template(line: string): string {
  return line
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, '<ts>')
    .replace(/\[\d{1,2}\/\w{3}\/\d{4}:[^\]]+\]/g, '<ts>')
    .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AP]M)?/gi, '<ts>')
    .replace(/\b\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?\b/g, '<t>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/\b0x[0-9a-f]+\b/gi, '<hex>')
    .replace(/\b(?:(?=[0-9a-f]*\d)[0-9a-f]{8,}|[0-9a-f]{12,})\b/gi, '<hex>')
    .replace(/\d+(?:\.\d+)?/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

// a passing test is not an error, even when its name says "fail"...
const PASSED = /^\s*[✓✔√]\s/;
// ...unless the same line reports a real failure: "2 failed", "3 tests failed", "Failures: 2", "Error: ...", a cross
const HAS_FAILURES =
  /\b[1-9][\d,]* (?:(?:tests?|test suites?|suites?|files?|checks?|specs?|tasks?|jobs?|unhandled|uncaught) )?(?:failed|failures?|failing|timed out|errors?(?![ _-]?(?:handler|page|boundary)))\b|\b(?:errors?|failed|failures?)\s*[:=]\s*[1-9]/i;
const NAMED_ERROR = /[✗✖❌]|\b(?:\w*Error|\w*Exception|ERROR|FATAL|FAILED): /;

function severityOf(text: string): Severity {
  const counted = HAS_FAILURES.test(text);
  if (!text.includes('\n') && PASSED.test(text) && !counted && !NAMED_ERROR.test(text)) return 'info';
  // "Failures: 2, Errors: 0" is a failure although it also says zero
  if (counted || ((ERR.test(text) || NAMED_ERROR.test(text)) && !NOT_ERR.test(text))) return 'error';
  if (WARN.test(text)) return 'warn';
  return 'info';
}

function splitLines(text: string): string[] {
  const raw = stripAnsi(text).split(/\r?\n/);
  if (raw.length > 1 && raw[raw.length - 1] === '') raw.pop(); // a final newline ends the last line, it is not a line
  // progress bars redraw with \r: keep only the final state of each line
  return raw.map((l) => (l.includes('\r') ? l.slice(l.lastIndexOf('\r') + 1) : l));
}

function toEntries(lines: string[]): Entry[] {
  const out: Entry[] = [];
  let cur: Entry | undefined;
  let inTraceback = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim()) {
      cur = inTraceback ? cur : undefined;
      continue;
    }
    const isFrame = FRAME.test(l);
    if (cur && inTraceback) {
      cur.cont.push(l);
      if (!/^\s/.test(l)) {
        // Python: the first unindented line after the frames is the real message
        cur.message = l.trim();
        inTraceback = false;
        cur = undefined;
      }
      continue;
    }
    const curIsErr = cur && severityOf(cur.header) === 'error';
    const indentedAfterError = curIsErr && /^\s{2,}\S/.test(l) && cur!.cont.length < 80;
    if (cur && (isFrame || indentedAfterError)) {
      cur.cont.push(l);
      continue;
    }
    // "ERROR [Module] something failed" followed by "TypeError: details": one entry
    if (cur && curIsErr && cur.cont.length === 0 && /^(?:[A-Z]\w*(?:Error|Exception)|Error|panic|thread '.*' panicked)\b[:\s]/.test(l.trim()) && i === cur.line) {
      cur.cont.push(l);
      cur.message = l.trim();
      continue;
    }
    cur = { header: l, cont: [], line: i + 1, message: l.trim() };
    out.push(cur);
    inTraceback = /^\s*Traceback \(most recent call last\)/.test(l);
  }
  return out;
}

function isLibFrame(f: string): boolean {
  return /node_modules|node:internal|internal\/|site-packages|dist-packages|\/usr\/lib|<anonymous>|\bruntime\/|java\.base\/|\bnative\b/.test(f);
}

export function analyzeLog(text: string, opts: LogOptions = {}): LogSummary {
  const lines = splitLines(text);
  const entries = toEntries(lines);
  const groups = new Map<string, LogGroup>();
  for (const e of entries) {
    const firstFrame = e.cont.find((c) => FRAME.test(c)) ?? '';
    const all = [e.header, ...e.cont].join('\n');
    const severity = e.cont.length ? severityOf(all.split('\n').slice(0, 3).join('\n') + '\n' + e.message) : severityOf(e.header);
    // severity is part of the key: "0 failed" and "3 failed" share a template but are not repeats
    const key = severity + '|' + template(e.message === e.header.trim() ? e.header : e.message) + '|' + template(firstFrame);
    let g = groups.get(key);
    if (!g) {
      const locs = new Set<string>();
      for (const l of [e.header, ...e.cont]) {
        const m = LOC.exec(l);
        if (m && !isLibFrame(l)) locs.add(`${m[1].replace(/^.*?(?=(src|app|lib|packages|test|tests)[\\/])/, '')}:${m[2]}`);
        if (locs.size >= 3) break;
      }
      g = {
        severity,
        count: 0,
        firstLine: e.line,
        lastLine: e.line,
        message: e.message,
        header: e.header.trim(),
        frames: e.cont.map((c) => c.trimEnd()),
        locations: [...locs],
      };
      groups.set(key, g);
    }
    g.count++;
    g.lastLine = e.line;
  }
  const nonEmpty = lines.map((l, i) => ({ l, i })).filter((x) => x.l.trim());
  const tailN = opts.tailLines ?? 10;
  const tail: string[] = [];
  const seenTail = new Set<string>();
  // only the real end of the output: distinct lines among the last few dozen
  const stop = Math.max(0, nonEmpty.length - tailN * 4);
  for (let k = nonEmpty.length - 1; k >= stop && tail.length < tailN; k--) {
    const t = template(nonEmpty[k].l);
    if (seenTail.has(t)) continue;
    seenTail.add(t);
    tail.unshift(nonEmpty[k].l.trimEnd());
  }
  const focusHits: { line: number; text: string }[] = [];
  if (opts.focus) {
    const STOP = /^(the|and|or|of|to|in|is|it|for|on|with|as|be|by|this|that|are|from|at|not|their|them|they|what|which|how|why|all|any|errors?|warnings?|logs?|lines?|counts?|show|find|me|my)$/;
    const terms = opts.focus.toLowerCase().split(/[\s,|]+/).filter((t) => t.length > 2 && !STOP.test(t));
    const seen = new Set<string>();
    for (let i = 0; i < lines.length && focusHits.length < 40; i++) {
      const low = lines[i].toLowerCase();
      if (terms.some((t) => low.includes(t))) {
        const t = template(lines[i]);
        if (seen.has(t)) continue;
        seen.add(t);
        focusHits.push({ line: i + 1, text: lines[i].trim() });
      }
    }
  }
  return { totalLines: lines.length, groups: [...groups.values()], tail, focusHits };
}

function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + `… (+${s.length - n} chars)` : s;
}

function renderGroup(g: LogGroup, frames: number, width: number): string {
  const range = g.count > 1 ? `L${g.firstLine}–${g.lastLine}` : `L${g.firstLine}`;
  const cnt = g.count > 1 ? `×${g.count} ` : '';
  let s = `${cnt}${range}  ${clip(g.header, width)}`;
  if (g.message !== g.header) s += `\n    → ${clip(g.message, width)}`;
  if (frames > 0 && g.frames.length > (g.message !== g.header ? 1 : 0)) {
    const fr = g.frames.filter((f) => f.trim() !== g.message);
    const own = fr.filter((f) => !isLibFrame(f));
    const pick = (own.length ? own : fr).slice(0, frames);
    for (const f of pick) s += '\n    ' + clip(f.trim(), width);
    const rest = fr.length - pick.length;
    if (rest > 0) s += `\n    … +${rest} more frame lines`;
  }
  return s;
}

/** Compress a log to a budgeted text (or JSON) summary. */
export function compressLogs(text: string, opts: LogOptions = {}): string {
  const maxTokens = opts.maxTokens ?? 1500;
  const sum = analyzeLog(text, opts);
  const errors = sum.groups.filter((g) => g.severity === 'error');
  const warns = sum.groups.filter((g) => g.severity === 'warn');
  const other = sum.groups.filter((g) => g.severity === 'info');

  if (opts.format === 'json') {
    const obj = {
      totalLines: sum.totalLines,
      distinctEntries: sum.groups.length,
      ref: opts.ref,
      errorCount: errors.length, // the lists below may be cut to fit the budget
      warningCount: warns.length,
      errors: errors.map((g) => ({ message: g.message, occurrences: g.count, firstLine: g.firstLine, lastLine: g.lastLine, at: g.locations[0], frames: g.frames.filter((f) => !isLibFrame(f)).slice(0, 4).map((f) => f.trim()) })),
      warnings: warns.map((g) => ({ message: g.message, occurrences: g.count, firstLine: g.firstLine })),
      focus: sum.focusHits.length ? sum.focusHits : undefined,
      last: sum.tail,
    };
    let out = JSON.stringify(obj);
    while (countTokens(out) > maxTokens && (obj.errors.length > 1 || obj.warnings.length)) {
      if (obj.warnings.length) obj.warnings.pop();
      else obj.errors.pop();
      out = JSON.stringify(obj);
    }
    return out;
  }

  const head =
    `log: ${sum.totalLines.toLocaleString('en')} line${sum.totalLines === 1 ? '' : 's'} → ${sum.groups.length} distinct entr${sum.groups.length === 1 ? 'y' : 'ies'} ` +
    `(${errors.length} error${errors.length === 1 ? '' : 's'}, ${warns.length} warning${warns.length === 1 ? '' : 's'})` +
    (opts.ref ? ` · full text: read_original("${opts.ref}")` : '');

  // Try progressively less detail until it fits.
  const levels = [
    { frames: opts.stackFrames ?? 8, width: 400, maxErr: 60, maxWarn: 30 },
    { frames: 4, width: 300, maxErr: 40, maxWarn: 15 },
    { frames: 2, width: 220, maxErr: 25, maxWarn: 8 },
    { frames: 1, width: 160, maxErr: 15, maxWarn: 4 },
    { frames: 0, width: 140, maxErr: 8, maxWarn: 2 },
    { frames: 0, width: 120, maxErr: 3, maxWarn: 0 },
  ];
  let out = '';
  let tailText = '';
  for (const lv of levels) {
    const parts: string[] = [head];
    if (sum.focusHits.length) {
      parts.push(`\nMatching "${opts.focus}":`);
      for (const h of sum.focusHits.slice(0, lv.maxErr)) parts.push(`L${h.line}  ${clip(h.text, lv.width)}`);
    }
    if (errors.length) {
      parts.push('\nERRORS (first seen order):');
      for (const g of errors.slice(0, lv.maxErr)) parts.push(renderGroup(g, lv.frames, lv.width));
      if (errors.length > lv.maxErr) parts.push(`… +${errors.length - lv.maxErr} more error groups`);
    }
    if (warns.length && lv.maxWarn) {
      parts.push('\nWARNINGS:');
      for (const g of warns.slice(0, lv.maxWarn)) parts.push(renderGroup(g, Math.min(lv.frames, 1), lv.width));
      if (warns.length > lv.maxWarn) parts.push(`… +${warns.length - lv.maxWarn} more warning groups`);
    } else if (warns.length) parts.push(`\n(${warns.length} warning groups omitted)`);
    tailText = '\n\nLAST LINES:\n' + sum.tail.map((t) => clip(t, lv.width)).join('\n');
    out = parts.join('\n');
    if (roughTokens(out + tailText) <= maxTokens * 0.95 || lv === levels[levels.length - 1]) break;
  }
  // Fill what is left of the budget with the other lines, in order, with counts.
  const budget = maxTokens - countTokens(out + tailText);
  if (other.length && budget > 40) {
    const lines: string[] = [];
    let used = 0;
    const tailSet = new Set(sum.tail.map((t) => t.trim()));
    let shown = 0;
    const sorted = other.length > 200 ? [...other].sort((a, b) => b.count - a.count).slice(0, 200).sort((a, b) => a.firstLine - b.firstLine) : other;
    for (const g of sorted) {
      if (tailSet.has(g.header) && g.count === 1) continue;
      const l = renderGroup(g, 0, 200);
      const t = roughTokens(l) + 1;
      if (used + t > budget - 25) break;
      lines.push(l);
      used += t;
      shown++;
    }
    const rest = other.length - shown;
    if (lines.length) out += '\n\nOTHER LINES (in order, repeats folded):\n' + lines.join('\n');
    if (rest > 0) out += `\n… +${rest} other line groups omitted`;
  }
  const final = out + tailText;
  if (countTokens(final) <= maxTokens) return final;
  const room = Math.max(50, maxTokens - countTokens(tailText) - 15);
  return clipToTokens(out, room).text + '\n… (clipped to budget)' + (countTokens(tailText) < maxTokens / 2 ? tailText : '');
}
