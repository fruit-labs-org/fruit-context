// Starts a server command exactly like an MCP client (no shell), does initialize + tools/list +
// one call over raw JSON-RPC, and prints timings. Usage: node handshake.mjs <command> [args...]
import { spawn } from 'node:child_process';
const [cmd, ...args] = process.argv.slice(2);
const t0 = Date.now();
const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
let buf = '';
const waiters = new Map();
p.stdout.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    try {
      const m = JSON.parse(line);
      waiters.get(m.id)?.(m);
    } catch {
      console.log('non-JSON on stdout (breaks MCP):', line.slice(0, 200));
      process.exitCode = 1;
    }
  }
});
let err = '';
p.stderr.on('data', (d) => (err += d));
let id = 0;
const rpc = (method, params) =>
  new Promise((res, rej) => {
    const n = ++id;
    const t = setTimeout(() => rej(new Error(`timeout on ${method}; stderr: ${err.slice(0, 500)}`)), 60000);
    waiters.set(n, (m) => (clearTimeout(t), res(m)));
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
  });
try {
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'handshake', version: '1' } });
  const tInit = Date.now() - t0;
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const list = await rpc('tools/list', {});
  const t1 = Date.now();
  const call = await rpc('tools/call', { name: 'compress_logs', arguments: { text: Array(2000).fill('ERROR timeout').join('\n') } });
  console.log(JSON.stringify({ server: init.result?.serverInfo, startupMs: tInit, tools: list.result?.tools?.length, callMs: Date.now() - t1, callOk: /×2000/.test(call.result?.content?.[0]?.text ?? '') }));
} catch (e) {
  console.log('FAILED', e.message);
  process.exitCode = 1;
}
p.kill();
process.exit();
