// Code search across the project: literal, multi-term or regex, smart-case, ranked by how
// many query terms a file hits. Each hit shows the enclosing function or class.
import { join } from 'node:path';
import { listFiles, readText, isNoise } from './files.js';
import { langFor, outline, symbolAt } from './code.js';
import { roughTokens as countTokens } from './tokens.js';

export interface SearchOptions {
  regex?: boolean;
  glob?: string;
  caseSensitive?: boolean;
  maxTokens?: number;
  perFile?: number;
}

export function globToRe(glob: string): RegExp {
  const parts = glob.split(',').map((g) => {
    let g2 = g.trim();
    if (!g2.includes('/')) g2 = '**/' + g2;
    const re = g2
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*\//g, '\u0000')
      .replace(/\*\*/g, '.*')
      .replace(/\*/g, '[^/]*')
      .replace(/\?/g, '[^/]')
      .replace(/\u0000/g, '(?:.*/)?');
    return re;
  });
  return new RegExp(`^(?:${parts.join('|')})$`);
}

interface Hit {
  line: number;
  text: string;
  score: number;
}
interface FileHit {
  path: string;
  hits: Hit[];
  terms: number;
  score: number;
}

export async function searchCode(root: string, query: string, opts: SearchOptions = {}): Promise<{ text: string; scannedTokens: number; files: number }> {
  const maxTokens = opts.maxTokens ?? 1500;
  const perFile = opts.perFile ?? 4;
  const smartCase = opts.caseSensitive ?? /[A-Z]/.test(query);
  const flags = smartCase ? '' : 'i';
  let tests: RegExp[];
  if (opts.regex) tests = [new RegExp(query, flags)];
  else {
    const terms = query.trim().split(/\s+/).filter(Boolean);
    tests = terms.map((t) => new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags));
    if (terms.length > 1) tests.unshift(new RegExp(query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), flags));
  }
  const multi = tests.length > 1;
  const glob = opts.glob ? globToRe(opts.glob) : undefined;
  let files = listFiles(root);
  if (glob) files = files.filter((f) => glob.test(f));
  else files = files.filter((f) => !isNoise(f));

  const pathHits = files.filter((f) => tests.some((t) => t.test(f.split('/').pop()!))).slice(0, 10);
  const results: FileHit[] = [];
  let note = '';
  let scanned = 0;
  for (const f of files) {
    const src = readText(join(root, f), 1_500_000);
    if (!src) continue;
    scanned += src.length;
    if (!tests.some((t) => t.test(src))) continue;
    const lines = src.split('\n');
    const hits: Hit[] = [];
    const termSeen = new Set<number>();
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.length > 2000) continue; // minified
      let s = 0;
      tests.forEach((t, k) => {
        if (t.test(l)) {
          s += multi && k === 0 ? 5 : 1;
          termSeen.add(k);
        }
      });
      if (s) hits.push({ line: i + 1, text: l.trim(), score: s });
    }
    if (!hits.length) continue;
    const defBonus = hits.some((h) => /\b(function|class|def|fn|func|interface|type|const|let|var|struct|enum|impl|public|private|export)\b/.test(h.text) && tests.some((t) => t.test(h.text))) ? 2 : 0;
    results.push({ path: f, hits, terms: termSeen.size, score: termSeen.size * 10 + Math.min(hits.length, 20) + defBonus * 3 - (/(^|\/)(test|tests|__tests__|spec)\/|\.(test|spec)\./.test(f) ? 3 : 0) });
  }
  // several words: if some lines contain all of them, keep only those lines
  const nTerms = multi ? tests.length - 1 : 1;
  if (multi && !opts.regex) {
    const full = (h: Hit) => h.score >= nTerms;
    if (results.some((r) => r.hits.some(full))) {
      for (const r of results) {
        const all = r.hits.filter(full);
        r.score = all.length ? 100 + Math.min(all.length, 20) * 2 + r.score : r.score;
        r.hits = all.length ? all : r.hits;
      }
      const withAll = results.filter((r) => r.score >= 100);
      const partial = results.length - withAll.length;
      results.length = 0;
      results.push(...withAll);
      if (partial) note = `${partial} more files contain only some of the words`;
    }
  }
  results.sort((a, b) => b.score - a.score);
  const total = results.reduce((n, r) => n + r.hits.length, 0);
  const head = `search "${query}"${opts.glob ? ` in ${opts.glob}` : ''}: ${total} matches in ${results.length} files (${files.length} files scanned)`;
  const out: string[] = [head];
  if (pathHits.length) out.push('files named like this: ' + pathHits.join(', '));
  let used = countTokens(out.join('\n'));
  let shownFiles = 0;
  for (const r of results) {
    const best = [...r.hits].sort((a, b) => b.score - a.score || a.line - b.line).slice(0, perFile).sort((a, b) => a.line - b.line);
    let syms;
    if (shownFiles < 25 && langFor(r.path)) {
      const src = readText(join(root, r.path), 1_500_000);
      if (src) syms = await outline(r.path, src).catch(() => undefined);
    }
    const block = [`${r.path} (${r.hits.length})`];
    for (const h of best) {
      const s = syms ? symbolAt(syms, h.line) : undefined;
      const t = h.text.length > 220 ? h.text.slice(0, 220) + '…' : h.text;
      block.push(`  ${h.line}: ${t}${s && s.start !== h.line ? `   [in ${s.parent ? s.parent + '.' : ''}${s.name}]` : ''}`);
    }
    if (r.hits.length > best.length) block.push(`  … +${r.hits.length - best.length} more in this file`);
    const bt = countTokens(block.join('\n'));
    if (used + bt > maxTokens) break;
    out.push(block.join('\n'));
    used += bt;
    shownFiles++;
  }
  if (results.length > shownFiles) out.push(`… +${results.length - shownFiles} more files (narrow with glob= or more terms)`);
  if (note) out.push(`(${note})`);
  if (!results.length) out.push('no matches');
  return { text: out.join('\n'), scannedTokens: Math.round(scanned / 3.7), files: results.length };
}
