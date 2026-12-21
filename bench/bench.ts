// Benchmark: real inputs, tokens before/after, time per call, and a retention check per case
// (facts an agent needs must survive the shortening). Writes bench/RESULTS.md.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join } from 'node:path';
import { countTokens } from '../src/core/tokens.js';
import { compressLogs } from '../src/core/logs.js';
import { compressJson } from '../src/core/json.js';
import { compressHtml } from '../src/core/html.js';
import { readSmart } from '../src/core/smart.js';
import { analyzeGitDiff } from '../src/core/diff.js';
import { searchCode } from '../src/core/search.js';

const F = (p: string) => join(process.cwd(), 'bench', 'fixtures', p);
type Case = { kind: string; name: string; input: () => string | Promise<string>; run: (s: string) => Promise<string> | string; keep: (out: string, src: string) => string[] };
const DEV = join(process.env.HOME ?? '', 'Developer');

const cases: Case[] = [
  {
    kind: 'logs', name: 'NestJS server log, 9.4k lines (DB + Redis outage)', input: () => readFileSync(F('nest.log'), 'utf8'), run: (s) => compressLogs(s),
    keep: (o) => ['Database connection timeout', 'ECONNREFUSED 127.0.0.1:6379', "reading 'id'", 'users.controller.ts:27', '×1160', 'Process exited with code 1'].filter((k) => !o.includes(k)),
  },
  {
    kind: 'logs', name: 'npm install --verbose (real)', input: () => readFileSync(F('npm-verbose.log'), 'utf8'), run: (s) => compressLogs(s),
    keep: (o, s) => { const last = s.trim().split('\n').pop()!.trim(); return o.includes(last.slice(0, 60)) ? [] : ['last line']; },
  },
  {
    kind: 'logs', name: 'vitest run with 3 failing tests (real)', input: () => readFileSync(F('vitest-fail.log'), 'utf8'), run: (s) => compressLogs(s),
    keep: (o) => ['expected 3 to be 4', 'expected 1 to be 2', 'boom', 'Tests  3 failed'].filter((k) => !o.includes(k)),
  },
  {
    kind: 'json', name: 'GitHub API: 50 issues (real)', input: () => readFileSync(F('gh-issues.json'), 'utf8'), run: (s) => compressJson(s),
    keep: (o, s) => { const j = JSON.parse(s); return [String(j[0].number), j[0].title.slice(0, 40), '[50 rows]'].filter((k) => !o.includes(k)); },
  },
  {
    kind: 'json', name: 'package-lock.json, 204 packages (real)', input: () => readFileSync('package-lock.json', 'utf8'), run: (s) => compressJson(s),
    keep: (o) => ['[204 rows]', 'lockfileVersion'].filter((k) => !o.includes(k)),
  },
  ...['fruitlabs_online', 'news_ycombinator_com', 'github_com_trending', 'en_wikipedia_org_wiki_Model_Context_Protocol'].map((n): Case => ({
    kind: 'html', name: `web page: ${n.replace(/_/g, '.').replace('.wiki.', '/wiki/')} (real)`, input: () => readFileSync(F(n + '.html'), 'utf8'), run: (s) => compressHtml(s),
    keep: (o, s) => { const t = /<title>([^<]{0,60})/i.exec(s)?.[1]?.replace(/\s+/g, ' ').trim(); return t && !o.includes(t.slice(0, 20)) ? ['title'] : []; },
  })),
];

// largest real source files in ~/Developer, read with a focus on one of their functions
const codeFiles = existsSync(DEV)
  ? execSync(`find ${DEV} -type f \\( -name "*.ts" -o -name "*.tsx" -o -name "*.py" -o -name "*.go" -o -name "*.rs" -o -name "*.java" \\) -not -path "*/node_modules/*" -not -path "*/dist/*" -not -path "*/.next/*" -not -path "*/build/*" -not -name "*.d.ts" -not -name "*.min.*" -size +20k -size -400k 2>/dev/null | head -400`).toString().trim().split('\n').filter(Boolean)
  : [];
