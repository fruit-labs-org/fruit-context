// fruit-context CLI. With no arguments and a piped stdin (how MCP clients start it) it runs
// the MCP server. Otherwise: init, doctor, run, and one-shot versions of every tool.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { platform } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createServer, VERSION, formatStats, runShell } from '../server/tools.js';
import { flushStats, putOriginal, homeDir } from '../core/store.js';
import { compressLogs } from '../core/logs.js';
import { compressJson } from '../core/json.js';
import { compressHtml } from '../core/html.js';
import { readSmart } from '../core/smart.js';
import { extractSymbol, outline } from '../core/code.js';
import { parseImports, resolveDeps, renderDeps, findDependents } from '../core/deps.js';
import { searchCode } from '../core/search.js';
import { searchDocs, searchBrain } from '../core/docs.js';
import { analyzeGitDiff } from '../core/diff.js';
import { countTokens } from '../core/tokens.js';
import { clearNpxCache, updateNote } from '../core/update.js';
import { findBrain, readConfig, writeConfig, expandHome } from '../core/config.js';
import { installHook, isHookInstalled, runClaudePostBash, settingsPath } from './hook.js';
import { getOriginal } from '../core/store.js';
import { clients, planFor, apply, launcher, snippet, writeRules, which, isConfigured, type Plan } from './clients.js';

const HELP = `Fruit Context ${VERSION}: give AI exactly what it needs. Nothing more.

Set up
  npx fruit-context init              wire every AI client found on this computer (asks first)
     --yes --dry-run --clients=claude-code,codex --global --rules --hooks --print
  npx fruit-context doctor            check that everything works
  npx fruit-context uninstall         remove it from every client (asks first)
  npx -y fruit-context@latest update  make your AI apps use the newest version

MCP server (what clients run)
  npx -y fruit-context                stdio server   (serve --root <dir> to pin a project)

Use it from any terminal or agent
  fruit-context run -- npm test       run a command, print its output compressed, keep exit code
  cmd | fruit-context logs            compress logs from stdin or a file
  fruit-context json  <file|->        [--path data.items --max-tokens 800]
  fruit-context html  <file|url|->    [--selector main --focus pricing]
  fruit-context read  <file>          [--focus "token refresh"]
  fruit-context fn    <file> <name>   exact source of a function/class
  fruit-context deps  <file>          [--dependents]
  fruit-context search <query>        [--glob "src/**/*.ts" --regex]
  fruit-context docs  <query>
  fruit-context brain <query>         search your Fruit Brain
  fruit-context diff  [base]          [--staged]
  fruit-context tokens <file|->
  fruit-context original <ref>        exact text behind a ref  [--lines 120-180]
  fruit-context stats
  fruit-context brain-dir <path|off>  tell it where your Fruit Brain is
Docs: https://context.fruitlabs.online`;

type Flags = Record<string, string | boolean>;
function parse(argv: string[]): { cmd: string; pos: string[]; flags: Flags; rest: string[] } {
  const dd = argv.indexOf('--');
  const rest = dd >= 0 ? argv.slice(dd + 1) : [];
  const args = dd >= 0 ? argv.slice(0, dd) : argv;
  const flags: Flags = {};
  const pos: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=', 2);
      if (v !== undefined) flags[k] = v;
      else if (args[i + 1] !== undefined && !args[i + 1].startsWith('-') && !['yes', 'dry-run', 'global', 'rules', 'print', 'regex', 'staged', 'dependents', 'json', 'no-cli', 'all'].includes(k)) flags[k] = args[++i];
      else flags[k] = true;
    } else if (a === '-y') flags.yes = true;
    else if (a === '-h') flags.help = true;
    else pos.push(a);
  }
  return { cmd: pos.shift() ?? '', pos, flags, rest };
}

async function stdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}
async function input(arg: string | undefined): Promise<{ text: string; name: string }> {
  if (!arg || arg === '-') return { text: await stdin(), name: 'stdin' };
  if (/^https?:\/\//.test(arg)) return { text: await (await fetch(arg, { signal: AbortSignal.timeout(20000) })).text(), name: arg };
  return { text: readFileSync(resolve(expandHome(arg)), 'utf8'), name: arg };
}
const num = (v: string | boolean | undefined) => (typeof v === 'string' ? Number(v) : undefined);
const out = (s: string) => process.stdout.write(s.endsWith('\n') ? s : s + '\n');

async function ask(q: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(q)).trim().toLowerCase();
  rl.close();
  return a === 'y' || a === 'yes';
}

