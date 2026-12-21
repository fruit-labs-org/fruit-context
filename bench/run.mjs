// Bundles bench/bench.ts with esbuild (same as the product build) and runs it.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
const out = 'bench/.bench.mjs';
await build({ entryPoints: ['bench/bench.ts'], outfile: out, bundle: true, platform: 'node', format: 'esm', target: 'node20', packages: 'external', logLevel: 'warning' });
execFileSync(process.execPath, [out], { stdio: 'inherit' });
