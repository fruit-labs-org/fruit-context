// Decides whether a finished shell command's output should be folded for the agent, and folds
// it. Used by the Claude Code PostToolUse hook. Exact-content commands are never touched.
import { countTokens } from './tokens.js';
import { compressLogs, analyzeLog } from './logs.js';
import { putOriginal, record } from './store.js';

// commands whose output the agent needs byte for byte
const EXACT = /^(cat|less|more|head|tail|sed|awk|nl|bat|jq|yq|xxd|od|hexdump|base64|diff|cmp|echo|printf|type|Get-Content|gc|curl|wget|http|git\s+(show|diff|log|blame|cat-file|format-patch)|gh\s+(pr|issue)\s+(view|diff)|find|ls|tree|rg|grep|git\s+grep|wc)\b/;

export const MIN_CHARS = 8000;

function lastSegment(command: string): string {
  const segs = command.split(/\|(?!\|)|&&|;/).map((s) => s.trim()).filter(Boolean);
  return (segs[segs.length - 1] ?? '').replace(/^(sudo|time|env\s+\S+=\S+|\w+=\S+)\s+/, '');
}

export function foldCommandOutput(command: string, stdout: string, stderr: string, maxTokens = 2500): string | undefined {
  const out = stderr ? stdout + (stdout && !stdout.endsWith('\n') ? '\n' : '') + stderr : stdout;
  if (out.length < MIN_CHARS) return;
  if (/fruit-context|FC_RAW=1/.test(command)) return;
  if (EXACT.test(lastSegment(command))) return;
  const before = countTokens(out);
  if (before < 2000) return;
  // only fold real repetition: if most lines are distinct, cutting them would just lose data
  const a = analyzeLog(out);
  const lines = out.split('\n').filter((l) => l.trim()).length;
  if (a.groups.length > lines * 0.5) return;
  const ref = putOriginal(out, '$ ' + command);
  const folded = compressLogs(out, { maxTokens, ref });
  const after = countTokens(folded);
  if (after > before * 0.6) return; // not repetitive enough to be worth it
  record('claude_bash_hook', before, after, 0);
  return `[fruit-context folded this output: ${before.toLocaleString('en')} → ${after.toLocaleString('en')} tokens. Exact text: npx fruit-context original ${ref} --lines A-B (or read_original). Prefix a command with FC_RAW=1 to skip folding.]\n${folded}`;
}
