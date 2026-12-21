// Git diff analysis: per-file stats, hunks labelled with the function they touch, lockfiles
// and generated files reduced to a stats line, all inside a token budget.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { isNoise, readText } from './files.js';
import { outline, symbolAt } from './code.js';
import { countTokens } from './tokens.js';

export interface DiffOptions {
  base?: string;
  staged?: boolean;
  paths?: string[];
  maxTokens?: number;
  ignoreWhitespace?: boolean;
}

interface Hunk {
  oldStart: number;
  newStart: number;
  ctx: string;
  lines: string[];
}
interface FileDiff {
  path: string;
  oldPath?: string;
  status: string;
  added: number;
  removed: number;
  binary: boolean;
  hunks: Hunk[];
}

function git(root: string, args: string[]): string {
  return execFileSync('git', args, { cwd: root, maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
}

export function parseDiff(raw: string): FileDiff[] {
  const files: FileDiff[] = [];
  let f: FileDiff | undefined;
  let h: Hunk | undefined;
  for (const l of raw.split('\n')) {
    if (l.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(l);
      f = { path: m?.[2] ?? l.slice(11), status: 'modified', added: 0, removed: 0, binary: false, hunks: [] };
      if (m && m[1] !== m[2]) f.oldPath = m[1];
      files.push(f);
      h = undefined;
      continue;
    }
    if (!f) continue;
    if (l.startsWith('new file')) f.status = 'added';
    else if (l.startsWith('deleted file')) f.status = 'deleted';
    else if (l.startsWith('rename from')) f.status = 'renamed';
    else if (l.startsWith('Binary files')) f.binary = true;
    else if (l.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(l);
      h = { oldStart: +(m?.[1] ?? 0), newStart: +(m?.[2] ?? 0), ctx: m?.[3] ?? '', lines: [] };
      f.hunks.push(h);
    } else if (h && (l.startsWith('+') || l.startsWith('-') || l.startsWith(' ') || l.startsWith('\\'))) {
      if (l.startsWith('+++') || l.startsWith('---')) continue;
      h.lines.push(l);
      if (l[0] === '+') f.added++;
      else if (l[0] === '-') f.removed++;
    }
  }
  return files;
}

function trimContext(lines: string[], keep: number): string[] {
  if (keep >= 3) return lines;
  const changed = lines.map((l) => l[0] === '+' || l[0] === '-');
  return lines.filter((_, i) => {
    for (let k = Math.max(0, i - keep); k <= Math.min(lines.length - 1, i + keep); k++) if (changed[k]) return true;
    return false;
  });
}

export async function analyzeGitDiff(root: string, opts: DiffOptions = {}): Promise<{ text: string; rawTokens: number }> {
  const maxTokens = opts.maxTokens ?? 2500;
  try {
    git(root, ['rev-parse', '--is-inside-work-tree']);
  } catch {
    return { text: `not a git repository: ${root}`, rawTokens: 0 };
  }
  let hasHead = true;
  try {
    git(root, ['rev-parse', '--verify', 'HEAD']);
  } catch {
    hasHead = false;
  }
  const args = ['-c', 'core.quotepath=off', 'diff', '--no-color', '--no-ext-diff', '-U3', '--find-renames'];
  if (opts.ignoreWhitespace) args.push('-w');
  if (opts.staged) args.push('--staged');
  else if (opts.base) args.push(opts.base);
  else if (hasHead) args.push('HEAD');
  else args.push('--staged');
  args.push('--');
  if (opts.paths?.length) args.push(...opts.paths);
  let raw: string;
  try {
    raw = git(root, args);
  } catch (e) {
    return { text: `git diff failed: ${(e as { stderr?: Buffer }).stderr?.toString().trim() || (e as Error).message}`, rawTokens: 0 };
  }
  const files = parseDiff(raw);
  let untracked: string[] = [];
  if (!opts.base && !opts.staged) {
    try {
      untracked = git(root, ['ls-files', '--others', '--exclude-standard', ...(opts.paths?.length ? ['--', ...opts.paths] : [])])
        .split('\n')
        .filter(Boolean);
    } catch {
      /* ignore */
    }
  }
  const rawTokens = countTokens(raw);
  const label = opts.staged ? 'staged' : opts.base ?? (hasHead ? 'HEAD → working tree' : 'staged');
  const totA = files.reduce((n, f) => n + f.added, 0);
  const totR = files.reduce((n, f) => n + f.removed, 0);
  const head = `diff ${label}: ${files.length} files changed, +${totA} −${totR}${untracked.length ? `, ${untracked.length} untracked` : ''}`;
  if (!files.length && !untracked.length) return { text: head + '\nno changes', rawTokens };

  const code = files.filter((f) => !isNoise(f.path) && !f.binary);
  const noise = files.filter((f) => isNoise(f.path) || f.binary);
  const stats = files.map((f) => `  ${f.status === 'modified' ? 'M' : f.status[0].toUpperCase()} ${f.oldPath ? f.oldPath + ' → ' : ''}${f.path}  +${f.added} −${f.removed}${f.binary ? ' (binary)' : isNoise(f.path) ? ' (generated/lock, hunks hidden)' : ''}`);
  if (untracked.length) stats.push(...untracked.slice(0, 30).map((u) => `  ? ${u} (untracked)`), ...(untracked.length > 30 ? [`  … +${untracked.length - 30} untracked`] : []));

  // label hunks with the symbol they touch (current file for new side)
  for (const f of code) {
    if (f.status === 'deleted') continue;
    const src = readText(join(root, f.path));
    const syms = src ? await outline(f.path, src).catch(() => undefined) : undefined;
    for (const h of f.hunks) {
      const firstChange = h.lines.findIndex((l) => l[0] === '+' || l[0] === '-');
      let ln = h.newStart;
      for (let i = 0; i < firstChange; i++) if (h.lines[i][0] !== '-') ln++;
      const s = syms ? symbolAt(syms, ln) : undefined;
      if (s) h.ctx = (s.parent ? s.parent + '.' : '') + s.name;
    }
  }
  // bigger budgets keep more; try levels until it fits
  const levels = [
    { ctx: 3, maxLines: 200 },
    { ctx: 2, maxLines: 80 },
    { ctx: 1, maxLines: 40 },
    { ctx: 0, maxLines: 20 },
    { ctx: 0, maxLines: 8 },
  ];
  let out = '';
  for (const lv of levels) {
    const parts = [head, ...stats];
    let budgetLeft = maxTokens - countTokens(parts.join('\n')) - 30;
    let skipped = 0;
    for (const f of code) {
      const block: string[] = [`\n=== ${f.path}${f.status !== 'modified' ? ` (${f.status})` : ''}`];
      for (const h of f.hunks) {
        const lines = trimContext(h.lines, lv.ctx);
        block.push(`@@ L${h.newStart}${h.ctx ? ` in ${h.ctx.slice(0, 100)}` : ''}`);
        block.push(...lines.slice(0, lv.maxLines).map((l) => (l.length > 300 ? l.slice(0, 300) + '…' : l)));
        if (lines.length > lv.maxLines) block.push(`… +${lines.length - lv.maxLines} lines in this hunk`);
      }
      const t = countTokens(block.join('\n'));
      if (t <= budgetLeft) {
        parts.push(block.join('\n'));
        budgetLeft -= t;
      } else skipped++;
    }
    if (noise.length) parts.push(`\n(${noise.length} lock/generated/binary files: stats only)`);
    if (skipped) parts.push(`\n${skipped} files over budget, stats only: pass paths=[...] to see them`);
    out = parts.join('\n');
    if (!skipped || lv === levels[levels.length - 1]) break;
  }
  return { text: out, rawTokens };
}