async function init(flags: Flags, mode: 'install' | 'uninstall') {
  const l = launcher(!!flags.global);
  const want = typeof flags.clients === 'string' ? flags.clients.split(',').map((s) => s.trim()) : undefined;
  const all = clients();
  if (want) for (const w of want) if (!all.some((c) => c.id === w)) throw new Error(`unknown client "${w}". Known: ${all.map((c) => c.id).join(', ')}`);
  const chosen = all.filter((c) => (want ? want.includes(c.id) : mode === 'uninstall' ? isConfigured(c) || c.detected : c.detected));
  if (flags.print) {
    for (const c of want ? chosen : all) out(`# ${c.name}  →  ${c.file}\n${snippet(c, l)}\n`);
    return;
  }
  const plans: Plan[] = chosen.map((c) => planFor(c, mode, l));
  const brain = findBrain();
  out(`Fruit Context ${VERSION} ${mode === 'install' ? 'setup' : 'removal'} (${platform()}, node ${process.versions.node})`);
  out(`Server command: ${[l.command, ...l.args].join(' ')}`);
  if (!plans.length) out('No AI clients found. Use --clients=<id> or --print for manual setup.');
  for (const p of plans) out(`  ${p.action.padEnd(7)} ${p.client.name.padEnd(24)} ${p.client.file}${p.why ? `  (${p.why})` : ''}${p.client.note && mode === 'install' ? `  · ${p.client.note}` : ''}`);
  const rulesTargets = flags.rules ? chosen.filter((c) => c.rules).map((c) => c.rules!) : [];
  if (flags.rules) for (const r of rulesTargets) out(`  ${mode === 'install' ? 'rules' : 'unrules'}   ${r}`);
  const wantHooks = !!flags.hooks && (mode === 'uninstall' || chosen.some((c) => c.id === 'claude-code'));
  if (wantHooks) out(`  ${mode === 'install' ? 'hook   ' : 'unhook '} Claude Code: fold big Bash output (tests, builds, logs) → ${settingsPath()}`);
  if (mode === 'install') out(brain ? `Fruit Brain found at ${brain}: search_brain will be available.` : 'No Fruit Brain found (optional: https://brain.fruitlabs.online).');
  out(`Backups of changed files go to ${resolve(homeDir(), 'backups')}`);
  if (flags['dry-run']) return out('Dry run: nothing changed.');
  const actionable = plans.filter((p) => p.action !== 'skip' && p.action !== 'manual');
  if (!actionable.length && !rulesTargets.length && !wantHooks) {
    for (const p of plans.filter((p) => p.action === 'manual')) out(`\nAdd this to ${p.client.file} by hand:\n${p.snippet}`);
    return out('Nothing to change.');
  }
  if (!flags.yes && !(await ask('Apply these changes? [y/N] '))) return out('Cancelled. (Agents: re-run with --yes after the user agrees.)');
  for (const p of actionable) {
    try {
      out(`  ✓ ${p.client.name}: ${apply(p, l, !flags['no-cli'])}`);
    } catch (e) {
      out(`  ✗ ${p.client.name}: ${(e as Error).message}\n${snippet(p.client, l)}`);
    }
  }
  for (const p of plans.filter((p) => p.action === 'manual')) out(`\n${p.client.name}: add this to ${p.client.file} by hand:\n${p.snippet}`);
  for (const r of rulesTargets) out(`  ✓ rules ${r}: ${writeRules(r, mode === 'uninstall')}`);
  if (wantHooks) out(`  ✓ Claude Code: ${installHook([l.command === 'cmd' ? l.args[1] : l.command, ...(l.command === 'cmd' ? l.args.slice(2) : l.args)], mode === 'uninstall')}`);
  if (mode === 'install') out('\nDone. Restart your AI apps (or start a new session) so they load fruit-context. Check with: npx fruit-context doctor');
  else out('\nRemoved. Restart your AI apps. Your stats and backups stay in ' + homeDir());
}

