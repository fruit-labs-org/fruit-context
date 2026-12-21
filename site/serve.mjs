#!/usr/bin/env node
// Tiny static server for site/dist (built-ins only). Mirrors the host: /x/ -> x/index.html, /x -> x.html or redirect to /x/, 404.html.
//   node site/serve.mjs [--port 4321] [--dir site/dist]
// With no free port given it tries 4321 and counts up. Ctrl+C to stop.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const DIR = path.resolve(arg('--dir', path.join(HERE, 'dist')));
let port = Number(arg("--port", process.env.PORT || 4340));
const host = arg('--host', '127.0.0.1');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.sh': 'text/plain; charset=utf-8', '.py': 'text/plain; charset=utf-8', '.yml': 'text/plain; charset=utf-8', '.yaml': 'text/plain; charset=utf-8',
};

if (!fs.existsSync(DIR)) { console.error(`No ${DIR}. Run: node site/build.mjs`); process.exit(1); }

function resolve(urlPath) {
  let p;
  try { p = decodeURIComponent(urlPath.split('?')[0]); } catch { return null; }
  const full = path.join(DIR, path.normalize(p));
  if (!full.startsWith(DIR)) return null; // no path traversal
  if (fs.existsSync(full) && fs.statSync(full).isFile()) return { file: full };
  if (fs.existsSync(path.join(full, 'index.html'))) return p.endsWith('/') ? { file: path.join(full, 'index.html') } : { redirect: `${p}/` };
  if (fs.existsSync(`${full}.html`)) return { file: `${full}.html` };
  return null;
}

const server = http.createServer((req, res) => {
  const r = resolve(req.url);
  if (r?.redirect) { res.writeHead(301, { Location: r.redirect + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '') }); return res.end(); }
  const file = r?.file || path.join(DIR, '404.html');
  const status = r ? 200 : 404;
  res.writeHead(status, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
});

function listen() {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && !args.includes('--port')) { port++; listen(); }
    else { console.error(err.message); process.exit(1); }
  });
  server.listen(port, host, () => console.log(`Serving ${path.relative(process.cwd(), DIR) || DIR} at http://${host}:${port}/`));
}
listen();
