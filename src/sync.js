// One Web Connector session: what to send QuickBooks next, and what to do with
// each answer. A session sends waiting changes first, then asks for everything
// that changed since the last sync, then what was deleted.
import { message, queryRequest, deletedRequests, writeRequest, readResponse, explain, deletedType, TYPES, DEFAULT_VERSION, QbError } from './qbxml.js';
import { publicRecord, randomId } from './store.js';

/** Picks the qbXML version to speak: ours, or the company's if it's older. */
export function versionFor(major, minor) {
  const m = Number(major);
  if (!Number.isFinite(m) || m <= 0) return DEFAULT_VERSION;
  if (m > 13) return DEFAULT_VERSION;
  return `${m}.${Number(minor) || 0}`;
}

export function beginSession(store, conn) {
  const jobs = store.queued(conn.id).map((j) => ({ kind: 'job', jobId: j.id }));
  const steps = [...jobs, ...TYPES.map((type) => ({ kind: 'query', type, iteratorID: null, newest: null, pages: 0 })), { kind: 'deleted' }];
  return { ticket: randomId('tkt', 20), connId: conn.id, steps, done: 0, total: steps.length, startedAt: store.now(), sent: null, error: '', counts: { written: 0, failed: 0, read: 0, deleted: 0 }, finished: [] };
}

/** The next qbXML request, or null when the session has nothing left to do. */
export function nextRequest(store, s, { version = DEFAULT_VERSION } = {}) {
  const d = store.data[s.connId];
  while (s.steps.length) {
    const step = s.steps[0];
    if (step.kind === 'job') {
      const job = d.jobs.find((j) => j.id === step.jobId);
      if (!job || job.status !== 'queued') { s.steps.shift(); s.done++; continue; }
      let current = null;
      if (job.op === 'update') {
        current = d.records[job.type][job.recordId];
        if (!current) { store.finishJob(job, { error: 'That record is no longer in QuickBooks, so the change wasn\'t made.', code: 3120 }); s.finished.push(job); s.counts.failed++; s.steps.shift(); s.done++; continue; }
      }
      let rq;
      try { rq = writeRequest(job, current); } catch (e) { store.finishJob(job, { error: e.message }); s.finished.push(job); s.counts.failed++; s.steps.shift(); s.done++; continue; }
      s.sent = step;
      return message([rq], { version });
    }
    if (step.kind === 'query') {
      s.sent = step;
      return message([queryRequest(step.type, { requestID: `q-${step.type}`, since: d.cursors[step.type], iteratorID: step.iteratorID })], { version });
    }
    s.sent = step;
    return message(deletedRequests({ listSince: d.cursors.deletedList, txnSince: d.cursors.deletedTxn }), { version, onError: 'continueOnError' });
  }
  s.sent = null;
  return null;
}

const later = (a, b) => (!a ? b : !b ? a : Date.parse(b) > Date.parse(a) ? b : a);

/** Handles QuickBooks' answer to the last request. Returns how far along the session is (0 to 100). */
export function takeResponse(store, s, text) {
  const d = store.data[s.connId];
  const step = s.sent;
  if (!step) return 100;
  let parts;
  try { parts = readResponse(text); } catch (e) {
    s.error = e.message;
    if (step.kind === 'job') failJob(store, s, step, e.message);
    s.steps.shift(); s.done++;
    return progress(s);
  }
  if (step.kind === 'job') {
    const job = d.jobs.find((j) => j.id === step.jobId);
    const rs = parts[0];
    const rec = rs?.records[0];
    if (job && rs && rs.code === 0 && rec) {
      store.upsert(s.connId, rec.type, rec.record);
      store.finishJob(job, { result: publicRecord(rec.record) });
      s.counts.written++;
      s.finished.push(job);
    } else if (job && rs && rs.severity === 'Warn' && rec) {
      store.upsert(s.connId, rec.type, rec.record);
      store.finishJob(job, { result: publicRecord(rec.record) });
      job.warning = explain(rs.code, rs.message);
      s.counts.written++;
      s.finished.push(job);
    } else if (job) {
      failJob(store, s, step, explain(rs?.code ?? -1, rs?.message, { thing: job.type.replace(/s$/, '') }), rs?.code);
    }
    s.steps.shift(); s.done++;
  } else if (step.kind === 'query') {
    const rs = parts[0];
    if (!rs || (rs.code !== 0 && rs.code !== 1)) {
      s.error = `Reading ${step.type} failed. ${explain(rs?.code ?? -1, rs?.message)}`;
      store.note(s.connId, s.error, 'error');
      s.steps.shift(); s.done++;
    } else {
      for (const r of rs.records) { store.upsert(s.connId, r.type, r.record); step.newest = later(step.newest, r.record.updated_at); s.counts.read++; }
      step.pages++;
      if (rs.remaining > 0 && rs.iteratorID && step.pages < 10000) step.iteratorID = rs.iteratorID;
      else {
        if (step.newest) d.cursors[step.type] = step.newest;
        s.steps.shift(); s.done++;
      }
    }
  } else {
    for (const rs of parts) {
      if (rs.code !== 0 && rs.code !== 1) { store.note(s.connId, `Checking for deleted records failed. ${explain(rs.code, rs.message)}`, 'error'); continue; }
      for (const x of rs.deleted) {
        const type = deletedType(x.kind);
        if (type) { store.remove(s.connId, type, x.id); s.counts.deleted++; }
        const key = rs.name.startsWith('List') ? 'deletedList' : 'deletedTxn';
        d.cursors[key] = later(d.cursors[key], x.deleted_at);
      }
    }
    s.steps.shift(); s.done++;
  }
  store.saveConnection(s.connId);
  return progress(s);
}

function failJob(store, s, step, error, code = null) {
  const job = store.data[s.connId].jobs.find((j) => j.id === step.jobId);
  if (!job || job.status !== 'queued') return;
  store.finishJob(job, { error, code });
  s.counts.failed++;
  s.finished.push(job);
}

export function progress(s) {
  if (!s.steps.length) return 100;
  return Math.max(1, Math.min(99, Math.floor((s.done / s.total) * 100)));
}

export { QbError };
