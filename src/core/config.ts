// User config (~/.fruit-context/config.json) and Fruit Brain discovery.
import { existsSync, readFileSync, writeFileSync, mkdirSync, lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { homeDir } from './store.js';

export interface Config {
  brainDir?: string | null; // null = user turned brain search off
  defaultMaxTokens?: number;
}

export function readConfig(): Config {
  try {
    return JSON.parse(readFileSync(join(homeDir(), 'config.json'), 'utf8'));
  } catch {
    return {};
  }
}
export function writeConfig(c: Config) {
  mkdirSync(homeDir(), { recursive: true });
  writeFileSync(join(homeDir(), 'config.json'), JSON.stringify(c, null, 2) + '\n');
}

export function expandHome(p: string): string {
  return p.replace(/^~(?=$|[\\/])/, homedir());
}

export function isBrain(dir: string): boolean {
  return existsSync(join(dir, '.fruit-brain', 'manifest.md')) || (existsSync(join(dir, 'Memory', 'MEMORY.md')) && existsSync(join(dir, 'AGENTS.md')));
}

/** Where a Fruit Brain lives, if any: env, config, default folder, then agent rule links. */
export function findBrain(): string | undefined {
  const env = process.env.FRUIT_BRAIN_DIR;
  if (env) return resolve(expandHome(env));
  const cfg = readConfig();
  if (cfg.brainDir === null) return undefined;
  if (cfg.brainDir && existsSync(expandHome(cfg.brainDir))) return resolve(expandHome(cfg.brainDir));
  const home = homedir();
  const cands = [join(home, 'fruit-brain')];
  // Fruit Brain wires agents by linking or importing <BRAIN>/AGENTS.md from their rule files
  const ruleFiles = [
    join(home, '.config', 'ai-agents', 'AGENTS.md'),
    join(home, '.claude', 'CLAUDE.md'),
    join(home, '.codex', 'AGENTS.md'),
    join(home, '.gemini', 'GEMINI.md'),
    join(home, '.config', 'opencode', 'AGENTS.md'),
  ];
  for (const f of ruleFiles) {
    try {
      if (lstatSync(f).isSymbolicLink()) cands.push(dirname(realpathSync(f)));
      const txt = readFileSync(f, 'utf8').slice(0, 4000);
      for (const m of txt.matchAll(/@?((?:~|\/|[A-Za-z]:[\\/])[^\s`'"]*?)[\\/]AGENTS\.md/g)) cands.push(resolve(expandHome(m[1])));
      for (const m of txt.matchAll(/`((?:~|\/|[A-Za-z]:[\\/])[^`]+?)`/g)) cands.push(resolve(expandHome(m[1])));
    } catch {
      /* missing */
    }
  }
  for (const c of cands) {
    try {
      if (isBrain(c)) return c;
    } catch {
      /* skip */
    }
  }
  return undefined;
}
