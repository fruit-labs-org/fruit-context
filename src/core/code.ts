// Code intelligence with tree-sitter (WASM, so it runs on every OS with no native build).
// Builds a symbol outline per file, extracts functions by name, and lists imports.
import { Parser, Language, type Node } from 'web-tree-sitter';
import { existsSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash } from './store.js';

export const EXT_LANG: Record<string, string> = {
  '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascript',
  '.py': 'python', '.pyi': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.cs': 'c_sharp',
  '.rb': 'ruby',
  '.php': 'php',
  '.c': 'c', '.h': 'c',
  '.cc': 'cpp', '.cpp': 'cpp', '.cxx': 'cpp', '.hpp': 'cpp', '.hh': 'cpp', '.hxx': 'cpp',
};

export function langFor(path: string): string | undefined {
  return EXT_LANG[extname(path).toLowerCase()];
}

function wasmDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const cands = [join(here, 'wasm'), join(here, '..', 'dist', 'wasm'), join(here, '..', '..', 'dist', 'wasm')];
  for (const c of cands) if (existsSync(join(c, 'tree-sitter.wasm'))) return c;
  // development: straight from node_modules
  const nm = [join(here, '..', '..', 'node_modules'), join(process.cwd(), 'node_modules')].find((p) => existsSync(join(p, 'web-tree-sitter')));
  return nm ? 'node_modules:' + nm : cands[0];
}

let initP: Promise<void> | undefined;
const langs = new Map<string, Promise<Language>>();
let dir: string | undefined;

function wasmPath(file: string): string {
  dir ??= wasmDir();
  if (dir.startsWith('node_modules:')) {
    const nm = dir.slice('node_modules:'.length);
    return file === 'tree-sitter.wasm' ? join(nm, 'web-tree-sitter', file) : join(nm, 'tree-sitter-wasms', 'out', file);
  }
  return join(dir, file);
}

async function getParser(lang: string): Promise<Parser> {
  initP ??= Parser.init({ locateFile: () => wasmPath('tree-sitter.wasm') } as never);
  await initP;
  let l = langs.get(lang);
  if (!l) {
    l = Language.load(wasmPath(`tree-sitter-${lang}.wasm`));
    langs.set(lang, l);
  }
  const p = new Parser();
  p.setLanguage(await l);
  return p;
}

export interface Sym {
  name: string;
  kind: string;
  start: number; // 1-based line
  end: number;
  signature: string;
  exported: boolean;
  children: Sym[];
  parent?: string;
}

const KIND: Record<string, string> = {
  class_declaration: 'class', abstract_class_declaration: 'class', class_definition: 'class', class: 'class', class_specifier: 'class',
  struct_specifier: 'struct', enum_specifier: 'enum', union_specifier: 'union',
  interface_declaration: 'interface', enum_declaration: 'enum', type_alias_declaration: 'type',
  function_declaration: 'function', generator_function_declaration: 'function', function_definition: 'function', function_item: 'function',
  method_definition: 'method', method_declaration: 'method', method: 'method', singleton_method: 'method', constructor_declaration: 'constructor',
  struct_item: 'struct', enum_item: 'enum', trait_item: 'trait', impl_item: 'impl', mod_item: 'module', type_item: 'type', macro_definition: 'macro', union_item: 'union',
  type_spec: 'type', module: 'module', namespace_declaration: 'namespace', file_scoped_namespace_declaration: 'namespace', namespace_definition: 'namespace',
  record_declaration: 'record', struct_declaration: 'struct', trait_declaration: 'trait', annotation_type_declaration: 'interface',
  abstract_method_signature: 'method', method_signature: 'method', property_signature: 'field',
};
const CONTAINER = new Set(['class', 'struct', 'interface', 'trait', 'impl', 'module', 'namespace', 'record', 'enum']);
const FN_VALUE = new Set(['arrow_function', 'function_expression', 'function', 'generator_function', 'class']);

