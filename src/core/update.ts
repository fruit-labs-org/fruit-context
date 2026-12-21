// Update helpers. MCP clients start `npx -y fruit-context`, and npx keeps reusing its cached
// copy, so `update` deletes those cached copies; the next start fetches the newest version.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { homeDir } from './store.js';

function npmCache(): string {
  try {
    return execFileSync(platform() === 'win32' ? 'npm.cmd' : 'npm', ['config', 'get', 'cache'], { stdio: ['ignore', 'pipe', 'ignore'], shell: platform() === 'win32' }).toString().trim();
  } catch {
    return platform() === 'win32' ? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'npm-cache') : join(homedir(), '.npm');
  }
}

/** Remove npx's cached installs of fruit-context. Returns how many were removed. */
export function clearNpxCache(): { removed: string[]; cache: string } {
  const cache = join(npmCache(), '_npx');
  const removed: string[] = [];
  if (!existsSync(cache)) return { removed, cache };
  for (const d of readdirSync(cache)) {
    try {
      const pkg = JSON.parse(readFileSync(join(cache, d, 'package.json'), 'utf8'));
      if (pkg.dependencies && Object.keys(pkg.dependencies).some((k) => k === 'fruit-context')) {
        rmSync(join(cache, d), { recursive: true, force: true });
        removed.push(d);
      }
    } catch {
      /* not ours */
    }
  }
  return { removed, cache };
}

const newer = (a: string, b: string) => {
  const pa = a.split(/[.-]/).map(Number);
  const pb = b.split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};

/** Latest published version, checked at most once a day. Never throws. */
export async function latestVersion(): Promise<string | undefined> {
  if (process.env.FRUIT_CONTEXT_NO_UPDATE_CHECK) return;
  const f = join(homeDir(), 'update.json');
  try {
    const c = JSON.parse(readFileSync(f, 'utf8'));
    if (Date.now() - c.at < 86_400_000) return c.latest;
  } catch {
    /* no cache */
  }
  try {
    const r = await fetch('https://registry.npmjs.org/fruit-context/latest', { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return;
    const latest = (await r.json()).version as string;
    mkdirSync(homeDir(), { recursive: true });
    writeFileSync(f, JSON.stringify({ at: Date.now(), latest }));
    return latest;
  } catch {
    return;
  }
}

export async function updateNote(current: string): Promise<string> {
  const l = await latestVersion();
  return l && newer(l, current) ? `Update available: ${current} → ${l}. Run: npx -y fruit-context@latest update` : '';
}
