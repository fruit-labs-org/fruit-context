// Lists project files fast: `git ls-files` inside a repo (respects .gitignore), otherwise a
// directory walk that skips the usual heavy folders. Results are cached for a few seconds.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ignore from 'ignore';

export const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache', 'coverage', 'target', 'vendor', '__pycache__', '.venv', 'venv', '.idea', '.vscode', '.gradle', 'bin', 'obj', '.terraform', '.parcel-cache', 'Pods', '.dart_tool', '.fruit-brain', '.obsidian', '.trash']);
const LOCK = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|go\.sum|composer\.lock|Gemfile\.lock|Pipfile\.lock|uv\.lock)$/;
const GEN = /(\.min\.(js|css)|\.map|\.snap|\.lock|\.svg|\.png|\.jpe?g|\.gif|\.webp|\.ico|\.woff2?|\.ttf|\.eot|\.mp4|\.mov|\.mp3|\.wav|\.zip|\.gz|\.tgz|\.pdf|\.wasm|\.exe|\.dll|\.so|\.dylib|\.bin|\.blend|\.psd|\.sqlite|\.db)$/i;

export function isNoise(p: string): boolean {
  return LOCK.test(p) || GEN.test(p) || /(^|\/)(dist|build)\//.test(p);
}

const cache = new Map<string, { at: number; files: string[] }>();
const MAX_FILES = 60_000;

/** Repo-relative file paths with forward slashes. */
export function listFiles(root: string): string[] {
  const c = cache.get(root);
  if (c && Date.now() - c.at < 8000) return c.files;
  let files: string[] | undefined;
  try {
    const out = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
    files = out.split('\0').filter(Boolean).filter((f) => !f.split('/').some((p) => p === 'node_modules'));
  } catch {
    files = walk(root);
  }
  if (files.length > MAX_FILES) files = files.slice(0, MAX_FILES);
  cache.set(root, { at: Date.now(), files });
  return files;
}

function walk(root: string): string[] {
  const out: string[] = [];
  let ig: ReturnType<typeof ignore> | undefined;
  try {
    ig = ignore().add(readFileSync(join(root, '.gitignore'), 'utf8'));
  } catch {
    /* none */
  }
  const stack = [root];
  while (stack.length && out.length < MAX_FILES) {
    const d = stack.pop()!;
    let ents;
    try {
      ents = readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      if (e.name.startsWith('.') && e.name !== '.github' && e.isDirectory()) continue;
      const p = join(d, e.name);
      const rel = relative(root, p).split(sep).join('/');
      if (ig && rel && ig.ignores(e.isDirectory() ? rel + '/' : rel)) continue;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) stack.push(p);
      } else if (e.isFile()) out.push(rel);
    }
  }
  return out.sort();
}

/** Read a text file; returns undefined for binary or oversized files. */
export function readText(abs: string, maxBytes = 2_000_000): string | undefined {
  try {
    const st = statSync(abs);
    if (!st.isFile() || st.size > maxBytes) return undefined;
    const fd = openSync(abs, 'r');
    const head = Buffer.alloc(Math.min(8000, st.size));
    readSync(fd, head, 0, head.length, 0);
    closeSync(fd);
    if (head.includes(0)) return undefined;
    return readFileSync(abs, 'utf8');
  } catch {
    return undefined;
  }
}