function nameOf(n: Node): string | undefined {
  const f = n.childForFieldName('name');
  if (f) return f.text;
  if (n.type === 'impl_item') {
    const t = n.childForFieldName('type')?.text;
    const tr = n.childForFieldName('trait')?.text;
    return tr ? `${tr} for ${t}` : t;
  }
  // C/C++: dig through declarators
  let d = n.childForFieldName('declarator');
  while (d) {
    if (/identifier$|^destructor_name$|^operator_name$/.test(d.type)) return d.text;
    d = d.childForFieldName('declarator') ?? d.namedChildren.find((c) => !!c && /identifier$/.test(c.type)) ?? null;
  }
  return undefined;
}

function signatureOf(n: Node, src: string): string {
  const body = n.childForFieldName('body') ?? n.childForFieldName('value');
  let end = body && body.startIndex > n.startIndex ? body.startIndex : n.endIndex;
  const nl = src.indexOf('\n', n.startIndex);
  if (!body && nl > 0 && nl < end) end = nl;
  let s = src.slice(n.startIndex, end).replace(/\s+/g, ' ').trim();
  if (s.length > 180) s = s.slice(0, 180) + '…';
  return s.replace(/\s*[{:=]?\s*$/, '').replace(/ =>$/, '') || n.type;
}

function collect(node: Node, src: string, out: Sym[], parent: Sym | undefined, exported: boolean, depth: number) {
  for (const c of node.namedChildren) {
    if (!c) continue;
    let kind = KIND[c.type];
    let target = c;
    let name: string | undefined;
    const isExport = exported || c.type === 'export_statement' || /^(pub|public|export)\b/.test(c.text.slice(0, 12));
    if (c.type === 'decorated_definition') {
      const def = c.childForFieldName('definition');
      if (def) {
        kind = KIND[def.type];
        name = nameOf(def);
        target = def;
      }
    } else if (c.type === 'lexical_declaration' || c.type === 'variable_declaration') {
      for (const d of c.namedChildren) {
        const v = d?.childForFieldName('value');
        const nm = d?.childForFieldName('name')?.text;
        if (!d || !nm) continue;
        const start = c.startPosition.row + 1;
        if (v && FN_VALUE.has(v.type)) {
          const sym: Sym = { name: nm, kind: v.type === 'class' ? 'class' : 'function', start, end: c.endPosition.row + 1, signature: signatureOf(c, src).slice(0, 180), exported: isExport, children: [], parent: parent?.name };
          (parent ? parent.children : out).push(sym);
          if (sym.end - sym.start > 60 && depth < 4) collect(v.childForFieldName('body') ?? v, src, out, sym, false, depth + 1);
        } else if (!parent && depth < 3) {
          // top-level constants: show the first line so the agent knows they exist
          const first = src.slice(c.startIndex, Math.min(c.endIndex, src.indexOf('\n', c.startIndex) >>> 0)).trim();
          out.push({ name: nm, kind: 'const', start, end: c.endPosition.row + 1, signature: first.length > 120 ? first.slice(0, 120) + '…' : first, exported: isExport, children: [] });
        }
      }
      continue;
    } else if (c.type === 'public_field_definition' || c.type === 'field_definition') {
      const v = c.childForFieldName('value');
      if (v && FN_VALUE.has(v.type)) {
        kind = 'method';
        name = (c.childForFieldName('name') ?? c.childForFieldName('property'))?.text;
      }
    }
    if (kind && kind !== 'field') {
      name ??= nameOf(target);
      if (name) {
        const start = c.startPosition.row + 1;
        const sym: Sym = { name, kind, start, end: c.endPosition.row + 1, signature: signatureOf(target, src), exported: isExport, children: [], parent: parent?.name };
        (parent ? parent.children : out).push(sym);
        if ((CONTAINER.has(kind) || sym.end - sym.start > 60) && depth < 4) {
          const body = target.childForFieldName('body') ?? target;
          collect(body, src, out, sym, false, depth + 1);
        }
        continue;
      }
    }
    // descend through wrappers (export statements, namespaces without names, blocks at top level, templates)
    if (depth < 6 && !/^(function|method|arrow|statement_block|block|compound_statement)/.test(c.type)) {
      collect(c, src, out, parent, isExport && c.type === 'export_statement', depth + 1);
    }
  }
}

const outlineCache = new Map<string, Sym[]>();

/** Symbol outline for a source file, or undefined if the language is not supported. */
export async function outline(path: string, src: string): Promise<Sym[] | undefined> {
  const lang = langFor(path);
  if (!lang) return undefined;
  const key = lang + ':' + hash(src);
  const hit = outlineCache.get(key);
  if (hit) return hit;
  const p = await getParser(lang);
  const tree = p.parse(src);
  p.delete();
  if (!tree) return undefined;
  const syms: Sym[] = [];
  collect(tree.rootNode, src, syms, undefined, false, 0);
  tree.delete();
  if (outlineCache.size > 300) outlineCache.clear();
  outlineCache.set(key, syms);
  return syms;
}

export function flatten(syms: Sym[]): Sym[] {
  const out: Sym[] = [];
  const walk = (s: Sym[]) => {
    for (const x of s) {
      out.push(x);
      walk(x.children);
    }
  };
  walk(syms);
  return out;
}

export function renderOutline(syms: Sym[], marks?: Set<Sym>): string {
  const lines: string[] = [];
  const walk = (s: Sym[], ind: string) => {
    for (const x of s) {
      lines.push(`${ind}L${x.start}-${x.end} ${marks?.has(x) ? '✓ ' : ''}${x.signature}`);
      walk(x.children, ind + '  ');
    }
  };
  walk(syms, '');
  return lines.join('\n');
}

/** Innermost symbol that contains a 1-based line. */
export function symbolAt(syms: Sym[], line: number): Sym | undefined {
  let best: Sym | undefined;
  for (const s of flatten(syms)) if (s.start <= line && s.end >= line && (!best || s.end - s.start <= best.end - best.start)) best = s;
  return best;
}

/** Leading comments, doc blocks and decorators directly above a line (1-based). */
export function leadingStart(lines: string[], start: number): number {
  let i = start - 2;
  let inBlock = false;
  while (i >= 0) {
    const t = lines[i].trim();
    if (inBlock) {
      if (t.startsWith('/*')) inBlock = false;
      i--;
      continue;
    }
    if (t.endsWith('*/') && !t.startsWith('/*')) {
      inBlock = true;
      i--;
      continue;
    }
    if (/^(\/\/|\/\*|\*|#(?!include|define|if|import)|@|--|;;|\[)/.test(t) && t !== '') i--;
    else break;
  }
  return i + 2;
}

export interface Extracted {
  sym: Sym;
  from: number;
  code: string;
}

/** Find symbols by name: "name", "Class.method", or "Class::method". */
export async function extractSymbol(path: string, src: string, query: string): Promise<{ found: Extracted[]; suggestions: string[] } | undefined> {
  const syms = await outline(path, src);
  if (!syms) return undefined;
  const all = flatten(syms);
  const parts = query.split(/\.|::|#/).filter(Boolean);
  const leaf = parts[parts.length - 1];
  const owner = parts.length > 1 ? parts[parts.length - 2] : undefined;
  let hits = all.filter((s) => s.name === leaf && (!owner || s.parent === owner || s.name === query));
  if (!hits.length) hits = all.filter((s) => s.name.toLowerCase() === leaf.toLowerCase());
  const lines = src.split('\n');
  const found = hits.slice(0, 6).map((sym) => {
    const from = leadingStart(lines, sym.start);
    return { sym, from, code: lines.slice(from - 1, sym.end).join('\n') };
  });
  let suggestions: string[] = [];
  if (!found.length) {
    const q = leaf.toLowerCase();
    suggestions = all
      .map((s) => ({ s, d: s.name.toLowerCase().includes(q) || q.includes(s.name.toLowerCase()) ? 0 : lev(s.name.toLowerCase(), q) }))
      .filter((x) => x.d <= Math.max(2, q.length / 3))
      .sort((a, b) => a.d - b.d)
      .slice(0, 8)
      .map((x) => (x.s.parent ? `${x.s.parent}.${x.s.name}` : x.s.name) + ` (L${x.s.start})`);
  }
  return { found, suggestions };
}

function lev(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 6) return 99;
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return dp[b.length];
}
