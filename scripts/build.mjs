// Bundles the CLI and server into dist/cli.js and copies the WASM parsers next to it.
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync, chmodSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
export const GRAMMARS = ['typescript', 'tsx', 'javascript', 'python', 'go', 'rust', 'java', 'c_sharp', 'ruby', 'php', 'c', 'cpp'];

rmSync(join(root, 'dist'), { recursive: true, force: true });
mkdirSync(join(root, 'dist/wasm'), { recursive: true });

await build({
  entryPoints: [join(root, 'src/cli/main.ts')],
  outfile: join(root, 'dist/cli.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  minify: true,
  legalComments: 'none',
  sourcemap: false,
  define: { __VERSION__: JSON.stringify(pkg.version) },
  banner: {
    js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module';const require = __cr(import.meta.url);",
  },
  logLevel: 'warning',
});
chmodSync(join(root, 'dist/cli.js'), 0o755);

cpSync(join(root, 'node_modules/web-tree-sitter/tree-sitter.wasm'), join(root, 'dist/wasm/tree-sitter.wasm'));
for (const g of GRAMMARS) {
  cpSync(join(root, `node_modules/tree-sitter-wasms/out/tree-sitter-${g}.wasm`), join(root, `dist/wasm/tree-sitter-${g}.wasm`));
}
console.log('built dist/cli.js', pkg.version);
