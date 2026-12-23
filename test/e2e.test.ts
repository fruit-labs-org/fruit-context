// End-to-end: start the built CLI as an MCP server over stdio, like a real client does.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const CLI = resolve(__dirname, '..', 'dist', 'cli.js');
let c: Client;
let dir: string;
const call = async (name: string, args: Record<string, unknown>) => {
  const r = (await c.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  return { text: r.content[0].text, err: !!r.isError };
};

beforeAll(async () => {
  if (!existsSync(CLI)) throw new Error('run npm run build first');
  dir = mkdtempSync(join(tmpdir(), 'fc-e2e-'));
  writeFileSync(join(dir, 'app.ts'), Array.from({ length: 200 }, (_, i) => `export function f${i}(x: number) {\n  return x + ${i};\n}`).join('\n'));
  writeFileSync(join(dir, 'data.json'), JSON.stringify(Array.from({ length: 300 }, (_, i) => ({ id: i, name: 'n' + i }))));
  c = new Client({ name: 'e2e', version: '1' });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [CLI], cwd: dir, env: { ...process.env, FRUIT_CONTEXT_HOME: join(dir, '.home'), FRUIT_BRAIN_DIR: '' } as Record<string, string> }));
}, 20000);
afterAll(async () => c?.close());

describe('mcp server', () => {
  it('lists the tools with instructions', async () => {
    const t = await c.listTools();
    const names = t.tools.map((x) => x.name).sort();
    expect(names).toEqual(expect.arrayContaining(['read_smart', 'extract_function', 'extract_dependencies', 'search_code', 'compress_logs', 'run_command', 'compress_json', 'compress_html', 'analyze_git_diff', 'search_docs', 'read_original', 'estimate_tokens', 'get_context_stats']));
    expect(c.getInstructions()).toContain('read_original');
  });
  it('read_smart → read_original round trip is exact', async () => {
    const r = await call('read_smart', { path: 'app.ts', focus: 'f150' });
    expect(r.text).toContain('── f150');
    const ref = /read_original\("(fc_[0-9a-f]{12})"/.exec(r.text)![1];
    const o = await call('read_original', { ref, start_line: 451, end_line: 453 });
    expect(o.text.split('\n').slice(1).join('\n')).toBe('export function f150(x: number) {\n  return x + 150;\n}');
  });
  it('skips an identical repeat unless fresh', async () => {
    await call('extract_function', { path: 'app.ts', name: 'f3' });
    expect((await call('extract_function', { path: 'app.ts', name: 'f3' })).text).toMatch(/^unchanged/);
    expect((await call('extract_function', { path: 'app.ts', name: 'f3', fresh: true })).text).toContain('return x + 3');
  });
  it('run_command keeps the exit code and folds output', async () => {
    const r = await call('run_command', { command: `node -e "for(let i=0;i<3000;i++)console.log('ERROR conn refused '+i);process.exitCode=3"` });
    expect(r.text).toContain('exit 3');
    expect(r.text).toContain('×3000');
  });
  it('compress_json from a file, and a clear error for a missing one', async () => {
    expect((await call('compress_json', { path: 'data.json' })).text).toContain('[300 rows]');
    const e = await call('compress_json', { path: 'missing.json' });
    expect(e.err).toBe(true);
    expect(e.text).toContain('cannot read');
  });
  it('stats add up', async () => {
    const s = await call('get_context_stats', {});
    expect(s.text).toMatch(/session: \d+ calls/);
  });
});
