import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clients, planFor, apply, launcher, isConfigured, writeRules, RULES_START, stripJsonc } from '../src/cli/clients.js';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'fc-home-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.APPDATA = join(home, 'AppData', 'Roaming');
  process.env.XDG_CONFIG_HOME = join(home, '.config');
  process.env.FRUIT_CONTEXT_HOME = join(home, '.fruit-context');
  delete process.env.CODEX_HOME;
});

const l = launcher();
const byId = (id: string) => clients().find((c) => c.id === id)!;

describe('client configs', () => {
  it('detects nothing in an empty home', () => {
    expect(clients().filter((c) => c.detected)).toEqual([]);
  });

  for (const id of ['claude-code', 'cursor', 'gemini', 'antigravity', 'windsurf', 'vscode', 'cline', 'claude-desktop', 'opencode', 'zed', 'lmstudio', 'codex']) {
    it(`installs and removes for ${id}, keeping other settings`, () => {
      const c0 = byId(id);
      mkdirSync(join(c0.file, '..'), { recursive: true });
      if (c0.format === 'codex') writeFileSync(c0.file, 'model = "o4"\n\n[mcp_servers.other]\ncommand = "x"\n');
      else writeFileSync(c0.file, JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x' } }, servers: { other: {} }, mcp: { other: {} }, context_servers: { other: {} } }));
      const c = byId(id);
      expect(c.detected).toBe(true);
      const p = planFor(c, 'install', l);
      expect(p.action).toBe('add');
      apply(p, l, false);
      expect(isConfigured(c)).toBe(true);
      const after = readFileSync(c.file, 'utf8');
      expect(after).toContain('other');
      expect(after).toContain('fruit-context');
      if (c.format !== 'codex') expect(JSON.parse(after).theme).toBe('dark');
      // idempotent
      apply(planFor(c, 'install', l), l, false);
      expect(readFileSync(c.file, 'utf8').split('fruit-context').length).toBe(after.split('fruit-context').length);
      // uninstall
      apply(planFor(c, 'uninstall', l), l, false);
      expect(isConfigured(c)).toBe(false);
      expect(readFileSync(c.file, 'utf8')).toContain('other');
      // backups were written
      expect(readdirSync(join(home, '.fruit-context', 'backups')).length).toBeGreaterThan(0);
    });
  }

  it('creates a missing config file', () => {
    mkdirSync(join(home, '.cursor'));
    const c = byId('cursor');
    apply(planFor(c, 'install', l), l, false);
    expect(JSON.parse(readFileSync(c.file, 'utf8')).mcpServers['fruit-context'].command).toBe(l.command);
  });

  it('never rewrites a config with comments: asks for a manual edit', () => {
    const c0 = byId('vscode');
    mkdirSync(join(c0.file, '..'), { recursive: true });
    writeFileSync(c0.file, '{\n  // my servers\n  "servers": {}\n}');
    const p = planFor(byId('vscode'), 'install', l);
    expect(p.action).toBe('manual');
    expect(p.snippet).toContain('"servers"');
  });

  it('removes a hand-written codex table', () => {
    const c0 = byId('codex');
    mkdirSync(join(c0.file, '..'), { recursive: true });
    writeFileSync(c0.file, '[mcp_servers.fruit-context]\ncommand = "npx"\nargs = ["fruit-context"]\n\n[mcp_servers.keep]\ncommand = "y"\n');
    const c = byId('codex');
    apply(planFor(c, 'uninstall', l), l, false);
    const s = readFileSync(c.file, 'utf8');
    expect(s).not.toContain('fruit-context');
    expect(s).toContain('[mcp_servers.keep]');
  });

  it('strips JSONC safely', () => {
    expect(JSON.parse(stripJsonc('{"u":"http://x//y", /* c */ "a":[1,2,],}'))).toEqual({ u: 'http://x//y', a: [1, 2] });
  });
});

describe('rules block', () => {
  it('adds, updates and removes one marked block', () => {
    const f = join(home, 'AGENTS.md');
    writeFileSync(f, '# Mine\n');
    expect(writeRules(f)).toBe('written');
    expect(writeRules(f)).toBe('updated');
    const s = readFileSync(f, 'utf8');
    expect(s.split(RULES_START).length).toBe(2);
    expect(s.startsWith('# Mine')).toBe(true);
    writeRules(f, true);
    expect(readFileSync(f, 'utf8').trim()).toBe('# Mine');
    expect(existsSync(f)).toBe(true);
  });
});

import { installHook, isHookInstalled, runClaudePostBash, hookScriptPath, settingsPath } from '../src/cli/hook.js';
import { foldCommandOutput } from '../src/core/fold.js';

describe('claude code hook', () => {
  it('adds and removes its PostToolUse entry, keeping other hooks', () => {
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ theme: 'dark', hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'lint' }] }] } }));
    installHook(['npx', '-y', 'fruit-context']);
    installHook(['npx', '-y', 'fruit-context']);
    const s = JSON.parse(readFileSync(settingsPath(), 'utf8'));
    expect(s.hooks.PostToolUse.length).toBe(2);
    expect(existsSync(hookScriptPath())).toBe(true);
    expect(isHookInstalled()).toBe(true);
    installHook([], true);
    const t = JSON.parse(readFileSync(settingsPath(), 'utf8'));
    expect(t.hooks.PostToolUse).toEqual([{ matcher: 'Edit', hooks: [{ type: 'command', command: 'lint' }] }]);
    expect(t.theme).toBe('dark');
  });
  it('folds big test output but never exact-content commands', () => {
    const big = Array.from({ length: 3000 }, (_, i) => `FAIL test ${i % 3} expected true got false`).join('\n');
    expect(foldCommandOutput('npm test', big, '')).toContain('×3000');
    expect(foldCommandOutput('cat big.log', big, '')).toBeUndefined();
    expect(foldCommandOutput('git diff', big, '')).toBeUndefined();
    expect(foldCommandOutput('npm test', 'short', '')).toBeUndefined();
    expect(foldCommandOutput('FC_RAW=1 npm test', big, '')).toBeUndefined();
    const unique = Array.from({ length: 3000 }, (_, i) => `row ${i} ${Math.random().toString(36)}`).join('\n');
    expect(foldCommandOutput('python gen.py', unique, '')).toBeUndefined();
    const ev = JSON.parse(runClaudePostBash(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: { stdout: big, stderr: '', interrupted: false, isImage: false } })));
    expect(ev.hookSpecificOutput.updatedToolOutput.stdout).toContain('fruit-context folded');
    expect(ev.hookSpecificOutput.updatedToolOutput.interrupted).toBe(false);
  });
});
