// Browser stand-in for src/core/tokens.ts: the demo estimates tokens instead of shipping the
// 2 MB tokenizer. Same exports, so the real engine code runs unchanged.
export function countTokens(text: string): number {
  if (!text) return 0;
  // words, numbers and punctuation runs, roughly how BPE tokenizers split English, code and logs
  const pieces = text.match(/[A-Za-z]+|\d{1,3}|[^\sA-Za-z\d]|\s+/g);
  return Math.round((pieces?.length ?? 0) * 0.72);
}
export const roughTokens = countTokens;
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
