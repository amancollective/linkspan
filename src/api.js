// Linkspan's two JSON APIs. The REST API (/v1/...) is what your app calls with
// an API key. The dashboard API (/api/...) is what the dashboard uses after you
// sign in. The server uses this file, and so does the demo on GitHub Pages,
// which runs the same code in the browser against a pretend QuickBooks.
import { InputError, randomId, publicRecord, singular } from './store.js';
import { validate } from './validate.js';
import { TYPES } from './qbxml.js';

const TYPE_RE = TYPES.join('|');

/** How a connection looks to the API and the dashboard. Never includes the password. */
export function connectionView(store, c, { now = store.now() } = {}) {
  const d = store.data[c.id];
  const late = c.lastPollAt ? now - Date.parse(c.lastPollAt) > Math.max(3 * c.minutes, 30) * 60e3 : null;
  return {
    id: c.id, name: c.name, username: c.username, minutes: c.minutes, paused: c.paused, created_at: c.createdAt,
    company_file: c.companyFile || null, quickbooks: c.qbVersion || null,
    last_poll_at: c.lastPollAt, last_sync_at: c.lastSyncAt, last_error: c.lastError || null, syncing: Boolean(c.syncing),
    status: c.paused ? 'paused' : !c.lastPollAt ? 'waiting_for_web_connector' : c.lastError ? 'error' : late ? 'not_polling' : 'ok',
    queued: d.jobs.filter((j) => j.status === 'queued').length, counts: store.counts(c.id),
  };
}
export const jobView = (j) => ({ id: j.id, connection: j.connection, type: j.type, op: j.op, record_id: j.recordId ?? j.result?.id ?? null, status: j.status, created_at: j.createdAt, finished_at: j.finishedAt, error: j.error, warning: j.warning ?? null, result: j.result ?? null, input: j.input });

function pickConnection(store, q, headers = {}) {
  const want = q.connection || headers['linkspan-connection'];
  if (want) return store.connection(String(want));
  if (store.connections.length === 1) return store.connections[0];
  if (!store.connections.length) throw new InputError('There are no connections yet. Add one in the Linkspan dashboard.', 404);
  throw new InputError('This server has more than one connection. Say which with ?connection=conn_... or a Linkspan-Connection header.');
}

/**
 * Runs one REST call. Returns { status, data, job? } or null if no route matches.
 * The caller has already checked the API key.
 */
export function rest(store, method, route, query = {}, body = null, headers = {}) {
  let m;
  const is = (verb, re) => method === verb && (m = route.match(new RegExp(`^${re}$`)));
  if (is('GET', '/v1/connections')) return { status: 200, data: { data: store.connections.map((c) => connectionView(store, c)) } };
  if (is('GET', '/v1/connections/(conn_[a-z0-9_]+)')) return { status: 200, data: connectionView(store, store.connection(m[1])) };
  if (is('GET', '/v1/jobs/(job_[a-z0-9]+)')) return { status: 200, data: jobView(store.job(m[1])) };
  if (is('GET', '/v1/jobs')) {
    const c = pickConnection(store, query, headers);
    let jobs = store.data[c.id].jobs.slice().reverse();
    if (query.status) jobs = jobs.filter((j) => j.status === query.status);
    return { status: 200, data: { data: jobs.slice(0, Math.min(200, Number(query.limit) || 50)).map(jobView) } };
  }
  if (is('GET', `/v1/(${TYPE_RE})`)) {
    const c = pickConnection(store, query, headers);
    return { status: 200, data: { ...store.list(c.id, m[1], query), connection: c.id, synced_at: c.lastSyncAt } };
  }
  if (is('GET', `/v1/(${TYPE_RE})/([A-Za-z0-9-]+)`)) {
    const c = pickConnection(store, query, headers);
    return { status: 200, data: { ...publicRecord(store.record(c.id, m[1], m[2])), synced_at: c.lastSyncAt } };
  }
  if (is('POST', `/v1/(${TYPE_RE})`)) {
    const c = pickConnection(store, { ...query, connection: query.connection ?? body?.connection }, headers);
    const { connection, ...rest } = body ?? {};
    const input = validate(m[1], 'create', rest);
    const job = store.addJob(c.id, { type: m[1], op: 'create', input });
    return { status: 202, data: jobView(job), job };
  }
  if (is('PATCH', `/v1/(${TYPE_RE})/([A-Za-z0-9-]+)`)) {
    const c = pickConnection(store, { ...query, connection: query.connection ?? body?.connection }, headers);
    const { connection, ...rest } = body ?? {};
    const input = validate(m[1], 'update', rest);
    store.record(c.id, m[1], m[2]);
    const job = store.addJob(c.id, { type: m[1], op: 'update', recordId: m[2], input });
    return { status: 202, data: jobView(job), job };
  }
  if (route.startsWith('/v1/') && ['DELETE', 'PUT'].includes(method)) throw new InputError(method === 'DELETE' ? `Linkspan doesn't delete ${route.split('/')[2] ?? 'records'}. Void or delete them in QuickBooks; the copy here goes on the next sync.` : 'Use PATCH to change part of a record.', 405);
  return null;
}

