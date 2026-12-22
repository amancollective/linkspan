// Runs Linkspan.
//   /qbwc        the service the QuickBooks Web Connector calls
//   /v1/...      the REST API your app calls with an API key
//   /app/        the dashboard: connections, keys, sync status and errors
// Settings:
//   PORT, HOST            where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   LINKSPAN_PASSWORD     your dashboard password (needed when not on your own computer)
//   LINKSPAN_PUBLIC_URL   the https address people reach this server at, for .qwc files
//   LINKSPAN_DATA_DIR     where everything is kept (default ./data)
//   LINKSPAN_TRUST_PROXY  set to 1 behind a proxy such as Render's
//   LINKSPAN_SECRET       signs dashboard sign-ins (made and kept in the data folder if not set)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fileStore, InputError } from './src/store.js';
import { webConnector, qwcFile, wsdl } from './src/qbwc.js';
import { rest, dashboard, dashboardState, jobView } from './src/api.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE, hashPassword, checkPassword, newPassword, newApiKey, hashKey, signWebhook } from './src/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'shared', 'fonts', 'logo.svg', 'favicon.svg', 'index.html', 'docs.css', 'example.png'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export async function createServer({ env = process.env, dataDir, log = console.log, now = () => Date.now(), fetch: doFetch = fetch } = {}) {
  const dir = dataDir ?? env.LINKSPAN_DATA_DIR ?? path.join(here, 'data');
  const store = await fileStore(dir, { now });
  const password = env.LINKSPAN_PASSWORD || '';
  const trustProxy = env.LINKSPAN_TRUST_PROXY === '1';
  const auth = sessions(loadSecret(env, dir), { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const qbwcLimit = limiter({ max: 60, windowMs: 15 * 60e3, now });
  const apiLimit = limiter({ max: 1200, windowMs: 60e3, now });
  const badKeyLimit = limiter({ max: 30, windowMs: 15 * 60e3, now });

  /* ------------------------------------------------------------ jobs finishing */
  const waiters = new Map();
  async function webhook(job) {
    const url = store.settings.webhookUrl, secret = store.settings.webhookSecret;
    if (!url || !secret) return;
    const body = JSON.stringify({ type: job.status === 'done' ? 'job.done' : 'job.failed', created: new Date(now()).toISOString(), data: jobView(job) });
    for (let i = 0; i < 3; i++) {
      try {
        const res = await doFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'Linkspan/1.0', 'Linkspan-Signature': signWebhook(secret, body, Math.floor(now() / 1000)) }, body, redirect: 'error', signal: AbortSignal.timeout(10000) });
        if (res.ok) return;
        log(`Webhook answered ${res.status} for ${job.id}.`);
      } catch (e) { log(`Webhook failed for ${job.id}: ${e.message}`); }
      await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
    }
  }
  const wc = webConnector(store, {
    checkPassword: (c, p) => checkPassword(p, c.passwordHash),
    onJob: (job) => {
      for (const w of waiters.get(job.id) ?? []) w(job);
      waiters.delete(job.id);
      webhook(job).catch(() => {});
    },
  });
  const waitFor = (job, seconds) => new Promise((resolve) => {
    if (job.status !== 'queued') return resolve(job);
    const t = setTimeout(() => resolve(job), seconds * 1000);
    waiters.set(job.id, [...(waiters.get(job.id) ?? []), (j) => { clearTimeout(t); resolve(j); }]);
  });

  /* ------------------------------------------------------------ HTTP helpers */
  const send = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const sendText = (res, status, type, text, extra = {}) => { res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra }); res.end(text); };
  const redirect = (res, to) => { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }); res.end(); };
  const remoteOf = (req) => (trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress);
  const signedIn = (req) => {
    const ses = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (ses?.who === 'owner' && password && ses.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readBody(req, max) {
    const chunks = [];
    let total = 0;
    for await (const c of req) { total += c.length; if (total > max) throw new InputError('That request is too big.', 413); chunks.push(c); }
    return Buffer.concat(chunks).toString('utf8');
  }
  async function readJson(req, max = 2e6) {
    const t = await readBody(req, max);
    try { return JSON.parse(t || '{}'); } catch { throw new InputError("The request isn't valid JSON."); }
  }
  const baseUrl = (req) => {
    if (env.LINKSPAN_PUBLIC_URL) return env.LINKSPAN_PUBLIC_URL.replace(/\/+$/, '');
    const proto = trustProxy ? String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() : req.socket.encrypted ? 'https' : 'http';
    return `${proto}://${req.headers.host || 'localhost'}`;
  };
  const secrets = { password: newPassword, hashPassword, apiKey: newApiKey, hashKey };
  const apiError = (res, status, message, type) => send(res, status, { error: { message, type } });

  /* ------------------------------------------------------------ the REST API */
  async function v1(req, res, url) {
    const m = String(req.headers.authorization || '').match(/^Bearer\s+(\S+)$/i);
    const ip = remoteOf(req);
    if (!m) return apiError(res, 401, 'Send your API key in an Authorization: Bearer header. Make keys in the Linkspan dashboard.', 'authentication');
    const h = hashKey(m[1]);
    const key = store.keys.find((k) => sameText(k.hash, h));
    if (!key) { if (!badKeyLimit.take(ip)) return apiError(res, 429, 'Too many wrong keys. Wait 15 minutes.', 'rate_limit'); return apiError(res, 401, 'That API key isn\'t right, or it was removed.', 'authentication'); }
    if (!apiLimit.take(key.id)) return apiError(res, 429, 'That\'s more than 1,200 requests a minute for one key. Slow down a little.', 'rate_limit');
    if (!key.lastUsedAt || now() - Date.parse(key.lastUsedAt) > 60e3) { key.lastUsedAt = new Date(now()).toISOString(); store.saveConfig(); }
    const query = Object.fromEntries(url.searchParams);
    const body = req.method === 'POST' || req.method === 'PATCH' ? await readJson(req, 4e6) : null;
    const r = rest(store, req.method, url.pathname.replace(/\/+$/, ''), query, body, req.headers);
    if (!r) return apiError(res, 404, 'There\'s nothing at that address. See the API reference in docs/api.md.', 'not_found');
    const wait = Math.max(0, Math.min(60, Number(query.wait) || 0));
    if (r.job && wait) {
      const j = await waitFor(r.job, wait);
      return send(res, j.status === 'queued' ? 202 : j.status === 'done' ? 200 : 422, jobView(j));
    }
    return send(res, r.status, r.data, r.status === 202 ? { Location: `/v1/jobs/${r.data.id}` } : {});
  }

  /* ------------------------------------------------------------ the dashboard API */
  async function dash(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    let m;
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-linkspan'] !== '1') return send(res, 403, { error: 'Sign in from the dashboard.' });
      if (!loginLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req, 10000);
      if (!password || !sameText(String(b.password ?? ''), password)) return send(res, 401, { error: password ? 'That password isn\'t right.' : 'Set LINKSPAN_PASSWORD to sign in from another device.' });
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('owner', version), { secure: trustProxy || req.socket.encrypted, days: 30 }) });
    }
    if (route === '/api/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', {}) });
    if (!signedIn(req)) return send(res, 401, { error: 'Please sign in.', passwordSet: Boolean(password) });
    if (method !== 'GET' && req.headers['x-linkspan'] !== '1') return send(res, 403, { error: 'Changes must come from the dashboard.' });
    const state = () => dashboardState(store, { passwordSet: Boolean(password), baseUrl: baseUrl(req) });
    if (route === '/api/state' && method === 'GET') return send(res, 200, state());
    if ((m = route.match(/^\/api\/connections\/(conn_[a-z0-9_]+)\/qwc$/)) && method === 'GET') {
      const c = store.connection(m[1]);
      const base = baseUrl(req);
      return sendText(res, 200, 'application/xml; charset=utf-8', qwcFile(c, { appUrl: `${base}/qbwc`, supportUrl: `${base}/support` }), { 'Content-Disposition': `attachment; filename="${c.id}.qwc"` });
    }
    const body = method === 'GET' || method === 'DELETE' ? {} : await readJson(req, 100000);
    const r = await dashboard(store, method, route, body, secrets);
    if (r) return send(res, r.status, { ...state(), ...r.data });
    return send(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      if (url.pathname === '/qbwc') {
        if (req.method === 'GET') {
          if (url.searchParams.has('wsdl') || url.search.toLowerCase() === '?wsdl') return sendText(res, 200, 'text/xml; charset=utf-8', wsdl(`${baseUrl(req)}/qbwc`));
          return sendText(res, 200, 'text/plain; charset=utf-8', 'This is the address the QuickBooks Web Connector calls. Open the .qwc file from the Linkspan dashboard in the Web Connector to set it up.');
        }
        if (req.method !== 'POST') { res.writeHead(405, { Allow: 'GET, POST' }); return res.end(); }
        const text = await readBody(req, 60e6);
        if (/<(\w+:)?authenticate\b/.test(text) && !qbwcLimit.take(remoteOf(req))) return sendText(res, 429, 'text/plain', 'Too many sign-in tries.');
        return sendText(res, 200, 'text/xml; charset=utf-8', await wc.handle(text));
      }
      if (url.pathname === '/support') return sendText(res, 200, 'text/plain; charset=utf-8', 'Linkspan keeps this QuickBooks company file in sync with an app. If the sync stops, ask the company that gave you the .qwc file. Linkspan is open source: https://github.com/amancollective/linkspan');
      if (url.pathname.startsWith('/v1/') || url.pathname === '/v1') return await v1(req, res, url);
      if (url.pathname.startsWith('/api/')) return await dash(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      if (url.pathname === '/' || url.pathname === '/app') return redirect(res, '/app/');
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) return sendText(res, 404, 'text/plain; charset=utf-8', 'Not found.');
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e instanceof InputError ? e.status : 500;
      if (status === 500) log(e);
      if (res.headersSent) return res.end();
      if (url.pathname.startsWith('/v1')) return apiError(res, status, status === 500 ? 'Something went wrong in Linkspan.' : e.message, status === 404 ? 'not_found' : status === 500 ? 'server' : 'invalid_request');
      send(res, status, { error: status === 500 ? 'Something went wrong.' : e.message });
    }
  });
  // A session that was running when Linkspan stopped is over.
  for (const c of store.connections) c.syncing = false;
  const tidy = setInterval(() => store.tidy(), 6 * 3600e3);
  tidy.unref();
  server.on('close', () => clearInterval(tidy));
  Object.assign(server, { store, password, wc });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = await createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`Linkspan is running at http://localhost:${port}/app/`);
    if (!server.password) console.log('  No LINKSPAN_PASSWORD set, so the dashboard only works from this computer.');
    if (!process.env.LINKSPAN_PUBLIC_URL) console.log('  Set LINKSPAN_PUBLIC_URL to the https address of this server before you make .qwc files for customers.');
  });
  process.on('SIGTERM', () => process.exit(0));
  process.on('SIGINT', () => process.exit(0));
}
