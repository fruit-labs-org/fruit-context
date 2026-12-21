// The MCP server: registers the Fruit Context tools, resolves the project root, stores
// originals, skips repeats, and records savings for every call.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { spawn } from 'node:child_process';
import { resolve, relative, sep, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { countTokens, clipToTokens } from '../core/tokens.js';
import { putOriginal, getOriginal, seenBefore, markSent, record, getStats, hash, pruneOriginals } from '../core/store.js';
import { compressLogs } from '../core/logs.js';
import { compressJson } from '../core/json.js';
import { compressHtml } from '../core/html.js';
import { readSmart } from '../core/smart.js';
import { extractSymbol, outline, flatten } from '../core/code.js';
import { parseImports, resolveDeps, findDependents, renderDeps } from '../core/deps.js';
import { searchCode } from '../core/search.js';
import { searchDocs, searchBrain } from '../core/docs.js';
import { analyzeGitDiff } from '../core/diff.js';
import { readText } from '../core/files.js';
import { findBrain, expandHome } from '../core/config.js';
import { updateNote } from '../core/update.js';

declare const __VERSION__: string;
export const VERSION = typeof __VERSION__ !== 'undefined' ? __VERSION__ : '0.0.0-dev';

export const INSTRUCTIONS = `Fruit Context saves your context window. Use its tools instead of raw reads for big inputs (load them first if your tools are deferred):
- A file you have not read and that may be long (over ~200 lines): read_smart(path, focus), or extract_function for one symbol. Read in full only what you will edit.
- Tests, builds, installs, linters: run_command(command). Repeats are counted, errors and the last lines kept, exit code kept.
- Logs, JSON, HTML (file, text or URL): compress_logs, compress_json, compress_html.
- Finding code: search_code. Reviewing changes: analyze_git_diff. Docs: search_docs.
- Results that were shortened name a ref; read_original(ref, start_line, end_line) returns the exact text. Never guess what was left out. A tool parameter fresh=true repeats a result you already got.`;

type Out = { text: string; original?: string | number; source?: string; dedupe?: boolean };

const BUDGET = z.number().int().min(100).max(50_000).optional();

export function createServer(opts: { root?: string } = {}) {
  const brainDir = findBrain();
  const server = new McpServer({ name: 'fruit-context', version: VERSION }, { instructions: INSTRUCTIONS + (brainDir ? '\n- Past decisions and preferences: search_brain (the user\'s Fruit Brain).' : '') });
  setTimeout(() => pruneOriginals(), 5000).unref?.();
  // load the tokenizer and the TypeScript parser in the background so the first call is fast
  setTimeout(() => {
    countTokens('warm up');
    outline('w.ts', 'const a = 1').catch(() => undefined);
  }, 50).unref?.();

  let rootP: Promise<string> | undefined;
  const getRoot = () =>
    (rootP ??= (async () => {
      if (opts.root) return opts.root;
      if (process.env.FRUIT_CONTEXT_ROOT) return resolve(expandHome(process.env.FRUIT_CONTEXT_ROOT));
      try {
        if (server.server.getClientCapabilities()?.roots) {
          const r = await server.server.listRoots(undefined, { timeout: 3000 });
          const first = r.roots.find((x) => x.uri.startsWith('file://'));
          if (first) return fileURLToPath(first.uri);
        }
      } catch {
        /* client has no roots */
      }
      return process.cwd();
    })());

  const abs = async (p: string) => {
    const e = expandHome(p);
    return isAbsolute(e) ? e : resolve(await getRoot(), e);
  };
  const shown = async (p: string) => {
    const r = relative(await getRoot(), p);
    return r && !r.startsWith('..') && !isAbsolute(r) ? r.split(sep).join('/') : p;
  };
  const load = async (path: string) => {
    const a = await abs(path);
    const t = readText(a, 64 * 1024 * 1024);
    if (t === undefined) throw new Error(`cannot read ${path} (missing, a folder, binary, or over 64 MB)`);
    return { abs: a, text: t, shown: await shown(a) };
  };

  function tool<S extends z.ZodRawShape>(name: string, description: string, shape: S, fn: (a: z.infer<z.ZodObject<S>>) => Promise<Out>, annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean } = { readOnlyHint: true }) {
    const core = ['read_smart', 'extract_function', 'run_command', 'compress_json', 'compress_html', 'read_original'].includes(name);
    server.registerTool(name, { description, inputSchema: shape, annotations, ...(core ? { _meta: { 'anthropic/alwaysLoad': true } } : {}) } as never, (async (args: z.infer<z.ZodObject<S>>) => {
      const t0 = performance.now();
      try {
        const r = await fn(args);
        let text = r.text;
        const origTok = typeof r.original === 'string' ? countTokens(r.original) : r.original ?? 0;
        if (r.dedupe !== false && !(args as { fresh?: boolean }).fresh) {
          const h = hash(name + '\0' + text);
          const prev = seenBefore(h);
          if (prev) text = `unchanged: identical to an earlier ${name} result in this session (${prev}). Pass fresh=true to get it again.`;
          else markSent(h, h.slice(0, 8));
        }
        const retTok = countTokens(text);
        if (origTok > retTok * 1.05 && origTok - retTok > 50) text += `\n[fruit-context: ${origTok.toLocaleString('en')} → ${retTok.toLocaleString('en')} tokens, −${Math.round((1 - retTok / origTok) * 100)}%]`;
        record(name, Math.max(origTok, retTok), retTok, performance.now() - t0);
        return { content: [{ type: 'text', text }] };
      } catch (e) {
        return { isError: true, content: [{ type: 'text', text: `${name} failed: ${(e as Error).message}` }] };
      }
    }) as never);
  }

  const FRESH = z.boolean().optional();

  tool(
    'read_smart',
    'Read a file cheaply: whole if small, else outline + the parts matching focus. Code, Markdown, JSON, HTML, logs.',
    { path: z.string(), focus: z.string().optional().describe('what you look for'), max_tokens: BUDGET, fresh: FRESH },
    async (a) => {
      const f = await load(a.path);
      const ref = putOriginal(f.text, f.abs);
      const r = await readSmart(f.shown, f.text, { focus: a.focus, maxTokens: a.max_tokens, ref });
      return { text: r.text, original: f.text };
    },
  );

  tool(
    'extract_function',
    'Exact source of a function/method/class by name ("login", "UserService.find") with line numbers.',
    { path: z.string(), name: z.string(), fresh: FRESH },
    async (a) => {
      const f = await load(a.path);
      const r = await extractSymbol(f.shown, f.text, a.name);
      if (!r) return { text: `${f.shown}: language not supported for symbols; use read_smart with focus="${a.name}"`, original: 0 };
      if (!r.found.length) return { text: `"${a.name}" not found in ${f.shown}.${r.suggestions.length ? ' Close: ' + r.suggestions.join(', ') : ''}`, original: f.text };
      const text = r.found.map((x) => `${f.shown} L${x.from}-${x.sym.end} ${x.sym.kind} ${x.sym.parent ? x.sym.parent + '.' : ''}${x.sym.name}\n${x.code}`).join('\n\n');
      return { text, original: f.text };
    },
  );

  tool(
    'extract_dependencies',
    'Imports (resolved paths, package versions), exports, and optionally files that import it.',
    { path: z.string(), dependents: z.boolean().optional() },
    async (a) => {
      const f = await load(a.path);
      const root = await getRoot();
      const deps = resolveDeps(f.abs, root, parseImports(f.shown, f.text));
      const syms = await outline(f.shown, f.text).catch(() => undefined);
      const ex = syms ? flatten(syms).filter((s) => s.exported && !s.parent).map((s) => s.name) : [];
      const exportsLine = ex.length ? `exports: ${ex.join(', ')}` : undefined;
      const dependents = a.dependents ? findDependents(f.abs, root) : undefined;
      return { text: renderDeps(f.shown, deps, dependents, exportsLine), original: f.text };
    },
  );

  tool(
    'search_code',
    'Search the project (.gitignore aware). Lines with all words rank first; shows the enclosing function.',
    { query: z.string(), regex: z.boolean().optional(), glob: z.string().optional().describe('e.g. src/**/*.ts'), max_tokens: BUDGET },
    async (a) => {
      const r = await searchCode(await getRoot(), a.query, { regex: a.regex, glob: a.glob, maxTokens: a.max_tokens });
      return { text: r.text, original: Math.min(r.scannedTokens, 200_000), dedupe: false };
    },
  );

  tool(
    'compress_logs',
    'Fold logs (text or path): repeats counted, errors with stack first, last lines kept.',
    { text: z.string().optional(), path: z.string().optional(), focus: z.string().optional(), format: z.enum(['text', 'json']).optional(), max_tokens: BUDGET, fresh: FRESH },
    async (a) => {
      const src = a.text ?? (a.path ? (await load(a.path)).text : undefined);
      if (src === undefined) throw new Error('give text or path');
      const ref = putOriginal(src, a.path ?? 'compress_logs');
      const out = countTokens(src) <= Math.min(a.max_tokens ?? 1500, 500) ? src : compressLogs(src, { maxTokens: a.max_tokens, focus: a.focus, format: a.format, ref });
      return { text: out, original: src };
    },
  );

  tool(
    'run_command',
    'Run a shell command (tests, builds, installs); output folded like compress_logs, exit code kept.',
    { command: z.string(), cwd: z.string().optional(), timeout_sec: z.number().int().min(1).max(3600).optional(), focus: z.string().optional(), max_tokens: BUDGET },
    async (a) => {
      const cwd = a.cwd ? await abs(a.cwd) : await getRoot();
      const r = await runShell(a.command, cwd, (a.timeout_sec ?? 600) * 1000);
      const ref = putOriginal(r.output, `$ ${a.command}`);
      const status = r.timedOut ? `timed out after ${a.timeout_sec ?? 600}s` : `exit ${r.code}`;
      const head = `$ ${a.command}  →  ${status}, ${(r.ms / 1000).toFixed(1)}s`;
      const body = countTokens(r.output) <= Math.min(a.max_tokens ?? 1500, 600) ? r.output.trimEnd() : compressLogs(r.output, { maxTokens: a.max_tokens, focus: a.focus, ref });
      return { text: `${head}\n${body}`, original: r.output, dedupe: false };
    },
    { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  );

  tool(
    'compress_json',
    'Shrink JSON/JSONL (text or path): schema, record tables, sampled arrays. Zoom with json_path ("data.items[0]") or keys.',
    { text: z.string().optional(), path: z.string().optional().describe('file path'), json_path: z.string().optional(), keys: z.array(z.string()).optional(), keep_empty: z.boolean().optional(), max_tokens: BUDGET, fresh: FRESH },
    async (a) => {
      const src = a.text ?? (a.path ? (await load(a.path)).text : undefined);
      if (src === undefined) throw new Error('give text or path');
      const ref = putOriginal(src, a.path ?? 'compress_json');
      return { text: compressJson(src, { maxTokens: a.max_tokens, path: a.json_path, keys: a.keys, keepEmpty: a.keep_empty, ref }), original: src };
    },
  );

  tool(
    'compress_html',
    'HTML (text, path or url) as a readable outline: headings, text, links, buttons, inputs. Narrow with selector or focus.',
    { text: z.string().optional(), path: z.string().optional(), url: z.string().url().optional(), selector: z.string().optional(), focus: z.string().optional(), max_tokens: BUDGET, fresh: FRESH },
    async (a) => {
      let src = a.text;
      if (!src && a.path) src = (await load(a.path)).text;
      if (!src && a.url) {
        const res = await fetch(a.url, { signal: AbortSignal.timeout(20_000), headers: { 'user-agent': 'fruit-context' } });
        src = await res.text();
      }
      if (src === undefined) throw new Error('give text, path or url');
      const ref = putOriginal(src, a.url ?? a.path ?? 'compress_html');
      return { text: compressHtml(src, { maxTokens: a.max_tokens, selector: a.selector, focus: a.focus, ref }), original: src };
    },
    { readOnlyHint: true, openWorldHint: true },
  );

  tool(
    'analyze_git_diff',
    'Git changes: file stats, hunks labelled by function, lockfiles as stats. Default: working tree vs HEAD.',
    { base: z.string().optional().describe('e.g. main, HEAD~3'), staged: z.boolean().optional(), paths: z.array(z.string()).optional(), ignore_whitespace: z.boolean().optional(), max_tokens: BUDGET },
    async (a) => {
      const r = await analyzeGitDiff(await getRoot(), { base: a.base, staged: a.staged, paths: a.paths, ignoreWhitespace: a.ignore_whitespace, maxTokens: a.max_tokens });
      return { text: r.text, original: r.rawTokens, dedupe: false };
    },
  );

  tool(
    'search_docs',
    'Best-matching sections of project docs (Markdown); include_deps adds dependency READMEs.',
    { query: z.string(), include_deps: z.boolean().optional(), max_tokens: BUDGET },
    async (a) => ({ text: searchDocs(await getRoot(), a.query, { maxTokens: a.max_tokens, includeDeps: a.include_deps }), dedupe: false }),
  );

  if (brainDir) {
    tool(
      'search_brain',
      "Search the user's Fruit Brain notes (preferences, decisions, project facts).",
      { query: z.string(), max_tokens: BUDGET },
      async (a) => ({ text: searchBrain(brainDir, a.query, { maxTokens: a.max_tokens }), dedupe: false }),
    );
  }

  tool(
    'read_original',
    'Exact text behind a ref (or a file path), by line range. Pages long text.',
    { ref: z.string().optional(), path: z.string().optional(), start_line: z.number().int().min(1).optional(), end_line: z.number().int().min(1).optional(), max_tokens: BUDGET },
    async (a) => {
      let content: string;
      let source: string;
      if (a.ref) {
        const o = getOriginal(a.ref);
        if (!o) throw new Error(`unknown ref ${a.ref} (originals are kept 7 days)`);
        content = o.content;
        source = o.source;
      } else if (a.path) {
        const f = await load(a.path);
        content = f.text;
        source = f.shown;
      } else throw new Error('give ref or path');
      const lines = content.split('\n');
      const start = a.start_line ?? 1;
      const end = Math.min(a.end_line ?? lines.length, lines.length);
      const max = a.max_tokens ?? 20_000;
      const slice = lines.slice(start - 1, end).join('\n');
      const c = clipToTokens(slice, max);
      const got = c.clipped ? c.text.split('\n').length : end - start + 1;
      const head = `${source} L${start}-${start + got - 1} of ${lines.length}${c.clipped ? ` (page; continue with start_line=${start + got})` : ''}`;
      return { text: `${head}\n${c.text}`, original: 0, dedupe: false };
    },
  );

  tool(
    'estimate_tokens',
    'Count tokens in text or a file.',
    { text: z.string().optional(), path: z.string().optional() },
    async (a) => {
      const src = a.text ?? (a.path ? (await load(a.path)).text : undefined);
      if (src === undefined) throw new Error('give text or path');
      return { text: `${countTokens(src).toLocaleString('en')} tokens, ${src.length.toLocaleString('en')} chars, ${src.split('\n').length.toLocaleString('en')} lines`, dedupe: false };
    },
  );

  tool('get_context_stats', 'Tokens saved, this session and all time.', {}, async () => {
    const note = await updateNote(VERSION);
    return { text: formatStats() + (note ? '\n' + note : ''), dedupe: false };
  });

  return server;
}

export function formatStats(): string {
  const s = getStats();
  const pct = (o: number, r: number) => (o ? Math.round((1 - r / o) * 100) : 0);
  const lines = [
    `session: ${s.session.calls} calls, ${s.session.originalTokens.toLocaleString('en')} → ${s.session.returnedTokens.toLocaleString('en')} tokens (saved ${(s.session.originalTokens - s.session.returnedTokens).toLocaleString('en')}, −${pct(s.session.originalTokens, s.session.returnedTokens)}%)`,
  ];
  for (const [k, v] of Object.entries(s.session.byTool).sort((a, b) => b[1].originalTokens - b[1].returnedTokens - (a[1].originalTokens - a[1].returnedTokens)))
    lines.push(`  ${k}: ${v.calls}×, saved ${(v.originalTokens - v.returnedTokens).toLocaleString('en')} (−${pct(v.originalTokens, v.returnedTokens)}%), ${Math.round(v.ms / v.calls)} ms avg`);
  lines.push(`all time (since ${s.lifetime.since.slice(0, 10)}): ${s.lifetime.calls} calls, saved ${(s.lifetime.originalTokens - s.lifetime.returnedTokens).toLocaleString('en')} tokens (−${pct(s.lifetime.originalTokens, s.lifetime.returnedTokens)}%)`);
  return lines.join('\n');
}

export function runShell(command: string, cwd: string, timeoutMs: number): Promise<{ output: string; code: number | null; ms: number; timedOut: boolean }> {
  return new Promise((res) => {
    const t0 = Date.now();
    const chunks: Buffer[] = [];
    let size = 0;
    const CAP = 64 * 1024 * 1024;
    let dropped = 0;
    const child = spawn(command, { cwd, shell: true, env: { ...process.env, CI: process.env.CI ?? '1', FORCE_COLOR: '0', NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const onData = (b: Buffer) => {
      if (size + b.length > CAP) {
        dropped += b.length;
        return;
      }
      chunks.push(b);
      size += b.length;
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 3000).unref();
    }, timeoutMs);
    const done = (code: number | null) => {
      clearTimeout(timer);
      let output = Buffer.concat(chunks).toString('utf8');
      if (dropped) output += `\n[fruit-context: ${dropped} more bytes of output not captured]`;
      res({ output, code, ms: Date.now() - t0, timedOut });
    };
    child.on('error', (e) => {
      chunks.push(Buffer.from(String(e.message)));
      done(127);
    });
    child.on('close', (code) => done(code));
  });
}
