import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';

/** Starts Linkspan on a free port with an empty data folder. */
export async function start({ env = {}, fetch } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'linkspan-'));
  const logs = [];
  const server = await createServer({ env, dataDir: dir, log: (x) => logs.push(String(x)), fetch });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dash = async (method, route, body) => {
    const res = await globalThis.fetch(base + route, { method, headers: { 'Content-Type': 'application/json', 'X-Linkspan': '1' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json() };
  };
  const api = (key) => async (method, route, body) => {
    const res = await globalThis.fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json(), headers: res.headers };
  };
  const soap = async (text) => (await globalThis.fetch(`${base}/qbwc`, { method: 'POST', headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '"http://developer.intuit.com/x"' }, body: text })).text();
  const stop = () => new Promise((r) => { server.close(r); fs.rmSync(dir, { recursive: true, force: true }); });
  return { server, base, dash, api, soap, stop, logs, dir };
}
