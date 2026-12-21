// The live demo on the website runs the same folding code as the npm package.
import { compressLogs } from '../../src/core/logs.js';
import { compressJson } from '../../src/core/json.js';
import { compressHtml } from '../../src/core/html.js';
import { countTokens } from './tokens-lite.js';

export function fold(kind: string, text: string, maxTokens: number): string {
  const ref = 'fc_3f9a1c2b7d4e';
  if (kind === 'json') return compressJson(text, { maxTokens, ref });
  if (kind === 'html') return compressHtml(text, { maxTokens, ref });
  return compressLogs(text, { maxTokens, ref });
}
export function guess(text: string): string {
  const t = text.trimStart();
  if (t.startsWith('{') || t.startsWith('[')) return 'json';
  if (/^<(!doctype|html|head|body|div)/i.test(t)) return 'html';
  return 'logs';
}
export { countTokens };
