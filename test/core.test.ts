import { describe, it, expect } from 'vitest';
import { compressLogs, analyzeLog, template } from '../src/core/logs.js';
import { compressJson, selectPath } from '../src/core/json.js';
import { compressHtml } from '../src/core/html.js';
import { outline, extractSymbol, flatten } from '../src/core/code.js';
import { readSmart } from '../src/core/smart.js';
import { countTokens, clipToTokens } from '../src/core/tokens.js';

describe('tokens', () => {
  it('counts exactly for small text and samples big text within 5%', () => {
    expect(countTokens('hello world')).toBe(2);
    const big = Array.from({ length: 20000 }, (_, i) => `line ${i}: value=${i * 7} status=ok`).join('\n');
    const est = countTokens(big);
    const exact = big.split('\n').reduce((n, l) => n + countTokens(l + '\n'), 0);
    expect(Math.abs(est - exact) / exact).toBeLessThan(0.05);
  });
  it('clips to a budget at a line boundary', () => {
    const t = Array.from({ length: 500 }, (_, i) => `row ${i}`).join('\n');
    const c = clipToTokens(t, 100);
    expect(c.clipped).toBe(true);
    expect(countTokens(c.text)).toBeLessThanOrEqual(100);
    expect(c.text.endsWith('\n')).toBe(false);
  });
});

describe('logs', () => {
  const log = [
    ...Array.from({ length: 400 }, (_, i) => `2026-12-21T10:00:${String(i % 60).padStart(2, '0')}.123Z ERROR db timeout after ${1000 + i}ms id=${(i * 7919).toString(16).padStart(8, '0')}`),
    ...Array.from({ length: 300 }, (_, i) => `INFO GET /health 200 ${i}ms`),
    'WARN deprecated option --foo',
    'TypeError: Cannot read properties of undefined',
    '    at handler (/app/src/api.ts:12:5)',
    '    at node:internal/process/task_queues:95:5',
    'Found 0 errors.',
    'done in 3.2s',
  ].join('\n');
  it('groups repeats and keeps every distinct error', () => {
    const s = analyzeLog(log);
    const errs = s.groups.filter((g) => g.severity === 'error');
    expect(errs.map((g) => g.count).sort((a, b) => b - a)).toEqual([400, 1]);
    expect(errs.find((g) => g.count === 1)!.locations[0]).toContain('src/api.ts:12');
    expect(s.groups.find((g) => g.header === 'Found 0 errors.')!.severity).toBe('info');
  });
  it('fits the budget and keeps the last line', () => {
    const out = compressLogs(log, { maxTokens: 400 });
    expect(countTokens(out)).toBeLessThanOrEqual(440);
    expect(out).toContain('×400');
    expect(out).toContain('TypeError: Cannot read properties of undefined');
    expect(out).toContain('done in 3.2s');
  });
  it('does not count passing tests as errors when their name says fail', () => {
    const s = analyzeLog(' ✓ fail.test.ts > adds 1ms\n ✓ error handler > retries 2ms\n ✗ math > subtracts\n ✓ sums.test.ts (3 tests | 1 failed)');
    expect(s.groups.map((g) => g.severity)).toEqual(['info', 'info', 'error', 'error']);
  });
  it('still lists real failures on lines that start with a tick', () => {
    for (const l of ['✓ 3 tests failed', '✓ 1,000 failed', '✓ Tests run: 5, Failures: 2', '✓ saved. TypeError: x is undefined', '✓ 12 passed ✗ 1 failed', '✔ 2 test suites failed', '✓ a.test.ts (3 tests | 1 timed out)', 'RangeError: Invalid array length'])
      expect([l, analyzeLog(l).groups[0].severity]).toEqual([l, 'error']);
    for (const l of ['✓ shows an error page', '√ rejects failed logins', '✓ api (3 tests | 0 failed)', 'found 0 errors', 'port 3000 error-handler ready'])
      expect([l, analyzeLog(l).groups[0].severity]).toEqual([l, 'info']);
  });
  it('lists a failing summary even after the same summary with zero failures', () => {
    const out = compressLogs('a.test.ts: 0 failed\n'.repeat(400) + 'a.test.ts: 3 failed\n' + 'a.test.ts: 0 failed\n'.repeat(400) + 'Tests run: 9, Failures: 2, Errors: 0', { maxTokens: 400 });
    expect(out).toContain('2 errors');
    expect(out).toMatch(/ERRORS[^]*a\.test\.ts: 3 failed[^]*Failures: 2, Errors: 0[^]*OTHER LINES/);
  });
  it('says how many errors there are when they do not fit, in text and in JSON', () => {
    const w = (i: number) => String.fromCharCode(97 + (i % 26), 97 + Math.floor(i / 26));
    const text = Array.from({ length: 200 }, (_, i) => `ERROR module ${w(i)}x broke while loading its settings`).join('\n');
    expect(compressLogs(text, { maxTokens: 300 })).toContain('(200 errors, 0 warnings)');
    const j = JSON.parse(compressLogs(text, { maxTokens: 300, format: 'json' }));
    expect(j.errorCount).toBe(200);
    expect(j.errors.length).toBeLessThan(200);
  });
  it('strips ANSI and progress redraws', () => {
    const out = compressLogs('\x1b[31mERROR red\x1b[0m\nprogress 10%\rprogress 100%\n', { maxTokens: 200 });
    expect(out).toContain('ERROR red');
    expect(out).not.toContain('\x1b');
    expect(out).not.toContain('10%');
  });
  it('folds Python tracebacks into one entry with the real message', () => {
    const s = analyzeLog('Traceback (most recent call last):\n  File "a.py", line 3, in f\n    x()\nValueError: bad value\nnext line');
    expect(s.groups[0].message).toBe('ValueError: bad value');
    expect(s.groups[0].severity).toBe('error');
  });
  it('normalises ids, times and numbers', () => {
    expect(template('12:00:01 req 3f2a9c1b7d user 42')).toBe(template('13:59:59 req 9999999999 user 7'));
  });
  it('json format', () => {
    const j = JSON.parse(compressLogs(log, { format: 'json' }));
    expect(j.errors[0].occurrences).toBe(400);
  });
});

