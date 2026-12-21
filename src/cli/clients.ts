// Knows where every supported AI client keeps its MCP config and how to add or remove the
// fruit-context entry safely: backups first, files with comments are never rewritten.
import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { homeDir } from '../core/store.js';

export const NAME = 'fruit-context';
export type Launch = { command: string; args: string[] };

export function launcher(global = false): Launch {
  const win = platform() === 'win32';
  if (global) return win ? { command: 'cmd', args: ['/c', 'fruit-context'] } : { command: 'fruit-context', args: [] };
  return win ? { command: 'cmd', args: ['/c', 'npx', '-y', 'fruit-context'] } : { command: 'npx', args: ['-y', 'fruit-context'] };
}

function appData(): string {
  return process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
}
function userConfigDir(): string {
  const p = platform();
  if (p === 'darwin') return join(homedir(), 'Library', 'Application Support');
  if (p === 'win32') return appData();
  return process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
}

export function which(cmd: string): string | undefined {
  try {
    const out = execFileSync(platform() === 'win32' ? 'where' : 'which', [cmd], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split(/\r?\n/)[0];
    return out || undefined;
  } catch {
    return undefined;
  }
}

type Format = 'mcpServers' | 'vscode' | 'opencode' | 'zed' | 'codex' | 'claude';
export interface Client {
  id: string;
  name: string;
  file: string;
  format: Format;
  detected: boolean;
  rules?: string; // global rules file for --rules
  note?: string;
}

export function clients(): Client[] {
  const h = homedir();
  const cfg = userConfigDir();
  const xdg = process.env.XDG_CONFIG_HOME || join(h, '.config');
  const codexHome = process.env.CODEX_HOME || join(h, '.codex');
  const list: (Omit<Client, 'detected'> & { detect: string[] })[] = [
    { id: 'claude-code', name: 'Claude Code', file: join(h, '.claude.json'), format: 'claude', rules: join(h, '.claude', 'CLAUDE.md'), detect: [join(h, '.claude'), join(h, '.claude.json')] },
    { id: 'codex', name: 'Codex CLI / IDE', file: join(codexHome, 'config.toml'), format: 'codex', rules: join(codexHome, 'AGENTS.md'), detect: [codexHome] },
    { id: 'cursor', name: 'Cursor', file: join(h, '.cursor', 'mcp.json'), format: 'mcpServers', detect: [join(h, '.cursor')] },
    { id: 'gemini', name: 'Gemini CLI', file: join(h, '.gemini', 'settings.json'), format: 'mcpServers', rules: join(h, '.gemini', 'GEMINI.md'), detect: [join(h, '.gemini')] },
    { id: 'antigravity', name: 'Antigravity', file: join(h, '.gemini', 'antigravity', 'mcp_config.json'), format: 'mcpServers', detect: [join(h, '.gemini', 'antigravity')] },
    { id: 'windsurf', name: 'Windsurf', file: join(h, '.codeium', 'windsurf', 'mcp_config.json'), format: 'mcpServers', detect: [join(h, '.codeium', 'windsurf')] },
    { id: 'vscode', name: 'VS Code (Copilot agent)', file: join(cfg, 'Code', 'User', 'mcp.json'), format: 'vscode', detect: [join(cfg, 'Code', 'User')] },
    { id: 'cline', name: 'Cline', file: join(cfg, 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json'), format: 'mcpServers', detect: [join(cfg, 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev')] },
    { id: 'claude-desktop', name: 'Claude Desktop', file: join(cfg, 'Claude', 'claude_desktop_config.json'), format: 'mcpServers', detect: [join(cfg, 'Claude')], note: 'no project folder here: give tools absolute paths' },
    { id: 'opencode', name: 'OpenCode', file: existsSync(join(xdg, 'opencode', 'opencode.jsonc')) ? join(xdg, 'opencode', 'opencode.jsonc') : join(xdg, 'opencode', 'opencode.json'), format: 'opencode', rules: join(xdg, 'opencode', 'AGENTS.md'), detect: [join(xdg, 'opencode')] },
    { id: 'zed', name: 'Zed', file: join(xdg, 'zed', 'settings.json'), format: 'zed', detect: [join(xdg, 'zed')] },
    { id: 'lmstudio', name: 'LM Studio', file: join(h, '.lmstudio', 'mcp.json'), format: 'mcpServers', detect: [join(h, '.lmstudio')] },
  ];
  return list.map(({ detect, ...c }) => ({ ...c, detected: detect.some((d) => existsSync(d)) }));
}

