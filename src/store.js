// What Linkspan keeps: your QuickBooks connections, a copy of each company
// file's customers, items, invoices, bills and payments, the write jobs waiting
// for the Web Connector, and API keys (only their fingerprints).
// The store itself never touches the disk: `persist` does, so the demo can
// keep everything in memory. See FileStore at the bottom.
import { TYPES } from './qbxml.js';

export class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const rand = (n) => { const b = new Uint8Array(n); globalThis.crypto.getRandomValues(b); return b; };
const b32 = 'abcdefghijkmnpqrstuvwxyz23456789';
export const randomId = (prefix, n = 12) => `${prefix}_${Array.from(rand(n), (x) => b32[x % b32.length]).join('')}`;
export const guid = () => {
  const h = Array.from(rand(16), (x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();
  return `{${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89AB'[parseInt(h[16], 16) % 4]}${h.slice(17, 20)}-${h.slice(20, 32)}}`;
};
const line = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export const JOB_KEEP_DAYS = 30;
const DAY = 864e5;

export class Store {
  constructor({ persist = null, now = () => Date.now() } = {}) {
    this.persist = persist;
    this.now = now;
    const d = persist?.loadConfig() ?? {};
    this.connections = d.connections ?? [];
    this.keys = d.keys ?? [];
    this.settings = { webhookUrl: '', ...d.settings };
    this.data = {};
    for (const c of this.connections) this.data[c.id] = this.blank(persist?.loadConnection(c.id));
  }
  blank(d) {
    return { records: Object.fromEntries(TYPES.map((t) => [t, d?.records?.[t] ?? {}])), jobs: d?.jobs ?? [], cursors: d?.cursors ?? {}, log: d?.log ?? [] };
  }
  iso() { return new Date(this.now()).toISOString(); }
  saveConfig() { this.persist?.saveConfig({ connections: this.connections, keys: this.keys, settings: this.settings }); }
  saveConnection(id) { this.persist?.saveConnection(id, this.data[id]); }

  /* ---------------------------------------------------------------- connections */
  connection(id) {
    const c = this.connections.find((x) => x.id === id);
    if (!c) throw new InputError(`There's no connection called ${id}.`, 404);
    return c;
  }
  byUsername(u) { return this.connections.find((x) => x.username === u) ?? null; }
  /** Adds a connection. passwordHash comes from the caller, who shows the password once. */
  addConnection({ name, minutes = 5, passwordHash }) {
    const n = line(name, 80);
    if (!n) throw new InputError('Give the connection a name, such as the customer\'s company.');
    if (this.connections.length >= 1000) throw new InputError('That\'s the most connections one Linkspan server keeps.');
    const slug = n.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'company';
    let id = `conn_${slug}`;
    for (let i = 2; this.connections.some((x) => x.id === id); i++) id = `conn_${slug}_${i}`;
    const c = { id, name: n, username: id, passwordHash, ownerId: guid(), fileId: guid(), minutes: clampMinutes(minutes), paused: false,
      createdAt: this.iso(), lastPollAt: null, lastSyncAt: null, lastError: '', companyFile: '', qbVersion: '', country: '', syncing: false };
    this.connections.push(c);
    this.data[id] = this.blank();
    this.saveConfig();
    this.saveConnection(id);
    return c;
  }
  updateConnection(id, b) {
    const c = this.connection(id);
    if (b.name != null) { const n = line(b.name, 80); if (!n) throw new InputError('A connection needs a name.'); c.name = n; }
    if (b.minutes != null) c.minutes = clampMinutes(b.minutes);
    if (b.paused != null) c.paused = Boolean(b.paused);
    if (b.passwordHash) c.passwordHash = b.passwordHash;
    this.saveConfig();
    return c;
  }
  removeConnection(id) {
    this.connection(id);
    this.connections = this.connections.filter((x) => x.id !== id);
    delete this.data[id];
    this.saveConfig();
    this.persist?.removeConnection(id);
  }
  /** Forgets the sync position, so the next sync reads everything again. */
  resync(id) {
    this.connection(id);
    this.data[id].cursors = {};
    this.saveConnection(id);
  }
  note(id, text, kind = 'info') {
    const d = this.data[id];
    d.log.unshift({ at: this.iso(), kind, text: line(text, 400) });
    d.log.length = Math.min(d.log.length, 100);
  }

  /* ---------------------------------------------------------------- records */
  upsert(id, type, record) {
    const recs = this.data[id].records[type];
    recs[record.id] = record;
  }
  remove(id, type, recordId) { delete this.data[id].records[type][recordId]; }
  record(id, type, recordId) {
    const r = this.data[id].records[type][recordId];
    if (!r) throw new InputError(`There's no ${singular(type)} with id ${recordId} in this connection. If it's new in QuickBooks, it appears after the next sync.`, 404);
    return r;
  }
  /**
   * Lists records, oldest change first, so a client can page through
   * everything changed since a time. The cursor is the last record's
   * change time and id.
   */
  list(id, type, q = {}) {
    let rows = Object.values(this.data[id].records[type]);
    const since = q.updated_since ? Date.parse(q.updated_since) : null;
    if (q.updated_since && Number.isNaN(since)) throw new InputError('updated_since should be a date or time, such as 2026-12-01 or 2026-12-01T09:00:00Z.');
    if (since != null) rows = rows.filter((r) => Date.parse(r.updated_at) >= since);
    if (q.q) { const s = String(q.q).toLowerCase(); rows = rows.filter((r) => [r.name, r.full_name, r.company_name, r.email, r.number, r.customer?.name, r.vendor?.name].some((v) => v && String(v).toLowerCase().includes(s))); }
    if (q.customer) rows = rows.filter((r) => r.customer && (r.customer.id === q.customer || r.customer.name === q.customer));
    if (q.vendor) rows = rows.filter((r) => r.vendor && (r.vendor.id === q.vendor || r.vendor.name === q.vendor));
    if (q.status) rows = rows.filter((r) => r.status === q.status);
    if (q.type) rows = rows.filter((r) => r.type === q.type);
    if (q.active != null && q.active !== '') rows = rows.filter((r) => r.is_active === (q.active === true || q.active === 'true'));
    const key = (r) => `${String(Date.parse(r.updated_at) || 0).padStart(15, '0')}|${r.id}`;
    rows.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    if (q.cursor) {
      let after;
      try { after = atob(String(q.cursor).replace(/-/g, '+').replace(/_/g, '/')); } catch { throw new InputError('That cursor isn\'t one Linkspan gave out.'); }
      rows = rows.filter((r) => key(r) > after);
    }
    const limit = Math.max(1, Math.min(200, Number(q.limit) || 50));
    const page = rows.slice(0, limit);
    const more = rows.length > limit;
    const next = more ? btoa(key(page[page.length - 1])).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : null;
    return { data: page.map(publicRecord), has_more: more, next_cursor: next };
  }
  counts(id) { return Object.fromEntries(TYPES.map((t) => [t, Object.keys(this.data[id].records[t]).length])); }

  /* ---------------------------------------------------------------- write jobs */
  addJob(id, job) {
    const d = this.data[id];
    if (d.jobs.filter((j) => j.status === 'queued').length >= 5000) throw new InputError('This connection already has 5,000 changes waiting. Let the Web Connector catch up first.', 429);
    const j = { id: randomId('job'), connection: id, status: 'queued', createdAt: this.iso(), finishedAt: null, error: null, code: null, result: null, ...job };
    d.jobs.push(j);
    this.saveConnection(id);
    return j;
  }
  job(jobId) {
    for (const d of Object.values(this.data)) { const j = d.jobs.find((x) => x.id === jobId); if (j) return j; }
    throw new InputError(`There's no job ${jobId}.`, 404);
  }
  queued(id) { return this.data[id].jobs.filter((j) => j.status === 'queued'); }
  finishJob(j, { result = null, error = null, code = null }) {
    Object.assign(j, { status: error ? 'failed' : 'done', finishedAt: this.iso(), result, error, code });
  }
  tidy() {
    const cut = this.now() - JOB_KEEP_DAYS * DAY;
    for (const [id, d] of Object.entries(this.data)) {
      const before = d.jobs.length;
      d.jobs = d.jobs.filter((j) => j.status === 'queued' || Date.parse(j.finishedAt) > cut);
      if (d.jobs.length !== before) this.saveConnection(id);
    }
  }

  /* ---------------------------------------------------------------- API keys */
  addKey({ name, hash, prefix }) {
    const n = line(name, 60) || 'API key';
    if (this.keys.length >= 100) throw new InputError('That\'s the most keys one server keeps. Remove one you don\'t use.');
    const k = { id: randomId('key', 8), name: n, hash, prefix, createdAt: this.iso(), lastUsedAt: null };
    this.keys.push(k);
    this.saveConfig();
    return k;
  }
  removeKey(id) {
    if (!this.keys.some((k) => k.id === id)) throw new InputError('There\'s no such key.', 404);
    this.keys = this.keys.filter((k) => k.id !== id);
    this.saveConfig();
  }
  setSettings(b) {
    if (b.webhookUrl != null) {
      const u = String(b.webhookUrl).trim();
      if (u && !/^https:\/\/[^\s]+$/i.test(u) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(u)) throw new InputError('The webhook address should start with https://.');
      this.settings.webhookUrl = u;
    }
    this.saveConfig();
  }
}

const clampMinutes = (m) => Math.max(1, Math.min(1440, Math.round(Number(m) || 5)));
export const singular = (t) => ({ customers: 'customer', items: 'item', invoices: 'invoice', bills: 'bill', payments: 'payment' })[t] ?? t;
/** A record as the API shows it: without Linkspan's own bookkeeping. */
export function publicRecord(r) {
  const { sales_and_purchase, ...rest } = r;
  return rest;
}

/** Keeps the store in files: linkspan.json for settings, one file per connection. */
export async function fileStore(dir, opts = {}) {
  const fs = await import('node:fs');
  const path = await import('node:path');
  fs.mkdirSync(dir, { recursive: true });
  const write = (file, data, mode) => { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(data), mode ? { mode } : undefined); fs.renameSync(tmp, file); };
  const read = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
  const safe = (id) => { if (!/^conn_[a-z0-9_]+$/.test(id)) throw new Error('bad connection id'); return path.join(dir, `${id}.json`); };
  return new Store({ ...opts, persist: {
    loadConfig: () => read(path.join(dir, 'linkspan.json')),
    saveConfig: (d) => write(path.join(dir, 'linkspan.json'), d, 0o600),
    loadConnection: (id) => read(safe(id)),
    saveConnection: (id, d) => write(safe(id), d),
    removeConnection: (id) => fs.rmSync(safe(id), { force: true }),
  } });
}