async function doctor() {
  let bad = 0;
  const ok = (good: boolean, msg: string) => {
    if (!good) bad++;
    out(`${good ? '✓' : '✗'} ${msg}`);
  };
  const [maj] = process.versions.node.split('.').map(Number);
  ok(maj >= 20, `node ${process.versions.node} (needs 20+)`);
  ok(!!which('npx') || !!which('fruit-context'), `launcher on PATH: npx ${which('npx') ? 'yes' : 'NO'}, global fruit-context ${which('fruit-context') ? 'yes' : 'no'}`);
  out(`${which('git') ? '✓' : '·'} git ${which('git') ? 'found' : 'not found (optional: needed only for analyze_git_diff)'}`);
  let t = performance.now();
  try {
    const syms = await outline('x.ts', 'export class A { m() { return 1 } }\nexport function f() {}');
    ok(syms?.length === 2, `tree-sitter parser loads (${Math.round(performance.now() - t)} ms)`);
  } catch (e) {
    ok(false, `tree-sitter: ${(e as Error).message}`);
  }
  t = performance.now();
  ok(countTokens('hello world') === 2, `tokenizer (${Math.round(performance.now() - t)} ms)`);
  try {
    putOriginal('doctor', 'doctor');
    ok(true, `data folder writable: ${homeDir()}`);
  } catch (e) {
    ok(false, `data folder ${homeDir()}: ${(e as Error).message}`);
  }
  const brain = findBrain();
  out(`${brain ? '✓' : '·'} Fruit Brain: ${brain ?? 'not found (optional)'}`);
  // real MCP handshake against this same binary
  try {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
    t = performance.now();
    const self = fileURLToPath(import.meta.url);
    const tr = new StdioClientTransport({ command: process.execPath, args: [self, 'serve'], stderr: 'pipe' });
    const c = new Client({ name: 'doctor', version: VERSION });
    await c.connect(tr);
    const tools = await c.listTools();
    const r = (await c.callTool({ name: 'compress_logs', arguments: { text: Array(300).fill('ERROR db timeout id=42').join('\n') } })) as { content: { text: string }[] };
    await c.close();
    ok(tools.tools.length >= 12 && /×300/.test(r.content[0].text), `MCP server: ${tools.tools.length} tools, handshake + call in ${Math.round(performance.now() - t)} ms`);
  } catch (e) {
    ok(false, `MCP server: ${(e as Error).message}`);
  }
  out('\nClients:');
  for (const c of clients()) if (c.detected || isConfigured(c)) out(`  ${isConfigured(c) ? '✓ connected ' : '· not set   '} ${c.name.padEnd(24)} ${c.file}`);
  out(`  ${isHookInstalled() ? '✓ hook on   ' : '· hook off  '} Claude Code Bash folding   ${settingsPath()}`);
  const note = await updateNote(VERSION);
  out(note ? `\n${note}` : `\nversion ${VERSION} (latest)`);
  out(bad ? `\n${bad} problem(s). See https://context.fruitlabs.online/#troubleshooting` : '\nAll good.');
  process.exitCode = bad ? 1 : 0;
}