import { stripJsonc } from '../core/jsonc.js';
export { stripJsonc };

function hasComments(s: string): boolean {
  return stripJsonc(s).replace(/\s/g, '') !== s.replace(/,(\s*[}\]])/g, '$1').replace(/\s/g, '');
}

export function entryFor(format: Format, l: Launch): unknown {
  if (format === 'vscode') return { type: 'stdio', command: l.command, args: l.args };
  if (format === 'opencode') return { type: 'local', command: [l.command, ...l.args], enabled: true };
  if (format === 'zed') return { source: 'custom', command: l.command, args: l.args, env: {} };
  if (format === 'claude') return { type: 'stdio', command: l.command, args: l.args, env: {} };
  return { command: l.command, args: l.args };
}

function key(format: Format) {
  return format === 'vscode' ? 'servers' : format === 'opencode' ? 'mcp' : format === 'zed' ? 'context_servers' : 'mcpServers';
}

const TOML_START = '# >>> fruit-context';
const TOML_END = '# <<< fruit-context';
function tomlBlock(l: Launch) {
  return `${TOML_START}\n[mcp_servers.${NAME}]\ncommand = ${JSON.stringify(l.command)}\nargs = [${l.args.map((a) => JSON.stringify(a)).join(', ')}]\nstartup_timeout_sec = 30\n${TOML_END}\n`;
}
function tomlRemove(s: string): string {
  const a = s.indexOf(TOML_START);
  if (a >= 0) {
    const b = s.indexOf(TOML_END, a);
    return (s.slice(0, a) + s.slice(b < 0 ? s.length : b + TOML_END.length).replace(/^\r?\n/, '')).replace(/\n{3,}/g, '\n\n');
  }
  // a hand-written table: remove until the next table header
  const re = new RegExp(`^\\[mcp_servers\\.(?:"${NAME}"|${NAME})\\][\\s\\S]*?(?=^\\[|(?![\\s\\S]))`, 'm');
  return s.replace(re, '');
}

export function backup(file: string, id: string) {
  if (!existsSync(file)) return;
  const dir = join(homeDir(), 'backups');
  mkdirSync(dir, { recursive: true });
  copyFileSync(file, join(dir, `${id}-${new Date().toISOString().replace(/[:.]/g, '-')}-${file.split(/[\\/]/).pop()}`));
}

export type Plan = { client: Client; action: 'add' | 'update' | 'remove' | 'skip' | 'manual'; why?: string; snippet?: string };

export function isConfigured(c: Client): boolean {
  try {
    const s = readFileSync(c.file, 'utf8');
    if (c.format === 'codex') return s.includes(TOML_START) || new RegExp(`^\\[mcp_servers\\.(?:"${NAME}"|${NAME})\\]`, 'm').test(s);
    const j = JSON.parse(stripJsonc(s));
    return !!j?.[key(c.format)]?.[NAME];
  } catch {
    return false;
  }
}

export function planFor(c: Client, mode: 'install' | 'uninstall', l: Launch): Plan {
  const configured = isConfigured(c);
  if (mode === 'uninstall') return configured ? { client: c, action: 'remove' } : { client: c, action: 'skip', why: 'not configured' };
  if (c.format !== 'codex' && existsSync(c.file)) {
    const s = readFileSync(c.file, 'utf8');
    try {
      JSON.parse(stripJsonc(s || '{}'));
    } catch {
      return { client: c, action: 'manual', why: 'config is not valid JSON', snippet: snippet(c, l) };
    }
    if (hasComments(s)) return { client: c, action: 'manual', why: 'config has comments (would be lost)', snippet: snippet(c, l) };
  }
  return { client: c, action: configured ? 'update' : 'add' };
}

