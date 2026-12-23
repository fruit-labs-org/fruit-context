// The live demo on the website runs the same folding code as the npm package.
import { compressLogs } from '../../src/core/logs.js';
import { compressJson } from '../../src/core/json.js';
import { compressHtml } from '../../src/core/html.js';
import { countTokens } from './tokens-lite.js';

export function fold(kind: string, text: string, maxTokens: number): string {
  const ref = 'fc_3f9a1c2b7d4e';
  if (kind === 'json') return compressJson(text, { maxTokens, ref });
  if (kind === 'html') return compressHtml(text, { maxTokens, ref });
  // like the compress_logs tool: a short log is returned as it is
  return countTokens(text) <= Math.min(maxTokens, 500) ? text : compressLogs(text, { maxTokens, ref });
}
export function guess(text: string): string {
  const t = text.trimStart();
  const isJson = (s: string) => { try { return typeof JSON.parse(s) === 'object'; } catch { return false; } };
  if (/^[{[]/.test(t)) {
    if (isJson(t) || isJson(t.split('\n', 1)[0])) return 'json'; // JSON, or one record per line
    // broken JSON still counts as JSON (the demo explains the error); "[2026-01-01 10:00] ERROR" is a log
    if (/^(\{\s*("|\}|$)|\[\s*(\[|\{|"))/.test(t)) return 'json';
    return 'logs';
  }
  const h = t.replace(/^(\s*<(\?xml[^>]*|!--[\s\S]*?--)>)+\s*/i, '');
  if (/^<(!doctype|html|head|body)\b/i.test(h) || (/^<[a-z][a-z0-9-]*[\s>/]/i.test(h) && /<\/[a-z][a-z0-9-]*\s*>/i.test(h))) return 'html';
  return 'logs';
}
export { countTokens };
