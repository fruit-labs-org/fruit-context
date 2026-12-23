#!/usr/bin/env node
// Fruit Context website: one static page plus install.md, llms.txt and demo samples.
//   node site/build.mjs     writes site/dist      node site/serve.mjs     previews it
// Numbers come only from bench/RESULTS.md (run `npm run bench` first).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const OUT = path.join(HERE, 'dist');
const SITE = 'https://context.fruitlabs.online';
const GH = 'https://github.com/fruit-labs-org/fruit-context';
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const e = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 10);
const write = (rel, data) => { const p = path.join(OUT, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
fs.rmSync(OUT, { recursive: true, force: true });

/* ---------- measured numbers ---------- */
const results = read('bench/RESULTS.md');
const median = /Median saving per case: (\d+)%/.exec(results)?.[1];
const total = /Total: ([\d,]+) → ([\d,]+) tokens \(−(\d+)%\) over (\d+) cases/.exec(results);
const kinds = [...results.matchAll(/^- (\w+): ([\d,]+) → ([\d,]+) tokens \(−(\d+)%\)/gm)].map((m) => ({ kind: m[1], before: m[2], after: m[3], pct: +m[4] }));
const rows = [...results.matchAll(/^\| (\w+) \| (.+?) \| ([\d,]+) \| ([\d,]+) \| (\d+)% \| (\d+) ms \| (.+?) \|$/gm)].map((m) => ({ kind: m[1], name: m[2], before: m[3], after: m[4], pct: +m[5], ms: +m[6], ok: m[7].startsWith('✓') }));
const kept = rows.filter((r) => r.ok).length;
const benchDate = /on (\d{4}-\d{2}-\d{2})/.exec(results)?.[1];
if (!median || !total) throw new Error('bench/RESULTS.md missing numbers: run npm run bench');
const nest = rows.find((r) => r.name.startsWith('NestJS'));

/* ---------- changelog: CHANGELOG.md is the source, /changelog.json and /changelog/ are built from it ---------- */
const entries = [];
for (const line of read('CHANGELOG.md').split(/\r?\n/)) {
  const h = /^## (.+)$/.exec(line);
  if (h) {
    const date = /\d{4}-\d{2}-\d{2}/.exec(h[1])?.[0] ?? null;
    entries.push({ version: /unreleased/i.test(h[1]) ? 'Unreleased' : h[1].replace(date ?? '', '').replace(/[\s()]+$/, ''), date, changes: [] });
  } else if (/^- /.test(line)) entries.at(-1).changes.push(line.slice(2).trim());
  else if (/^\s+\S/.test(line) && entries.at(-1)?.changes.length) entries.at(-1).changes.push(`${entries.at(-1).changes.pop()} ${line.trim()}`);
}
const released = entries.find((x) => /^\d/.test(x.version) && x.date);
if (!released) throw new Error('CHANGELOG.md has no released version with a date');
const plain = (s) => s.replace(/`([^`]*)`/g, '$1').replace(/\*\*(.+?)\*\*/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
const changelog = { product: 'Fruit Context', version: released.version, updated: entries.map((x) => x.date).filter(Boolean).sort().at(-1), entries: entries.map((x) => ({ ...x, changes: x.changes.map(plain) })) };
write('changelog.json', `${JSON.stringify(changelog, null, 2)}\n`);

/* ---------- the server log on the page, folded by the real engine ---------- */
const nestLog = fs.readFileSync(path.join(ROOT, 'bench/fixtures/nest.log'), 'utf8');
const logsJs = await build({ entryPoints: [path.join(ROOT, 'src/core/logs.ts')], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'warning' });
const { compressLogs } = await import(`data:text/javascript;base64,${Buffer.from(logsJs.outputFiles[0].contents).toString('base64')}`);
const foldedNest = compressLogs(nestLog, { ref: 'fc_3f9a1c2b7d4e' });
const nestLines = { before: Number(/^log: ([\d,]+) lines/.exec(foldedNest)[1].replace(/,/g, '')).toLocaleString('en'), after: foldedNest.split('\n').length };

/* ---------- demo samples (real fixtures) ---------- */
const fx = (f) => fs.readFileSync(path.join(ROOT, 'bench/fixtures', f), 'utf8');
write('samples/server.log', nestLog.split('\n').slice(0, 4000).join('\n'));
write('samples/issues.json', fx('gh-issues.json'));
write('samples/page.txt', fx('fruitlabs_online.html'));
write('samples/tests.log', fx('vitest-fail.log'));

/* ---------- assets ---------- */
const css = ['tokens.css', 'style.css', 'context.css'].map((f) => fs.readFileSync(path.join(HERE, 'assets', f), 'utf8')).join('\n');
write('assets/site.css', css);
fs.copyFileSync(path.join(HERE, 'assets/dm-sans.woff2'), path.join(OUT, 'assets/dm-sans.woff2'));
const lite = path.join(HERE, 'lib/tokens-lite.ts');
await build({
  entryPoints: [path.join(HERE, 'lib/demo-entry.ts')], outfile: path.join(OUT, 'assets/engine.js'), bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true, legalComments: 'none', logLevel: 'warning',
  plugins: [{ name: 'lite-tokens', setup(b) { b.onResolve({ filter: /tokens\.js$/ }, (a) => (a.importer.includes(`${path.sep}src${path.sep}core`) ? { path: lite } : undefined)); } }],
});
const engine = fs.readFileSync(path.join(OUT, 'assets/engine.js'), 'utf8');
const app = fs.readFileSync(path.join(HERE, 'assets/app.js'), 'utf8').replace("'./engine.js'", `'./engine.js?v=${sha(engine)}'`);
write('assets/app.js', app);
fs.copyFileSync(path.join(HERE, 'assets/og.png'), path.join(OUT, 'assets/og.png'));
const V = { css: sha(css), js: sha(app), og: sha(fs.readFileSync(path.join(HERE, 'assets/og.png'))) };

/* ---------- pieces ---------- */
const MARK = '<svg viewBox="0 0 100 100" aria-hidden="true" focusable="false"><circle cx="36" cy="62" r="26" fill="#0E9F8E"/><circle cx="64" cy="62" r="26" fill="#0EA5E9"/><circle cx="50" cy="38" r="26" fill="#0A66FF"/><path d="M50 12C57 0 75 1 81 8C72 18 59 19 50 12Z" fill="#22A34A"/></svg>';
write('favicon.svg', MARK.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ').replace(' aria-hidden="true" focusable="false"', ''));
const THEME_JS = "try{var t=localStorage.getItem('theme');if(t==='dark'||t==='light')document.documentElement.dataset.theme=t}catch(e){}";
const PROMPT = `Install Fruit Context on this computer.\nRead ${SITE}/install.md and follow it exactly.\nShow me what you will change and wait for my OK.`;
const codebox = (id, label, text, hint = '') => `<div class="codebox"><div class="codebox-head"><h3 id="${id}-h">${label}</h3><button class="btn btn-sm btn-gray" type="button" data-copy="#${id}">Copy</button></div><pre id="${id}" tabindex="0" aria-labelledby="${id}-h">${e(text)}</pre>${hint ? `<p class="hint">${hint}</p>` : ''}</div>`;
const HOME_NAV = [['Try it', '#demo'], ['Install', '#install'], ['Numbers', '#numbers'], ['Tools', '#tools'], ['FAQ', '#faq']];
const icon = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  file: icon('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>'),
  fn: icon('<path d="M8 4c-2 0-3 1-3 3v2c0 1-1 2-2 2 1 0 2 1 2 2v2c0 2 1 3 3 3M16 4c2 0 3 1 3 3v2c0 1 1 2 2 2-1 0-2 1-2 2v2c0 2-1 3-3 3"/>'),
  tree: icon('<circle cx="6" cy="6" r="2"/><circle cx="18" cy="6" r="2"/><circle cx="12" cy="18" r="2"/><path d="M6 8v2a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8M12 12v4"/>'),
  search: icon('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  run: icon('<path d="m4 17 6-6-6-6M12 19h8"/>'),
  logs: icon('<path d="M4 6h16M4 10h10M4 14h16M4 18h7"/>'),
  json: icon('<path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5a2 2 0 0 0 2 2h1M16 3h1a2 2 0 0 1 2 2v5a2 2 0 0 0 2 2 2 2 0 0 0-2 2v5a2 2 0 0 1-2 2h-1"/>'),
  web: icon('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'),
  diff: icon('<path d="M6 3v12M18 9v12M3 6h6M15 18h6M6 21a3 3 0 1 0 0-6M18 3a3 3 0 1 0 0 6"/>'),
  docs: icon('<path d="M4 4h6a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H4zM20 4h-6a3 3 0 0 0-3 3"/><path d="M20 4v14h-7"/>'),
  brain: icon('<path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a2 2 0 0 0-3-1zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1"/>'),
  orig: icon('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>'),
  count: icon('<path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18"/>'),
  meter: icon('<path d="M12 14l4-4M3.3 17a9 9 0 1 1 17.4 0"/>'),
};
const TOOLS = [
  ['t-blueberry', I.file, 'read_smart', 'Small files whole. Big files as an outline plus the parts that match what the agent is looking for.'],
  ['t-grape', I.fn, 'extract_function', 'One function, method or class by name, exactly as written, with line numbers.'],
  ['t-kiwi', I.tree, 'extract_dependencies', 'What a file imports, what it exports, and which files use it.'],
  ['t-blueberry', I.search, 'search_code', 'Ranked matches across the project. Each one says which function it sits in.'],
  ['t-cherry', I.run, 'run_command', 'Runs tests, builds and installs. Repeats are counted, errors and the last lines kept, the exit code too.'],
  ['t-tangerine', I.logs, 'compress_logs', 'The same folding for logs you already have: 9,000 lines become one screen.'],
  ['t-plum', I.json, 'compress_json', 'API responses as a schema and a table of records with column stats. Zoom in by path.'],
  ['t-kiwi', I.web, 'compress_html', 'A web page as a readable outline. Scripts, styles and closed menus are gone. Works from a URL.'],
  ['t-grape', I.diff, 'analyze_git_diff', 'Changes labelled with the function they touch. Lockfiles become one line.'],
  ['t-lime', I.docs, 'search_docs', 'Only the sections of your docs that answer the question.'],
  ['t-tangerine', I.brain, 'search_brain', 'Searches your Fruit Brain notes, when you have one.'],
  ['t-blueberry', I.orig, 'read_original', 'The exact original text behind any shortened answer, by line range.'],
  ['t-kiwi', I.count, 'estimate_tokens', 'Counts the tokens in a text or a file, so your agent knows the size before it reads.'],
  ['t-plum', I.meter, 'get_context_stats', 'How many tokens it saved, this session and all time.'],
];
const APPS = [
  ['Claude Code', 'tested'], ['Codex', 'tested'], ['Cursor', 'tested'], ['OpenCode', 'tested'],
  ['Gemini CLI', 'beta'], ['Antigravity', 'beta'], ['Windsurf', 'beta'], ['VS Code', 'beta'], ['Cline', 'beta'], ['Claude Desktop', 'beta'], ['Zed', 'beta'], ['LM Studio', 'beta'],
];
const BERRIES = '<svg class="berry-stage" viewBox="0 0 100 100" aria-hidden="true" focusable="false"><circle class="c1" cx="36" cy="62" r="24"/><circle class="c2" cx="64" cy="62" r="24"/><circle class="c3" cx="50" cy="40" r="24"/><path class="leaf" d="M50 16C56 4 72 4 78 10C70 19 58 21 50 16Z"/></svg>';
const rawLines = Array.from({ length: 14 }, (_, i) => i % 4 === 3 ? '<span class="r-info">LOG [HTTP] GET /api/health 200 4ms</span>' : i % 4 === 1 ? '<span class="r-err">Error: Database connection timeout after 5000ms</span>' : '<span class="r-err">ERROR [TypeOrmModule] Unable to connect to the database…</span>').join('');

const kindName = { logs: 'Logs and test output', json: 'JSON from APIs', html: 'Web pages', code: 'Big source files', diff: 'Git diffs', search: 'Code search' };
const bars = kinds.map((k) => `<li><div class="bar-label"><span>${kindName[k.kind] ?? k.kind}</span><strong>−${k.pct}%</strong></div><div class="bar" role="img" aria-label="${k.before} tokens down to ${k.after}"><i style="width:${Math.max(1.5, 100 - k.pct)}%"></i></div><p class="small muted">${k.before} → ${k.after} tokens</p></li>`).join('');

const body = `
<section class="hero ctx-hero">
<div class="hero-copy">
<p class="eyebrow">Fruit Context · free and open source</p>
<h1>Give AI exactly what it needs. <span>Nothing more.</span></h1>
<p class="lead">AI coding agents read huge logs, API responses, web pages and files, and most of it is noise. Fruit Context folds the noise before your agent reads it, puts the errors first, and leaves the full text one step away. It runs on your computer. No account, no API key.</p>
<div class="actions"><button class="btn btn-filled btn-lg" type="button" data-copy="#prompt">Copy the install prompt</button><a class="btn btn-gray btn-lg" href="#demo">Try it here</a></div>
<p class="small muted hero-note">Works with Claude Code, Codex, Cursor, OpenCode and more · macOS, Windows, Linux</p>
</div>
<div class="stage">
${BERRIES}
<div class="glass g-raw"><div><p class="ui-title">server.log <span class="tok bad">${nest ? nest.before : '295,057'} tokens</span></p><div class="raw-wall" aria-hidden="true"><div class="raw-scroll">${rawLines}${rawLines}</div></div></div></div>
<div class="glass g-fold"><div><p class="ui-title">What your agent reads <span class="tok good">${nest ? nest.after : '863'} tokens</span></p>
<ul class="fold-list"><li><b>×1,160</b> Database connection timeout<span>database.service.ts:42</span></li><li><b>×345</b> Redis connection refused<span>127.0.0.1:6379</span></li><li><b>×1</b> TypeError: reading 'id'<span>users.controller.ts:27</span></li><li class="last">Process exited with code 1</li></ul></div></div>
</div>
</section>

<section class="block" id="demo" aria-labelledby="demo-h">
<div class="block-head"><div><h2 id="demo-h">See it fold</h2><p class="lead">This is the real engine from the npm package, running in your browser. Pick a sample or paste your own. Nothing is uploaded.</p></div></div>
<div class="demo" id="demo-app">
<div class="demo-bar">
<div class="seg" role="tablist" aria-label="Sample">
<button role="tab" type="button" id="tab-0" aria-controls="demo-panel" tabindex="0" data-sample="server.log" data-kind="logs" aria-selected="true"><span class="t-long">Server log</span><span class="t-short" aria-hidden="true">Log</span></button>
<button role="tab" type="button" id="tab-1" aria-controls="demo-panel" tabindex="-1" data-sample="tests.log" data-kind="logs" aria-selected="false"><span class="t-long">Test run</span><span class="t-short" aria-hidden="true">Tests</span></button>
<button role="tab" type="button" id="tab-2" aria-controls="demo-panel" tabindex="-1" data-sample="issues.json" data-kind="json" aria-selected="false"><span class="t-long">API JSON</span><span class="t-short" aria-hidden="true">JSON</span></button>
<button role="tab" type="button" id="tab-3" aria-controls="demo-panel" tabindex="-1" data-sample="page.txt" data-kind="html" aria-selected="false"><span class="t-long">Web page</span><span class="t-short" aria-hidden="true">Web</span></button>
<button role="tab" type="button" id="tab-4" aria-controls="demo-panel" tabindex="-1" data-sample="" data-kind="paste" aria-selected="false"><span class="t-long">Paste yours</span><span class="t-short" aria-hidden="true">Paste</span></button>
</div>
<div class="budget"><span id="budget-l">Budget</span><div class="fd-anchor" id="budget" data-value="1500"><button type="button" class="fd-select-trigger fd-select-trigger--sm" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-controls="budget-list" aria-labelledby="budget-l budget-v"><span class="fd-select-value" id="budget-v">1,500 tokens</span><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 9l4-4 4 4M8 15l4 4 4-4"/></svg></button><div class="fd-pop" hidden><ul class="fd-listbox" role="listbox" id="budget-list" aria-labelledby="budget-l" tabindex="-1">${[['600','600 tokens'],['1500','1,500 tokens'],['3000','3,000 tokens']].map(([v,t],i)=>`<li class="fd-option" role="option" id="budget-o${i}" data-value="${v}" aria-selected="${v==='1500'}"><span class="fd-option-check"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span><span class="fd-option-text">${t}</span></li>`).join('')}</ul></div></div></div>
</div>
<noscript><p class="small">The live demo needs JavaScript. <a href="${GH}/blob/main/bench/RESULTS.md">See measured examples instead</a>.</p></noscript>
<div class="demo-panes" id="demo-panel" role="tabpanel" aria-labelledby="tab-0">
<div class="pane"><div class="pane-head"><h3>Before</h3><span class="tok bad" id="tok-in">…</span></div><textarea id="in" spellcheck="false" aria-label="Input text" readonly></textarea></div>
<div class="pane"><div class="pane-head"><h3>After</h3><span class="tok good" id="tok-out">…</span></div><pre id="out" tabindex="0" role="region" aria-label="Shortened text"></pre></div>
</div>
<div class="meter" aria-hidden="true"><i id="meter"></i></div>
<p class="small muted" id="demo-msg" hidden></p>
<p class="small muted" id="demo-note">Token counts here are estimates. In the package they use a real tokenizer.</p>
</div>
</section>

<section class="block" id="install" aria-labelledby="install-h"><h2 id="install-h">Install in one minute</h2>
<p class="lead">Paste this into your AI agent. It checks Node.js, shows you which apps it will connect, waits for your OK, then tests itself.</p>
<div class="install-grid">
<div>${codebox('prompt', 'Paste into your agent', PROMPT, 'The agent follows <a href="/install.md">install.md</a>. Read it first if you like.')}
${codebox('manual', 'Or in a terminal', 'npx -y fruit-context@latest init\nnpx -y fruit-context doctor', 'Needs Node.js 20 or newer. On Windows PowerShell, type <code>npx.cmd</code>.')}</div>
<div class="card apps"><h3>Connects to</h3><p>It finds these on your computer and adds itself to each one's MCP settings. It backs every file up first and never rewrites a settings file that has comments.</p>
<ul class="badges">${APPS.map(([n, s]) => `<li class="badge ${s === 'tested' ? 'proven' : ''}">${n}${s === 'tested' ? ' ✓' : ''}</li>`).join('')}</ul>
<p class="small muted">✓ tested with the real app. The others get the documented config, not yet tried in the app.</p></div>
</div>
</section>

<section class="block" id="numbers" aria-labelledby="numbers-h"><h2 id="numbers-h">Measured, not promised</h2>
<p class="lead">${total[4]} inputs: logs from real runs, live API responses, public web pages, the biggest hand-written files from a working folder of projects, and one server log generated to match a real outage. Each case also checks that the facts an agent needs survive.</p>
<div class="numbers">
<div class="big-stats">
<div class="stat"><strong>${median}%</strong>median saving per input</div>
<div class="stat"><strong>${kept}/${rows.length}</strong>cases kept every needed fact</div>
<div class="stat"><strong>${Math.max(...rows.map((r) => r.ms))} ms</strong>slowest fold</div>
</div>
<div class="bars-wrap"><ul class="bars">${bars}<li class="legend small muted"><span><i class="lg-g"></i> what your agent reads</span> <span><i class="lg-r"></i> what Fruit Context folded away</span></li></ul></div>
</div>
<p class="small muted">Measured ${benchDate} with <code>npm run bench</code>. <a href="${GH}/blob/main/bench/RESULTS.md">Every case and how it was measured</a>. These numbers measure input size, not task success.</p>
</section>

<section class="block" aria-labelledby="how-h"><h2 id="how-h">How it works</h2>
<ol class="stands">
<li class="stand on-kiwi"><h2>1. Read</h2><p>Your agent asks Fruit Context for a file, a log, a page or a test run, instead of reading it raw.</p><div class="step-end"><div class="step-ui"><p class="ui-title">Agent <span>tool call</span></p><p><code>run_command("npm test")</code></p></div></div></li>
<li class="stand on-blueberry"><h2>2. Fold</h2><p>Repeats become counts. Errors come first, then warnings and the last lines. Code becomes an outline plus the parts that matter.</p><div class="step-end"><div class="step-ui"><p class="ui-title">Result <span>${nestLines.before} lines → ${nestLines.after}</span></p><p><b>×1,160</b> Database connection timeout<br><b>×345</b> Redis connection refused</p></div></div></li>
<li class="stand on-grape"><h2>3. Zoom</h2><p>A shortened file, log or page names a ref. One call returns the exact original lines whenever detail matters.</p><div class="step-end"><div class="step-ui"><p class="ui-title">Agent <span>exact text</span></p><p><code>read_original("fc_3f9a…", 120, 180)</code></p></div></div></li>
</ol>
</section>

<section class="block" id="tools" aria-labelledby="tools-h"><h2 id="tools-h">${TOOLS.length} tools, one small install</h2>
<p class="lead">Every tool is also a terminal command, so any agent with a shell can use it: <code>fruit-context run -- npm test</code>.</p>
<ul class="grid features tools">${TOOLS.map(([t, ic, n, d]) => `<li class="card"><span class="tile ${t}">${ic}</span><h3><code>${n}</code></h3><p>${d}</p></li>`).join('')}</ul>
</section>

<section class="block" aria-labelledby="safe-h"><h2 id="safe-h">Careful by design</h2>
<ul class="grid features">
<li class="card"><h3>Nothing leaves your computer</h3><p>It runs locally through npx. No account, no API key, no cloud service. On its own it only checks for a new version once a day, and you can turn that off. It opens a web page only when your agent asks for one.</p></li>
<li class="card"><h3>The original is always there</h3><p>Shortened answers name a ref. The exact text is kept for 7 days and comes back by line range.</p></li>
<li class="card"><h3>Errors come first</h3><p>Repeats become counts, and errors keep their file and line while there is room. If a log has more errors than fit, the answer says how many there are.</p></li>
<li class="card"><h3>Your settings stay yours</h3><p>Setup shows its plan and asks first, backs up every file, and removes itself cleanly with one command.</p></li>
</ul>
</section>

<section class="block" aria-labelledby="family-h"><h2 id="family-h">Fruit Brain remembers. Fruit Context filters.</h2>
<div class="pair">
<div class="card"><span class="tile t-grape">${I.brain}</span><h3><a href="https://brain.fruitlabs.online">Fruit Brain</a></h3><p>Long-term memory for every agent on your computer: your rules, preferences and past decisions, in plain Markdown.</p></div>
<div class="card"><span class="tile t-kiwi">${MARK}</span><h3>Fruit Context</h3><p>What the agent reads right now, trimmed to what matters. If you have a Fruit Brain, Fruit Context finds it and adds <code>search_brain</code>.</p></div>
</div>
</section>

<section class="block" id="faq" aria-labelledby="faq-h"><h2 id="faq-h">Questions</h2>
<div class="faq">
<details><summary>Does my agent use it automatically?</summary><p>Not always. An MCP server cannot catch the agent's own file reads or shell commands, so the agent has to choose these tools. Fruit Context tells agents when to use them, and the install can add a five-line rule to your agents' global rules. You can also just ask: "use fruit-context to run the tests". For Claude Code there is an optional hook that folds big, repetitive command output by itself.</p></details>
<details><summary>Will it save tokens on every task?</summary><p>No. Strong agents already trim output with <code>tail</code> or <code>grep</code>. Fruit Context helps most when the useful part sits in the middle of a big input, or when the input is JSON, a web page or a large file, where those tricks work badly.</p></details>
<details><summary>Can shortening hide something my agent needs?</summary><p>It can, when the input is very large. Errors come first, then warnings, then the last lines, and repeats become counts. What does not fit the token budget is left out, and the answer says so. When detail matters, <code>read_original</code> returns the exact text. Commands whose exact output matters, like <code>cat</code> or <code>git diff</code>, are never folded by the hook.</p></details>
<details><summary>How do I update or remove it?</summary><p><code>npx -y fruit-context@latest update</code> makes your apps start the newest version. <code>npx -y fruit-context uninstall</code> removes it from every app. If you added the rule or the Claude Code hook, end that command with <code>--rules --hooks</code>. Backups stay in <code>~/.fruit-context/backups</code>.</p></details>
<details id="troubleshooting"><summary>Something does not work. What now?</summary><p>Run <code>npx -y fruit-context doctor</code>. It checks Node.js and the server, lists your connected apps, and marks each problem with ✗. If an app does not show the tools, close it fully and open it again. The fixes for common problems are at the end of <a href="/install.md">install.md</a>.</p></details>
<details><summary>What does it cost?</summary><p>Nothing. It is MIT licensed and needs no subscription. The code is on <a href="${GH}">GitHub</a>.</p></details>
</div>
</section>

<section class="cta on-blueberry"><h2>Less noise. Same answers.</h2><p>One prompt to install, one command to remove.</p><div class="actions"><button class="btn btn-white btn-lg" type="button" data-copy="#prompt">Copy the install prompt</button><a class="btn btn-plain btn-lg" href="${GH}">View on GitHub</a></div></section>
`;

const DESC = 'Fruit Context folds big logs, JSON, web pages and files before your AI agent reads them, puts the errors first, and keeps the original one call away. Local, free, open source MCP server.';
const page = ({ title, desc = DESC, url, main, home = false }) => {
const NAV = HOME_NAV.map(([n, h]) => [n, home ? h : `/${h}`]);
return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(title)}</title>
<meta name="description" content="${e(desc)}">
${url ? `<link rel="canonical" href="${SITE}${url}">` : '<meta name="robots" content="noindex">'}
<meta property="og:type" content="website"><meta property="og:site_name" content="Fruit Context"><meta property="og:title" content="${e(title)}"><meta property="og:description" content="${e(desc)}">${url ? `<meta property="og:url" content="${SITE}${url}">` : ''}
<meta property="og:image" content="${SITE}/assets/og.png?v=${V.og}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="Fruit Context: give AI exactly what it needs. Nothing more.">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#F3F3F6" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#0B0B0D" media="(prefers-color-scheme: dark)">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preload" href="/assets/dm-sans.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/site.css?v=${V.css}">
<script>${THEME_JS}</script>
<noscript><style>#theme,#menu,[data-copy],.demo-bar,.demo-panes,.meter{display:none!important}@media(max-width:860px){.side{display:block!important;margin:12px 24px}}</style></noscript>
<script type="module" src="/assets/app.js?v=${V.js}"></script>
<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: 'Fruit Context', applicationCategory: 'DeveloperApplication', operatingSystem: 'macOS, Windows, Linux', offers: { '@type': 'Offer', price: '0' }, url: SITE, publisher: { '@type': 'Organization', name: 'Fruit Labs', url: 'https://fruitlabs.online' } })}</script>
</head>
<body${home ? ' class="home"' : ''}>
<a class="skip" href="#main">Skip to content</a>
<header class="top">
<button class="icon-btn menu-btn" id="menu" type="button" aria-label="Open menu" aria-expanded="false" aria-controls="side"><svg class="i-open" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg><svg class="i-close" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
<a class="brand" href="/">${MARK}<span>Fruit Context</span></a>
<nav class="nav" aria-label="Main">${NAV.map(([n, h]) => `<a href="${h}">${n}</a>`).join('')}<a href="${GH}">GitHub</a></nav>
<button class="icon-btn" id="theme" type="button" aria-label="Switch colour theme" aria-pressed="false"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z"/></svg></button>
</header>
<nav class="side" id="side" aria-label="All sections"><p>Sections</p>${NAV.map(([n, h]) => `<a href="${h}">${n}</a>`).join('')}<a href="${GH}">GitHub</a><a href="https://fruitlabs.online">Fruit Labs</a></nav>
<main id="main" tabindex="-1" class="wrap">${main}</main>
<footer class="foot">
<div><a class="brand" href="/">${MARK}<span>Fruit Context</span></a><p><a href="https://fruitlabs.online">By Fruit Labs</a> · <a href="https://brain.fruitlabs.online">Fruit Brain</a> · v${e(pkg.version)}</p></div>
<nav aria-label="Footer"><a href="/changelog/"${url === '/changelog/' ? ' aria-current="page"' : ''}>Changelog</a><a href="${GH}">GitHub</a><a href="${GH}/blob/main/LICENSE">MIT licence</a><a href="/install.md">install.md</a><a href="/llms.txt">llms.txt</a></nav>
</footer>
<div id="live" class="sr-only" aria-live="polite"></div>
</body>
</html>
`;
};
write('index.html', page({ title: 'Fruit Context: give AI exactly what it needs', url: '/', main: body, home: true }));
const md = (t) => e(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\[([^\]]+)\]\((https?:[^)]+|\/[^)]*)\)/g, '<a href="$2">$1</a>');
const day = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
write('changelog/index.html', page({
  title: 'Changelog · Fruit Context', desc: 'What changed in Fruit Context: every release of the npm package, and fixes to the website.', url: '/changelog/',
  main: `<section class="block page-top"><h1>Changelog</h1><p class="lead">Every release of the npm package, and fixes to this website. Also as <a href="/changelog.json">JSON</a>.</p>
<div class="log">${entries.map((x) => `<article class="card"><h2>${e(x.version)}</h2><p class="small">${x.date ? `<time datetime="${x.date}">${day(x.date)}</time>` : 'Not released yet'}</p><ul>${x.changes.map((c) => `<li>${md(c)}</li>`).join('')}</ul></article>`).join('\n')}</div></section>`,
}));
write('404.html', page({ title: 'Page not found · Fruit Context', main: '<section class="block page-top"><h1>Page not found</h1><p class="lead">This page does not exist. <a href="/">Back to Fruit Context</a></p></section>' }));
write('install.md', read('install.md'));
write('llms.txt', `# Fruit Context\n\n> ${DESC}\n\n- Install (for agents): ${SITE}/install.md\n- npm: https://www.npmjs.com/package/fruit-context (run: npx -y fruit-context)\n- Source: ${GH}\n- Benchmarks: ${GH}/blob/main/bench/RESULTS.md\n- Changelog: ${SITE}/changelog.json\n\n## Tools\n${TOOLS.map(([, , n, d]) => `- ${n}: ${d}`).join('\n')}\n`);
write('robots.txt', `User-agent: *\nAllow: /\nSitemap: ${SITE}/sitemap.xml\n`);
write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${SITE}/</loc></url><url><loc>${SITE}/changelog/</loc></url><url><loc>${SITE}/install.md</loc></url></urlset>\n`);
write('_headers', `/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n/install.md\n  Content-Type: text/markdown; charset=utf-8\n/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n`);
console.log(`built site/dist (median ${median}%, ${rows.length} cases, engine ${(engine.length / 1024).toFixed(0)} KB)`);
