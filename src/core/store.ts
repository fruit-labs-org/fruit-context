// Keeps an exact copy of everything Fruit Context shortened, so read_original can always
// return the real bytes. Also tracks what was already sent this session, and savings stats.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function homeDir(): string {
  return process.env.FRUIT_CONTEXT_HOME || join(homedir(), '.fruit-context');
}

export function hash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

const mem = new Map<string, { content: string; source: string }>();
let cacheReady = false;

function cacheDir(): string {
  const d = join(homeDir(), 'originals');
  if (!cacheReady) {
    mkdirSync(d, { recursive: true });
    cacheReady = true;
  }
  return d;
}

/** Store an original and return its ref, e.g. "fc_3f9a1c2b7d4e". */
export function putOriginal(content: string, source: string): string {
  const ref = 'fc_' + hash(content).slice(0, 12);
  if (!mem.has(ref)) {
    mem.set(ref, { content, source });
    try {
      const f = join(cacheDir(), ref + '.txt');
      if (!existsSync(f)) writeFileSync(f, source + '\n' + content);
    } catch {
      /* memory copy is enough for this session */
    }
  }
  return ref;
}

export function getOriginal(ref: string): { content: string; source: string } | undefined {
  const m = mem.get(ref);
  if (m) return m;
  if (!/^fc_[0-9a-f]{12}$/.test(ref)) return undefined;
  try {
    const raw = readFileSync(join(cacheDir(), ref + '.txt'), 'utf8');
    const nl = raw.indexOf('\n');
    const v = { source: raw.slice(0, nl), content: raw.slice(nl + 1) };
    mem.set(ref, v);
    return v;
  } catch {
    return undefined;
  }
}

/** Delete originals older than `days` (default 7). Runs at server start. */
export function pruneOriginals(days = 7): number {
  let n = 0;
  try {
    const d = cacheDir();
    const cutoff = Date.now() - days * 86_400_000;
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).mtimeMs < cutoff) {
        unlinkSync(p);
        n++;
      }
    }
  } catch {
    /* ignore */
  }
  return n;
}

// ---- duplicate detection (per server process = per agent session) ----
const sent = new Map<string, { ref: string; at: number }>();

/** Returns the earlier ref if this exact output was already returned this session. */
export function seenBefore(outputHash: string): string | undefined {
  return sent.get(outputHash)?.ref;
}
export function markSent(outputHash: string, ref: string) {
  sent.set(outputHash, { ref, at: Date.now() });
}
export function resetSession() {
  sent.clear();
  session.calls = 0;
  session.originalTokens = 0;
  session.returnedTokens = 0;
  session.byTool = {};
}

// ---- stats ----
export interface ToolStat {
  calls: number;
  originalTokens: number;
  returnedTokens: number;
  ms: number;
}
const session = { started: Date.now(), calls: 0, originalTokens: 0, returnedTokens: 0, byTool: {} as Record<string, ToolStat> };
// Lifetime totals live in stats.json. Several agents may run servers at once, so each
// process adds only its own unsaved delta on flush instead of overwriting the file.
type Totals = { calls: number; originalTokens: number; returnedTokens: number; since: string };
const pending = { calls: 0, originalTokens: 0, returnedTokens: 0 };
let flushTimer: NodeJS.Timeout | undefined;

function statsFile() {
  return join(homeDir(), 'stats.json');
}
function readTotals(): Totals {
  try {
    return JSON.parse(readFileSync(statsFile(), 'utf8'));
  } catch {
    return { calls: 0, originalTokens: 0, returnedTokens: 0, since: new Date().toISOString() };
  }
}

export function record(tool: string, originalTokens: number, returnedTokens: number, ms: number) {
  const t = (session.byTool[tool] ??= { calls: 0, originalTokens: 0, returnedTokens: 0, ms: 0 });
  t.calls++;
  t.originalTokens += originalTokens;
  t.returnedTokens += returnedTokens;
  t.ms += ms;
  session.calls++;
  session.originalTokens += originalTokens;
  session.returnedTokens += returnedTokens;
  pending.calls++;
  pending.originalTokens += originalTokens;
  pending.returnedTokens += returnedTokens;
  if (!flushTimer) {
    flushTimer = setTimeout(flushStats, 2000);
    flushTimer.unref?.();
  }
}

export function flushStats() {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = undefined;
  if (!pending.calls) return;
  try {
    const t = readTotals();
    t.calls += pending.calls;
    t.originalTokens += pending.originalTokens;
    t.returnedTokens += pending.returnedTokens;
    mkdirSync(homeDir(), { recursive: true });
    writeFileSync(statsFile(), JSON.stringify(t));
    pending.calls = pending.originalTokens = pending.returnedTokens = 0;
  } catch {
    /* keep pending for next time */
  }
}

export function getStats() {
  const t = readTotals();
  t.calls += pending.calls;
  t.originalTokens += pending.originalTokens;
  t.returnedTokens += pending.returnedTokens;
  return { session: { ...session, byTool: { ...session.byTool } }, lifetime: t };
}