/** Everything the dashboard shows. */
export function dashboardState(store, extra = {}) {
  return {
    connections: store.connections.map((c) => ({ ...connectionView(store, c), log: store.data[c.id].log.slice(0, 30), jobs: store.data[c.id].jobs.slice(-30).reverse().map(jobView) })),
    keys: store.keys.map((k) => ({ id: k.id, name: k.name, prefix: k.prefix, created_at: k.createdAt, last_used_at: k.lastUsedAt })),
    settings: { webhookUrl: store.settings.webhookUrl, hasWebhookSecret: Boolean(store.settings.webhookSecret) },
    setup: { demo: Boolean(extra.demo), passwordSet: Boolean(extra.passwordSet), baseUrl: extra.baseUrl ?? '' },
  };
}

/**
 * Runs one dashboard call. `secrets` makes and fingerprints passwords and
 * keys: { password(), hashPassword(p), apiKey(), hashKey(k) }.
 */
export async function dashboard(store, method, route, body, secrets) {
  let m;
  const is = (verb, re) => method === verb && (m = route.match(new RegExp(`^${re}$`)));
  const b = body ?? {};
  if (is('POST', '/api/connections')) {
    const password = secrets.password();
    const c = store.addConnection({ name: b.name, minutes: b.minutes, passwordHash: await secrets.hashPassword(password) });
    return { status: 201, data: { id: c.id, password } };
  }
  if (is('PATCH', '/api/connections/(conn_[a-z0-9_]+)')) { store.updateConnection(m[1], { name: b.name, minutes: b.minutes, paused: b.paused }); return { status: 200, data: {} }; }
  if (is('POST', '/api/connections/(conn_[a-z0-9_]+)/password')) {
    const password = secrets.password();
    store.updateConnection(m[1], { passwordHash: await secrets.hashPassword(password) });
    return { status: 200, data: { id: m[1], password } };
  }
  if (is('POST', '/api/connections/(conn_[a-z0-9_]+)/resync')) { store.resync(m[1]); store.note(m[1], 'Asked to read everything again on the next sync.'); return { status: 200, data: {} }; }
  if (is('POST', '/api/connections/(conn_[a-z0-9_]+)/cancel')) {
    let n = 0;
    for (const j of store.queued(m[1])) { store.finishJob(j, { error: 'Cancelled from the dashboard before QuickBooks saw it.' }); n++; }
    store.saveConnection(m[1]);
    return { status: 200, data: { cancelled: n } };
  }
  if (is('DELETE', '/api/connections/(conn_[a-z0-9_]+)')) { store.removeConnection(m[1]); return { status: 200, data: {} }; }
  if (is('POST', '/api/keys')) {
    const key = secrets.apiKey();
    const k = store.addKey({ name: b.name, hash: await secrets.hashKey(key), prefix: key.slice(0, 12) });
    return { status: 201, data: { id: k.id, key } };
  }
  if (is('DELETE', '/api/keys/(key_[a-z0-9]+)')) { store.removeKey(m[1]); return { status: 200, data: {} }; }
  if (is('PUT', '/api/settings')) {
    store.setSettings({ webhookUrl: b.webhookUrl });
    let secret;
    if (store.settings.webhookUrl && !store.settings.webhookSecret) { secret = `whsec_${randomId('x', 24).slice(2)}`; store.settings.webhookSecret = secret; store.saveConfig(); }
    return { status: 200, data: secret ? { webhookSecret: secret } : {} };
  }
  if (is('POST', '/api/settings/webhook-secret')) {
    const secret = `whsec_${randomId('x', 24).slice(2)}`;
    store.settings.webhookSecret = secret;
    store.saveConfig();
    return { status: 200, data: { webhookSecret: secret } };
  }
  return null;
}

export { InputError, singular };
