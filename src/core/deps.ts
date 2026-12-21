// Import/dependency analysis by language-aware patterns (fast, no parse needed), with local
// path resolution and an optional reverse lookup of which files import this one.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep, basename } from 'node:path';
import { langFor } from './code.js';
import { listFiles, readText } from './files.js';
import { stripJsonc } from './jsonc.js';

export interface Dep {
  spec: string;
  names?: string;
  line: number;
  local?: string; // repo-relative resolved path
  pkg?: string;
  version?: string;
}

const PATTERNS: Record<string, RegExp[]> = {
  js: [
    /^\s*import\s+(?:type\s+)?([^'";]*?)\s*from\s*['"]([^'"]+)['"]/gm,
    /^\s*export\s+(?:type\s+)?([^'";]*?)\s*from\s*['"]([^'"]+)['"]/gm,
    /^\s*import\s*()['"]([^'"]+)['"]/gm,
    /(?:const|let|var)\s+([\w{}\s,:]+?)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g,
    /()\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
  ],
  python: [/^\s*from\s+([.\w]+)\s+import\s+([^\n#]+)/gm, /^\s*import\s+([\w., ]+)()/gm],
  go: [/^\s*import\s+(?:\w+\s+)?"([^"]+)"()/gm, /^\s+(?:\w+\s+)?"([^"]+)"()$/gm],
  rust: [/^\s*(?:pub\s+)?use\s+([^;]+);()/gm, /^\s*(?:pub\s+)?mod\s+(\w+)\s*;()/gm],
  java: [/^\s*import\s+(?:static\s+)?([\w.*]+)\s*;()/gm],
  c_sharp: [/^\s*using\s+(?:static\s+)?([\w.]+)\s*;()/gm],
  ruby: [/^\s*require(?:_relative)?\s*\(?\s*['"]([^'"]+)['"]()/gm],
  php: [/^\s*use\s+([\w\\]+)(?:\s+as\s+\w+)?\s*;()/gm, /(?:require|include)(?:_once)?\s*\(?\s*['"]([^'"]+)['"]()/gm],
  c: [/^\s*#\s*include\s*[<"]([^>"]+)[>"]()/gm],
};

function family(lang: string | undefined): string | undefined {
  if (!lang) return;
  if (['typescript', 'tsx', 'javascript'].includes(lang)) return 'js';
  if (lang === 'cpp') return 'c';
  return lang;
}

function lineOf(src: string, idx: number) {
  let n = 1;
  for (let i = 0; i < idx; i++) if (src.charCodeAt(i) === 10) n++;
  return n;
}

export function parseImports(path: string, src: string): Dep[] {
  const fam = family(langFor(path));
  if (!fam) return [];
  const out: Dep[] = [];
  const seen = new Set<string>();
  for (const re of PATTERNS[fam] ?? []) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      let spec: string;
      let names: string | undefined;
      if (fam === 'js') {
        spec = m[2];
        names = m[1]?.replace(/\s+/g, ' ').trim() || undefined;
      } else if (fam === 'python') {
        spec = m[1].trim();
        names = m[2]?.trim() || undefined;
      } else spec = m[1].trim();
      if (fam === 'go' && re === PATTERNS.go[1]) {
        // only inside an import ( ... ) block
        const before = src.lastIndexOf('import (', m.index);
        const close = src.lastIndexOf(')', m.index);
        if (before < 0 || close > before) continue;
      }
      if (fam === 'python' && !m[2]) {
        for (const s of spec.split(',')) {
          const t = s.trim().split(/\s+as\s+/)[0];
          if (t && !seen.has(t)) {
            seen.add(t);
            out.push({ spec: t, line: lineOf(src, m.index) });
          }
        }
        continue;
      }
      if (seen.has(spec)) continue;
      seen.add(spec);
      out.push({ spec, names, line: lineOf(src, m.index) });
    }
  }
  return out.sort((a, b) => a.line - b.line);
}

const JS_EXT = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.d.ts', '/index.ts', '/index.tsx', '/index.js', '/index.mjs'];

function tryFile(abs: string, exts: string[]): string | undefined {
  for (const e of exts) {
    const p = abs + e;
    try {
      if (statSync(p).isFile()) return p;
    } catch {
      /* next */
    }
  }
  // TS ESM style: './x.js' that is really './x.ts'
  if (/\.(m|c)?js$/.test(abs)) return tryFile(abs.replace(/\.(m|c)?js$/, ''), ['.ts', '.tsx', '.mts', '.cts']);
  return undefined;
}

function tsAliases(root: string): [string, string][] {
  for (const f of ['tsconfig.json', 'jsconfig.json']) {
    try {
      const raw = stripJsonc(readFileSync(join(root, f), 'utf8'));
      const j = JSON.parse(raw);
      const base = j.compilerOptions?.baseUrl ?? '.';
      const paths = j.compilerOptions?.paths ?? {};
      return Object.entries(paths).map(([k, v]) => [k.replace(/\*$/, ''), join(root, base, String((v as string[])[0]).replace(/\*$/, ''))]);
    } catch {
      /* next */
    }
  }
  return [];
}

function findPkgJson(from: string, root: string): Record<string, string> {
  let d = from;
  const all: Record<string, string> = {};
  while (d.startsWith(root)) {
    try {
      const j = JSON.parse(readFileSync(join(d, 'package.json'), 'utf8'));
      Object.assign(all, j.peerDependencies, j.devDependencies, j.dependencies);
    } catch {
      /* none here */
    }
    const up = dirname(d);
    if (up === d) break;
    d = up;
  }
  return all;
}

export function resolveDeps(absPath: string, root: string, deps: Dep[]): Dep[] {
  const fam = family(langFor(absPath));
  const dir = dirname(absPath);
  const aliases = fam === 'js' ? tsAliases(root) : [];
  const pkgs = fam === 'js' ? findPkgJson(dir, root) : {};
  const rel = (p: string) => relative(root, p).split(sep).join('/');
  for (const d of deps) {
    let hit: string | undefined;
    if (fam === 'js') {
      if (d.spec.startsWith('.')) hit = tryFile(resolve(dir, d.spec), JS_EXT);
      else {
        const al = aliases.find(([k]) => d.spec.startsWith(k));
        if (al) hit = tryFile(join(al[1], d.spec.slice(al[0].length)), JS_EXT);
        if (!hit && d.spec.startsWith('node:')) d.pkg = d.spec;
        if (!hit && !d.pkg) {
          const name = d.spec.startsWith('@') ? d.spec.split('/').slice(0, 2).join('/') : d.spec.split('/')[0];
          d.pkg = name;
          d.version = pkgs[name];
        }
      }
    } else if (fam === 'python') {
      const dots = /^\.+/.exec(d.spec)?.[0].length ?? 0;
      const base = dots ? resolve(dir, ...Array(dots - 1).fill('..')) : root;
      const p = join(base, d.spec.slice(dots).split('.').join(sep));
      hit = tryFile(p, ['.py', sep + '__init__.py']) ?? (dots ? undefined : tryFile(join(dir, d.spec.split('.').join(sep)), ['.py', sep + '__init__.py']));
      if (!hit && !dots) d.pkg = d.spec.split('.')[0];
    } else if (fam === 'ruby' || fam === 'php' || fam === 'c') {
      hit = tryFile(resolve(dir, d.spec), ['', '.rb', '.php', '.h', '.hpp']);
      if (!hit) d.pkg = d.spec;
    } else if (fam === 'rust' && /^\w+$/.test(d.spec)) {
      hit = tryFile(join(dir, d.spec), ['.rs', sep + 'mod.rs']);
    } else d.pkg = d.spec;
    if (hit) d.local = rel(hit);
  }
  return deps;
}

/** Files in the repo whose imports resolve to `absPath`. */
export function findDependents(absPath: string, root: string, limit = 40): string[] {
  const base = basename(absPath).replace(/\.[^.]+$/, '');
  const stem = base === 'index' || base === '__init__' || base === 'mod' ? basename(dirname(absPath)) : base;
  const target = relative(root, absPath).split(sep).join('/');
  const out: string[] = [];
  for (const f of listFiles(root)) {
    if (out.length >= limit) break;
    if (!langFor(f) || f === target) continue;
    const abs = join(root, f);
    const src = readText(abs, 800_000);
    if (!src || !src.includes(stem)) continue;
    const deps = resolveDeps(abs, root, parseImports(f, src).filter((d) => d.spec.includes(stem)));
    if (deps.some((d) => d.local === target)) out.push(f);
  }
  return out;
}

export function renderDeps(path: string, deps: Dep[], dependents?: string[], exportsLine?: string): string {
  const local = deps.filter((d) => d.local);
  const pk = deps.filter((d) => !d.local);
  const lines = [`deps of ${path}: ${local.length} local, ${pk.length} external`];
  if (exportsLine) lines.push(exportsLine);
  if (local.length) {
    lines.push('local:');
    for (const d of local) lines.push(`  ${d.local}${d.names ? `  ← ${d.names.slice(0, 120)}` : ''}`);
  }
  if (pk.length) {
    lines.push('external:');
    for (const d of pk) lines.push(`  ${d.pkg ?? d.spec}${d.version ? '@' + d.version : ''}${d.pkg && d.spec !== d.pkg ? ` (${d.spec})` : ''}${d.names ? `  ← ${d.names.slice(0, 100)}` : ''}`);
  }
  if (dependents) lines.push(dependents.length ? `imported by (${dependents.length}):\n` + dependents.map((d) => '  ' + d).join('\n') : 'imported by: no files found');
  return lines.join('\n');
}

export { existsSync, extname };
