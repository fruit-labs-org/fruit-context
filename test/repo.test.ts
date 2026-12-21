import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { searchCode } from '../src/core/search.js';
import { searchDocs, searchBrain } from '../src/core/docs.js';
import { analyzeGitDiff } from '../src/core/diff.js';
import { parseImports, resolveDeps, findDependents } from '../src/core/deps.js';
import { listFiles } from '../src/core/files.js';
import { putOriginal, getOriginal } from '../src/core/store.js';

let root: string;
const w = (p: string, s: string) => {
  mkdirSync(join(root, p, '..'), { recursive: true });
  writeFileSync(join(root, p), s);
};
const git = (...a: string[]) => execFileSync('git', a, { cwd: root, stdio: 'ignore' });

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'fc-repo-'));
  process.env.FRUIT_CONTEXT_HOME = join(root, '.fc-home');
  w('package.json', JSON.stringify({ dependencies: { zod: '^4.0.0' } }));
  w('tsconfig.json', '{ // comment\n "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } } }');
  w('src/auth/token.ts', 'import { z } from "zod";\nimport { db } from "../db";\nexport function refreshToken(user: string) {\n  return db.get(user);\n}\n');
  w('src/db/index.ts', 'export const db = { get: (k: string) => k };\n');
  w('src/api.ts', 'import { refreshToken } from "@/auth/token";\nexport const handler = () => refreshToken("u");\n');
  w('docs/setup.md', '# Setup\nInstall node.\n## Database\nSet DATABASE_URL to your Postgres connection string.\n## Deploy\nRun deploy.');
  w('node_modules/zod/index.js', 'refreshToken');
  w('.gitignore', 'ignored/\n');
  w('ignored/x.ts', 'refreshToken');
  git('init', '-q');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
});

describe('files and search', () => {
  it('respects .gitignore and skips node_modules', () => {
    const f = listFiles(root);
    expect(f).toContain('src/api.ts');
    expect(f.some((x) => x.startsWith('ignored/') || x.startsWith('node_modules/'))).toBe(false);
  });
  it('finds code with the enclosing symbol', async () => {
    const r = await searchCode(root, 'db.get');
    expect(r.text).toContain('src/auth/token.ts');
    expect(r.text).toContain('[in refreshToken]');
  });
  it('supports globs and regex', async () => {
    expect((await searchCode(root, 'refresh\\w+', { regex: true, glob: 'src/api.ts' })).text).toMatch(/1 files|2 matches in 1 files/);
  });
});

describe('deps', () => {
  it('resolves relative, alias and package imports, and finds dependents', () => {
    const abs = join(root, 'src/auth/token.ts');
    const d = resolveDeps(abs, root, parseImports(abs, 'import { z } from "zod";\nimport { db } from "../db";'));
    expect(d.find((x) => x.spec === '../db')!.local).toBe('src/db/index.ts');
    expect(d.find((x) => x.spec === 'zod')!.version).toBe('^4.0.0');
    expect(findDependents(abs, root)).toEqual(['src/api.ts']);
  });
  it('parses python imports', () => {
    expect(parseImports('a.py', 'import os, sys\nfrom .models import User\n').map((d) => d.spec)).toEqual(['os', 'sys', '.models']);
  });
});

describe('docs and brain', () => {
  it('returns the best section', () => {
    const out = searchDocs(root, 'postgres connection');
    expect(out.split('\n## ')[1]).toContain('Database');
  });
  it('searches a brain folder', () => {
    const b = join(root, 'brain');
    mkdirSync(join(b, 'Memory'), { recursive: true });
    writeFileSync(join(b, 'AGENTS.md'), '# rules');
    writeFileSync(join(b, 'Memory', 'MEMORY.md'), '- [Deploy](deploy.md)');
    writeFileSync(join(b, 'Memory', 'deploy.md'), '---\nname: deploy\ndescription: always run wrangler whoami first\n---\nCheck the account before deploys.');
    const out = searchBrain(b, 'wrangler account');
    expect(out).toContain('always run wrangler whoami first');
    expect(out).not.toContain('name: deploy');
  });
});

describe('git diff', () => {
  it('labels hunks with the function and lists untracked files', async () => {
    w('src/auth/token.ts', 'import { z } from "zod";\nimport { db } from "../db";\nexport function refreshToken(user: string) {\n  const t = db.get(user);\n  return t.trim();\n}\n');
    w('src/new.ts', 'export {}');
    w('package-lock.json', '{"a":1}');
    const r = await analyzeGitDiff(root);
    expect(r.text).toContain('in refreshToken');
    expect(r.text).toContain('? src/new.ts');
    expect(r.text).toContain('+  return t.trim();');
  });
});

describe('store', () => {
  it('round-trips originals from disk', () => {
    const ref = putOriginal('exact\ntext', 'test');
    expect(getOriginal(ref)!.content).toBe('exact\ntext');
    expect(getOriginal('fc_000000000000')).toBeUndefined();
  });
});
