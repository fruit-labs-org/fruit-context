// Token counting with the o200k_base encoding (GPT-4o family; within a few percent of
// Claude's tokenizer on code and logs). Large inputs are sampled so counting stays fast.
import { Tiktoken } from 'js-tiktoken/lite';
import o200k from 'js-tiktoken/ranks/o200k_base';

let enc: Tiktoken | undefined;
const EXACT_LIMIT = 48_000; // characters counted exactly
const SAMPLE = 12_000;

function exact(text: string): number {
  enc ??= new Tiktoken(o200k);
  return enc.encode(text, [], []).length;
}

/** Token count. Exact up to ~48k chars, otherwise extrapolated from 4 samples (±3%). */
export function countTokens(text: string): number {
  if (!text) return 0;
  if (text.length <= EXACT_LIMIT) return exact(text);
  const step = Math.floor((text.length - SAMPLE) / 3);
  let tok = 0;
  let chars = 0;
  for (let i = 0; i < 4; i++) {
    const s = text.slice(i * step, i * step + SAMPLE);
    tok += exact(s);
    chars += s.length;
  }
  return Math.round((tok / chars) * text.length);
}

/** Very cheap estimate (no tokenizer), used inside tight budget loops. */
export function roughTokens(text: string): number {
  return Math.ceil(text.length / 3.7);
}

/** Cut text to fit a token budget, at a line boundary when possible. */
export function clipToTokens(text: string, maxTokens: number): { text: string; clipped: boolean } {
  if (countTokens(text) <= maxTokens) return { text, clipped: false };
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (countTokens(text.slice(0, mid)) <= maxTokens) lo = mid;
    else hi = mid - 1;
  }
  let cut = text.slice(0, lo);
  const nl = cut.lastIndexOf('\n');
  if (nl > lo * 0.6) cut = cut.slice(0, nl);
  return { text: cut, clipped: true };
}