export function snippet(c: Client, l: Launch): string {
  if (c.format === 'codex') return tomlBlock(l);
  return JSON.stringify({ [key(c.format)]: { [NAME]: entryFor(c.format, l) } }, null, 2);
}

export function apply(p: Plan, l: Launch, useCli = true): string {
  const c = p.client;
  if (p.action === 'skip' || p.action === 'manual') return p.action;
  backup(c.file, c.id);
  if (c.format === 'claude' && useCli && which('claude')) {
    try {
      execFileSync('claude', ['mcp', 'remove', '-s', 'user', NAME], { stdio: 'ignore' });
    } catch {
      /* not there */
    }
    if (p.action === 'remove') return 'removed (claude mcp remove)';
    execFileSync('claude', ['mcp', 'add', '-s', 'user', NAME, '--', l.command, ...l.args], { stdio: 'ignore' });
    return 'added (claude mcp add -s user)';
  }
  if (c.format === 'codex') {
    let s = existsSync(c.file) ? readFileSync(c.file, 'utf8') : '';
    s = tomlRemove(s);
    if (p.action !== 'remove') s = (s.trimEnd() ? s.trimEnd() + '\n\n' : '') + tomlBlock(l);
    mkdirSync(dirname(c.file), { recursive: true });
    writeFileSync(c.file, s);
    return p.action === 'remove' ? 'removed' : 'written';
  }
  const raw = existsSync(c.file) ? readFileSync(c.file, 'utf8') : '';
  const j = raw.trim() ? JSON.parse(stripJsonc(raw)) : {};
  const k = key(c.format);
  if (p.action === 'remove') {
    if (j[k]) delete j[k][NAME];
  } else {
    j[k] = { ...(j[k] ?? {}), [NAME]: entryFor(c.format, l) };
    if (c.format === 'opencode' && !j.$schema && !raw.trim()) j.$schema = 'https://opencode.ai/config.json';
  }
  mkdirSync(dirname(c.file), { recursive: true });
  writeFileSync(c.file, JSON.stringify(j, null, 2) + '\n');
  return p.action === 'remove' ? 'removed' : 'written';
}

// ---------- optional rules block ----------
export const RULES_START = '<!-- fruit-context:start -->';
export const RULES_END = '<!-- fruit-context:end -->';
export const RULES = `${RULES_START}
## Fruit Context (saves context)
- Files over ~200 lines: use fruit-context read_smart (with focus) or extract_function, not a full read.
- Tests, builds, installs: run them with fruit-context run_command so the output comes back folded.
- Find code with search_code, review changes with analyze_git_diff.
- A shortened result names a ref: call read_original(ref, start_line, end_line) when exact details matter.
${RULES_END}`;

export function writeRules(file: string, remove = false): 'written' | 'updated' | 'removed' | 'skip' {
  const s = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const a = s.indexOf(RULES_START);
  const b = s.indexOf(RULES_END);
  if (remove) {
    if (a < 0) return 'skip';
    backup(file, 'rules');
    writeFileSync(file, (s.slice(0, a).trimEnd() + '\n' + s.slice(b + RULES_END.length).replace(/^\s*\n/, '')).replace(/^\n$/, ''));
    return 'removed';
  }
  backup(file, 'rules');
  mkdirSync(dirname(file), { recursive: true });
  if (a >= 0 && b > a) {
    writeFileSync(file, s.slice(0, a) + RULES + s.slice(b + RULES_END.length));
    return 'updated';
  }
  writeFileSync(file, (s.trimEnd() ? s.trimEnd() + '\n\n' : '') + RULES + '\n');
  return 'written';
}