describe('json', () => {
  const rows = Array.from({ length: 500 }, (_, i) => ({ id: i, name: `user${i}`, email: `u${i}@x.io`, active: i % 3 === 0, avatar_url: `https://cdn.x/${i}.png`, empty: null, meta: { a: 1, b: [1, 2] } }));
  it('renders uniform arrays as a table with stats', () => {
    const out = compressJson(JSON.stringify({ data: rows, page: 1 }), { maxTokens: 800 });
    expect(out).toMatch(/\[500 rows\] id \| name \| email \| active/);
    expect(out).toContain('id 0…499');
    expect(countTokens(out)).toBeLessThanOrEqual(800);
  });
  it('selects paths', () => {
    expect(selectPath({ a: { b: [{ c: 1 }, { c: 2 }] } }, 'a.b[*].c')).toEqual([1, 2]);
    expect(selectPath({ a: [5, 6, 7] }, '$.a[-1]')).toBe(7);
  });
  it('reads JSON Lines', () => {
    const out = compressJson('{"level":"error","msg":"x"}\n{"level":"info","msg":"y"}\n{"level":"info","msg":"z"}');
    expect(out).toContain('[3 rows]');
  });
  it('renders maps of same-shaped objects as a table', () => {
    const m = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`pkg${i}`, { version: `1.${i}.0`, license: 'MIT' }]));
    expect(compressJson(JSON.stringify({ packages: m }))).toMatch(/packages: \[40 rows\] key \| version/);
  });
  it('throws on invalid JSON', () => {
    expect(() => compressJson('{nope')).toThrow(/Not valid JSON/);
  });
});

describe('html', () => {
  const html = `<html><head><title>Shop</title><style>.x{}</style><script>alert(1)</script></head><body>
  <nav><a href="/">Home</a><a href="/about">About</a></nav>
  <main><h1>Products</h1><form id="search"><input name="q" placeholder="Search" required><button type="submit">Go</button></form>
  <ul>${Array.from({ length: 30 }, (_, i) => `<li class="card"><a href="/p/${i}">Item ${i}</a> $${i}</li>`).join('')}</ul>
  <div hidden>secret</div><svg><path d="M0"/></svg>
  <button data-testid="buy">Buy now</button></main></body></html>`;
  it('outlines without scripts, styles, svg or hidden nodes', () => {
    const out = compressHtml(html);
    expect(out).toContain('# Products');
    expect(out).toContain('[text name=q "Search" required]');
    expect(out).toContain('[button: Buy now] [testid=buy]');
    expect(out).not.toContain('alert');
    expect(out).not.toContain('secret');
    expect(out).toMatch(/\+24 more similar <li\.card> items/);
  });
  it('supports selectors', () => {
    expect(compressHtml(html, { selector: 'form' })).toContain('#search');
    expect(compressHtml(html, { selector: '.nope' })).toContain('no element matches');
  });
});