async function main() {
  const argv = process.argv.slice(2);
  const { cmd, pos, flags, rest } = parse(argv);
  if (flags.version || cmd === 'version' || flags.v) return out(VERSION);
  if (flags.help || cmd === 'help') return out(HELP);
  if (cmd === 'serve' || (!cmd && !process.stdin.isTTY)) {
    const server = createServer({ root: typeof flags.root === 'string' ? resolve(expandHome(flags.root)) : undefined });
    await server.connect(new StdioServerTransport());
    const bye = () => {
      flushStats();
      process.exit(0);
    };
    process.stdin.on('close', bye);
    process.on('SIGINT', bye);
    process.on('SIGTERM', bye);
    return;
  }
  if (!cmd) return out(HELP);
  const mt = num(flags['max-tokens']);
  const root = process.cwd();
  switch (cmd) {
    case 'init':
    case 'install':
      return init(flags, 'install');
    case 'uninstall':
    case 'remove':
      return init(flags, 'uninstall');
    case 'doctor':
      return doctor();
    case 'hook': {
      if (pos[0] !== 'claude-post-bash') throw new Error('unknown hook');
      const res = runClaudePostBash(await stdin());
      if (res) process.stdout.write(res);
      flushStats();
      return;
    }
    case 'original': {
      const o = getOriginal(pos[0] ?? '');
      if (!o) throw new Error(`unknown ref ${pos[0]} (originals are kept 7 days)`);
      const lines = o.content.split('\n');
      const m = typeof flags.lines === 'string' ? /^(\d+)(?:-(\d+))?$/.exec(flags.lines) : null;
      const a = m ? Number(m[1]) : 1;
      const b = m ? Number(m[2] ?? m[1]) : lines.length;
      return out(lines.slice(a - 1, b).join('\n'));
    }
    case 'update': {
      const r = clearNpxCache();
      out(r.removed.length ? `Cleared ${r.removed.length} cached copy/copies in ${r.cache}.` : `No cached npx copy found in ${r.cache}.`);
      if (which('fruit-context') && !r.removed.length) out('If you installed it globally, run: npm i -g fruit-context@latest');
      return out('Restart your AI apps: they will start the newest version.');
    }
    case 'clients':
      for (const c of clients()) out(`${c.id.padEnd(15)} ${c.detected ? 'found  ' : 'absent '} ${isConfigured(c) ? 'connected' : '         '} ${c.file}`);
      return;
    case 'run': {
      const command = rest.length ? rest.join(' ') : pos.join(' ');
      if (!command) throw new Error('usage: fruit-context run -- <command>');
      const r = await runShell(command, root, (num(flags.timeout) ?? 3600) * 1000);
      const ref = putOriginal(r.output, '$ ' + command);
      out(`$ ${command}  →  ${r.timedOut ? 'timed out' : 'exit ' + r.code}, ${(r.ms / 1000).toFixed(1)}s`);
      out(countTokens(r.output) <= Math.min(mt ?? 1500, 600) ? r.output.trimEnd() : compressLogs(r.output, { maxTokens: mt, focus: flags.focus as string, ref }));
      flushStats();
      process.exitCode = r.code ?? 1;
      return;
    }
    case 'logs': {
      const i = await input(pos[0]);
      return out(compressLogs(i.text, { maxTokens: mt, focus: flags.focus as string, format: flags.json ? 'json' : 'text', ref: putOriginal(i.text, i.name) }));
    }
    case 'json': {
      const i = await input(pos[0]);
      return out(compressJson(i.text, { maxTokens: mt, path: flags.path as string, ref: putOriginal(i.text, i.name) }));
    }
    case 'html': {
      const i = await input(pos[0]);
      return out(compressHtml(i.text, { maxTokens: mt, selector: flags.selector as string, focus: flags.focus as string, ref: putOriginal(i.text, i.name) }));
    }
    case 'read': {
      const i = await input(pos[0]);
      return out((await readSmart(i.name, i.text, { focus: flags.focus as string, maxTokens: mt, ref: putOriginal(i.text, resolve(i.name)) })).text);
    }
    case 'fn': {
      const i = await input(pos[0]);
      const r = await extractSymbol(i.name, i.text, pos[1] ?? '');
      if (!r) return out('language not supported');
      return out(r.found.length ? r.found.map((x) => `${i.name} L${x.from}-${x.sym.end}\n${x.code}`).join('\n\n') : `not found. ${r.suggestions.join(', ')}`);
    }
    case 'deps': {
      const p = resolve(pos[0]);
      const src = readFileSync(p, 'utf8');
      return out(renderDeps(pos[0], resolveDeps(p, root, parseImports(p, src)), flags.dependents ? findDependents(p, root) : undefined));
    }
    case 'search':
      return out((await searchCode(root, pos.join(' '), { regex: !!flags.regex, glob: flags.glob as string, maxTokens: mt })).text);
    case 'docs':
      return out(searchDocs(root, pos.join(' '), { maxTokens: mt, includeDeps: !!flags.deps }));
    case 'brain': {
      const b = findBrain();
      return out(b ? searchBrain(b, pos.join(' '), { maxTokens: mt }) : 'No Fruit Brain found. Set one with: fruit-context brain-dir <path>');
    }
    case 'brain-dir': {
      const c = readConfig();
      if (!pos[0]) return out(findBrain() ?? 'none');
      c.brainDir = pos[0] === 'off' ? null : resolve(expandHome(pos[0]));
      if (c.brainDir && !existsSync(c.brainDir)) throw new Error('folder not found: ' + c.brainDir);
      writeConfig(c);
      return out(`brain: ${c.brainDir ?? 'off'}`);
    }
    case 'diff':
      return out((await analyzeGitDiff(root, { base: pos[0], staged: !!flags.staged, maxTokens: mt })).text);
    case 'tokens': {
      const i = await input(pos[0]);
      return out(String(countTokens(i.text)));
    }
    case 'stats':
      return out(formatStats());
    default:
      out(`Unknown command "${cmd}".\n`);
      out(HELP);
      process.exitCode = 2;
  }
}

main().catch((e) => {
  process.stderr.write(`fruit-context: ${(e as Error).message}\n`);
  process.exit(1);
});