// real code only: at least 8 functions, normal line lengths (no generated templates), one file per project
const picked = codeFiles
  .map((f) => { const s = readFileSync(f, 'utf8'); const lines = s.split('\n'); return { f, n: lines.length, fns: (s.match(/(?:function|def|func|fn)\s+\w+\s*\(|=>\s*[{(]/g) ?? []).length, avg: s.length / lines.length, proj: f.replace(DEV + '/', '').split('/')[0] }; })
  .filter((x) => x.fns >= 8 && x.avg < 90)
  .sort((a, b) => b.n - a.n)
  .filter((x, i, a) => a.findIndex((y) => y.proj === x.proj) === i)
  .slice(0, 8);
for (const { f } of picked) {
  const src = readFileSync(f, 'utf8');
  const m = [...src.matchAll(/(?:function|def|func|fn)\s+(\w{4,})\s*\(/g)];
  const fn = m[Math.floor(m.length / 2)]?.[1];
  const lang = { ts: 'TypeScript', tsx: 'TSX', py: 'Python', go: 'Go', rs: 'Rust', java: 'Java' }[f.split('.').pop()!] ?? 'code';
  const short = `${lang} file, ${src.split('\n').length.toLocaleString('en')} lines`; // no private paths in public results
  cases.push({
    kind: 'code', name: `read_smart: ${short}${fn ? ', focus on one function' : ''}`, input: () => src, run: async (s) => (await readSmart(f, s, { focus: fn })).text,
    keep: (o) => (fn && !new RegExp(`(function|def|func|fn)\\s+${fn}\\s*\\(`).test(o) ? [`body of ${fn}`] : []),
  });
}

const repo = join(DEV, 'fruit-labs-org/apps/fruit-labs-draw');
if (existsSync(join(repo, '.git'))) {
  const n = Math.min(15, Number(execSync('git rev-list --count HEAD', { cwd: repo }).toString()) - 1);
  const base = `HEAD~${n}`;
  cases.push({
    kind: 'diff', name: `git diff ${base} in Fruit Draw (real)`, input: () => execSync(`git diff ${base}`, { cwd: repo, maxBuffer: 1e9 }).toString(), run: async () => (await analyzeGitDiff(repo, { base })).text,
    keep: (o) => { const files = execSync(`git diff --name-only ${base}`, { cwd: repo }).toString().trim().split('\n'); return files.filter((x) => !o.includes(x)).slice(0, 3); },
  });
  cases.push({
    kind: 'search', name: 'search "board export" vs grep -rn (Fruit Draw)', input: () => execSync('git grep -n -i -e board -e export', { cwd: repo, maxBuffer: 1e9 }).toString(), run: async () => (await searchCode(repo, 'board export')).text,
    keep: (o) => (o.includes('src/requests.ts') || o.includes('src/export.ts') ? [] : ['main file']),
  });
}

const rows: string[] = [];
const savings: number[] = [];
let totIn = 0;
let totOut = 0;
const byKind: Record<string, [number, number]> = {};
for (const c of cases) {
  const src = await c.input();
  await c.run(src); // warm
  const t0 = performance.now();
  const out = await c.run(src);
  const ms = performance.now() - t0;
  const a = countTokens(src);
  const b = countTokens(out);
  const lost = c.keep(out, src);
  savings.push(1 - b / a);
  totIn += a;
  totOut += b;
  const k = (byKind[c.kind] ??= [0, 0]);
  k[0] += a;
  k[1] += b;
  rows.push(`| ${c.kind} | ${c.name} | ${a.toLocaleString('en')} | ${b.toLocaleString('en')} | ${Math.round((1 - b / a) * 100)}% | ${ms.toFixed(0)} ms | ${lost.length ? '✗ lost: ' + lost.join(', ') : '✓'} |`);
  console.log(rows[rows.length - 1]);
}
const kinds = Object.entries(byKind).map(([k, [a, b]]) => `- ${k}: ${a.toLocaleString('en')} → ${b.toLocaleString('en')} tokens (−${Math.round((1 - b / a) * 100)}%)`).join('\n');
const md = `# Benchmark results

Measured with \`npm run bench\` on ${new Date().toISOString().slice(0, 10)}, ${process.platform} ${process.arch}, Node ${process.versions.node}. Tokens are counted with o200k_base. Each case also checks that the facts an agent needs are still in the shortened result (✓).

Inputs are real files and outputs (logs from real runs, live API responses, public web pages, the largest hand-written source files from a developer's working folder, one per project) except the NestJS log, which is generated to match a real outage pattern.

**Median saving per case: ${Math.round(savings.sort((x, y) => x - y)[Math.floor(savings.length / 2)] * 100)}%.** Total: ${totIn.toLocaleString('en')} → ${totOut.toLocaleString('en')} tokens (−${Math.round((1 - totOut / totIn) * 100)}%) over ${cases.length} cases (one 9.4k-line log is a large share of that total).

${kinds}

| Kind | Case | Tokens before | After | Saved | Time | Facts kept |
| --- | --- | ---: | ---: | ---: | ---: | --- |
${rows.join('\n')}

Notes
- "Time" is one warm call inside the server process. A cold CLI start adds about 0.2 s, and the tokenizer loads once (about 0.4 s) per server.
- read_smart returns small files whole, so savings are only possible on big files. Agents should still read code they will edit in full.
- These numbers measure input size, not task success. Run your own tasks with and without Fruit Context before quoting them.
`;
writeFileSync(join(process.cwd(), 'bench', 'RESULTS.md'), md);
console.log(`\nTOTAL ${totIn} → ${totOut} (−${Math.round((1 - totOut / totIn) * 100)}%)`);
