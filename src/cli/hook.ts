// Claude Code integration: a PostToolUse hook on Bash that folds big, log-like output before
// the model sees it. A tiny script checks size first, so normal commands pay ~40 ms.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { homeDir } from '../core/store.js';
import { foldCommandOutput, MIN_CHARS } from '../core/fold.js';
import { backup, stripJsonc } from './clients.js';

export function settingsPath() {
  return join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json');
}
export function hookScriptPath() {
  return join(homeDir(), 'hooks', 'claude-post-bash.mjs');
}

function script(runner: string[]) {
  return `#!/usr/bin/env node
// Fruit Context: Claude Code PostToolUse hook for Bash. Folds big, log-like output.
// Remove with: npx fruit-context uninstall --hooks   (or set FRUIT_CONTEXT_HOOK=off)
import { spawnSync } from 'node:child_process';
let d = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (d += c));
process.stdin.on('end', () => {
  try {
    if (process.env.FRUIT_CONTEXT_HOOK === 'off') return;
    const r = JSON.parse(d).tool_response || {};
    if (String(r.stdout || '').length + String(r.stderr || '').length < ${MIN_CHARS}) return;
    const p = spawnSync(${JSON.stringify(runner[0])}, ${JSON.stringify([...runner.slice(1), 'hook', 'claude-post-bash'])}, { input: d, encoding: 'utf8', shell: process.platform === 'win32', timeout: 25000, windowsHide: true });
    if (p.status === 0 && p.stdout && p.stdout.trim()) process.stdout.write(p.stdout);
  } catch {}
});
`;
}

/** The hook body run by the full CLI: reads the hook event, prints the replacement output. */
export function runClaudePostBash(input: string): string {
  const j = JSON.parse(input);
  if (j.tool_name !== 'Bash') return '';
  const r = j.tool_response ?? {};
  const folded = foldCommandOutput(String(j.tool_input?.command ?? ''), String(r.stdout ?? ''), String(r.stderr ?? ''));
  if (!folded) return '';
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: { ...r, stdout: folded, stderr: '' } } });
}

type Settings = { hooks?: Record<string, { matcher?: string; hooks: { type: string; command: string; timeout?: number }[] }[]> };

export function isHookInstalled(): boolean {
  try {
    return readFileSync(settingsPath(), 'utf8').includes('claude-post-bash.mjs');
  } catch {
    return false;
  }
}

export function installHook(runner: string[], remove = false): string {
  const f = settingsPath();
  const raw = existsSync(f) ? readFileSync(f, 'utf8') : '';
  let s: Settings;
  try {
    s = raw.trim() ? JSON.parse(stripJsonc(raw)) : {};
  } catch {
    return `skipped: ${f} is not valid JSON`;
  }
  const list = (s.hooks ??= {}).PostToolUse ?? [];
  const cleaned = list
    .map((g) => ({ ...g, hooks: g.hooks.filter((h) => !String(h.command).includes('claude-post-bash.mjs')) }))
    .filter((g) => g.hooks.length);
  if (remove) {
    if (cleaned.length === list.length && JSON.stringify(cleaned) === JSON.stringify(list)) return 'not installed';
  } else {
    mkdirSync(join(homeDir(), 'hooks'), { recursive: true });
    writeFileSync(hookScriptPath(), script(runner));
    cleaned.push({ matcher: 'Bash', hooks: [{ type: 'command', command: `node "${hookScriptPath()}"`, timeout: 30 }] });
  }
  if (cleaned.length) s.hooks.PostToolUse = cleaned;
  else delete s.hooks.PostToolUse;
  if (!Object.keys(s.hooks).length) delete s.hooks;
  backup(f, 'claude-settings');
  mkdirSync(join(f, '..'), { recursive: true });
  writeFileSync(f, JSON.stringify(s, null, 2) + '\n');
  return remove ? 'hook removed' : 'hook added (folds big Bash output)';
}