const SAMPLES: Record<string, [string, string[]]> = {
  'a.ts': ['import x from "y";\nexport class Svc {\n  find(id: string) { return id }\n  private save() {}\n}\nexport function top() {}\nexport const arrow = async () => 1;\ninterface I { a: number }\ntype T = string;\nenum E { A }', ['Svc', 'find', 'save', 'top', 'arrow', 'I', 'T', 'E']],
  'a.tsx': ['export function App() { return <div/> }\nconst Btn = () => <button/>;', ['App', 'Btn']],
  'a.js': ['class A { m() {} }\nfunction f() {}\nmodule.exports = { f };', ['A', 'm', 'f']],
  'a.py': ['import os\n@dec\ndef f(x):\n    return x\nclass C:\n    def m(self):\n        pass', ['f', 'C', 'm']],
  'a.go': ['package main\nimport "fmt"\ntype S struct{}\nfunc (s *S) M() {}\nfunc main() { fmt.Println() }', ['S', 'M', 'main']],
  'a.rs': ['use std::io;\nstruct P;\nimpl P { fn new() -> Self { P } }\npub fn run() {}\ntrait T {}', ['P', 'new', 'run', 'T']],
  'A.java': ['import java.util.*;\npublic class A {\n  public A() {}\n  void m() {}\n}', ['A', 'm']],
  'a.cs': ['using System;\nnamespace N { public class C { public void M() {} } }', ['N', 'C', 'M']],
  'a.rb': ['require "x"\nclass C\n  def m\n  end\nend\nmodule Mo\nend', ['C', 'm', 'Mo']],
  'a.php': ['<?php\nuse A\\B;\nclass C { public function m() {} }\nfunction f() {}', ['C', 'm', 'f']],
  'a.c': ['#include <stdio.h>\nstruct s { int a; };\nint main(void) { return 0; }', ['s', 'main']],
  'a.cpp': ['#include <vector>\nclass K { public: void m(); };\nnamespace ns { int f() { return 1; } }', ['K', 'ns', 'f']],
};

describe('code', () => {
  for (const [file, [src, names]] of Object.entries(SAMPLES)) {
    it(`outlines ${file}`, async () => {
      const syms = await outline(file, src);
      const got = flatten(syms!).map((s) => s.name);
      for (const n of names) expect(got).toContain(n);
    });
  }
  it('extracts Class.method with its doc comment', async () => {
    const src = 'class A {\n  /** docs */\n  m() { return 1 }\n  n() {}\n}';
    const r = await extractSymbol('a.ts', src, 'A.m');
    expect(r!.found[0].code).toBe('  /** docs */\n  m() { return 1 }');
    const miss = await extractSymbol('a.ts', src, 'mm');
    expect(miss!.found.length).toBe(0);
    expect(miss!.suggestions.join()).toContain('A.m');
  });
  it('returns small files whole and big files as outline + focus', async () => {
    const small = await readSmart('s.ts', 'const a = 1;');
    expect(small.full).toBe(true);
    const big = Array.from({ length: 120 }, (_, i) => `export function fn${i}(a: number) {\n  const v = a * ${i};\n  return v + ${i};\n}`).join('\n');
    const r = await readSmart('b.ts', big, { focus: 'fn77', maxTokens: 500 });
    expect(r.full).toBe(false);
    expect(r.text).toContain('── fn77');
    expect(countTokens(r.text)).toBeLessThanOrEqual(580);
  });
});

describe('logs tail', () => {
  it('never reaches back to the start of a log that ends in repeats', () => {
    const log = ['boot line A', 'boot line B', ...Array.from({ length: 500 }, () => 'INFO tick')].join('\n');
    const out = compressLogs(log, { maxTokens: 100 });
    expect(out.split('LAST LINES:')[1]).not.toContain('boot line');
  });
});

describe('logs line count', () => {
  it('does not count a trailing newline as a line', () => {
    expect(compressLogs('ERROR a\nERROR a\nINFO ok\n', { maxTokens: 500 })).toContain('3 lines');
  });
});
