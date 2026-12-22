import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { start } from './helpers.js';
import { SimQuickBooks, runWebConnector } from '../src/sim.js';
import { soapCall, soapResult } from '../src/qbwc.js';

async function setup(opts) {
  const t = await start(opts);
  const c = await t.dash('POST', '/api/connections', { name: 'Harbor Supply Co.' });
  assert.equal(c.status, 201);
  const k = await t.dash('POST', '/api/keys', { name: 'My app' });
  assert.match(k.data.key, /^lsk_[A-Za-z0-9]{32}$/);
  const qb = new SimQuickBooks();
  const sync = () => runWebConnector({ send: t.soap, qb, username: c.data.id, password: c.data.password });
  return { ...t, conn: c.data, call: t.api(k.data.key), qb, sync };
}

test('a whole round trip: .qwc, first sync, read, write, sync again', async () => {
  const t = await setup();
  try {
    const qwc = await (await fetch(`${t.base}/api/connections/${t.conn.id}/qwc`)).text();
    assert.match(qwc, /<AppURL>http:\/\/127\.0\.0\.1:\d+\/qbwc<\/AppURL>/);
    assert.match(qwc, new RegExp(`<UserName>${t.conn.id}</UserName>`));
    assert.match(qwc, /<OwnerID>\{[0-9A-F-]{36}\}<\/OwnerID>/);
    assert.equal((await t.call('GET', '/v1/invoices')).data.data.length, 0);
    const conn0 = (await t.call('GET', `/v1/connections/${t.conn.id}`)).data;
    assert.equal(conn0.status, 'waiting_for_web_connector');

    assert.equal((await t.sync()).status, 'ok');
    const list = await t.call('GET', '/v1/invoices?limit=3');
    assert.equal(list.status, 200);
    assert.equal(list.data.data.length, 3);
    assert.equal(list.data.has_more, true);
    const next = await t.call('GET', `/v1/invoices?limit=3&cursor=${list.data.next_cursor}`);
    assert.equal(next.data.data.length, 1);
    assert.equal(next.data.has_more, false);
    const harbor = await t.call('GET', '/v1/invoices?customer=Harbor%20Supply%20Co.&status=open');
    assert.deepEqual(harbor.data.data.map((i) => i.number), ['INV-1042']);
    assert.equal(harbor.data.data[0].total, 4140);
    const conn1 = (await t.call('GET', `/v1/connections/${t.conn.id}`)).data;
    assert.equal(conn1.status, 'ok');
    assert.match(conn1.quickbooks, /pretend/);
    assert.deepEqual(conn1.counts, { customers: 4, items: 5, invoices: 4, bills: 2, payments: 1 });

    const job = await t.call('POST', '/v1/invoices', { customer: 'Harbor Supply Co.', number: 'INV-1050', lines: [{ item: 'Consulting', quantity: 3, rate: 150 }] });
    assert.equal(job.status, 202);
    assert.equal(job.data.status, 'queued');
    assert.equal(job.headers.get('location'), `/v1/jobs/${job.data.id}`);
    const bad = await t.call('POST', '/v1/invoices', { customer: 'Harbor Supply', lines: [{ item: 'Consulting', quantity: 1 }] });
    await t.sync();
    const done = await t.call('GET', `/v1/jobs/${job.data.id}`);
    assert.equal(done.data.status, 'done');
    assert.equal(done.data.result.number, 'INV-1050');
    assert.equal(done.data.result.total, 450);
    const failed = await t.call('GET', `/v1/jobs/${bad.data.id}`);
    assert.equal(failed.data.status, 'failed');
    assert.equal(failed.data.error, 'The customer "Harbor Supply" doesn\'t exist in this company file. Create it first, or pass its id.');
    assert.equal((await t.call('GET', `/v1/invoices/${done.data.result.id}`)).data.number, 'INV-1050');
    // Changes made in QuickBooks itself come back on the next sync, deletions too.
    t.qb.editCustomerInQuickBooks('Lakeview Dental', { Phone: '555-0100' });
    t.qb.deleteInvoiceInQuickBooks('INV-1043');
    await t.sync();
    const lake = (await t.call('GET', '/v1/customers?q=lakeview')).data.data[0];
    assert.equal(lake.phone, '555-0100');
    assert.equal((await t.call('GET', '/v1/invoices?q=INV-1043')).data.data.length, 0);
    // Only the changes since last time are asked for.
    const last = t.qb.requests.filter((r) => r.includes('CustomerQueryRq')).pop();
    assert.match(last, /<FromModifiedDate>/);
  } finally { await t.stop(); }
});

test('edits use the latest copy and report stale ones', async () => {
  const t = await setup();
  try {
    await t.sync();
    const cust = (await t.call('GET', '/v1/customers?q=birch')).data.data[0];
    const j = await t.call('PATCH', `/v1/customers/${cust.id}`, { email: 'new@birchpine.example', billing_address: { city: 'Augusta' } });
    assert.equal(j.status, 202);
    t.qb.editCustomerInQuickBooks('Birch & Pine Builders', { Notes: 'changed by someone in QuickBooks' });
    await t.sync();
    const r = (await t.call('GET', `/v1/jobs/${j.data.id}`)).data;
    assert.equal(r.status, 'failed');
    assert.match(r.error, /changed in QuickBooks after Linkspan last read it/);
    const again = await t.call('PATCH', `/v1/customers/${cust.id}`, { email: 'new@birchpine.example' });
    await t.sync();
    assert.equal((await t.call('GET', `/v1/jobs/${again.data.id}`)).data.status, 'done');
    assert.equal((await t.call('GET', `/v1/customers/${cust.id}`)).data.email, 'new@birchpine.example');
    const item = (await t.call('GET', '/v1/items?q=Dock')).data.data[0];
    const ij = await t.call('PATCH', `/v1/items/${item.id}`, { price: 19.5 });
    await t.sync();
    assert.equal((await t.call('GET', `/v1/jobs/${ij.data.id}`)).data.result.price, 19.5);
  } finally { await t.stop(); }
});

test('payments and bills', async () => {
  const t = await setup();
  try {
    await t.sync();
    const inv = (await t.call('GET', '/v1/invoices?q=INV-1044')).data.data[0];
    const p = await t.call('POST', '/v1/payments', { customer: { name: 'Lakeview Dental' }, amount: 200, method: 'ACH', applied_to: [{ invoice_id: inv.id, amount: 200 }] });
    const b = await t.call('POST', '/v1/bills', { vendor: 'Granite Freight', number: 'GF-9001', expense_lines: [{ account: 'Freight and Delivery', amount: 88 }] });
    await t.sync();
    assert.equal((await t.call('GET', `/v1/jobs/${p.data.id}`)).data.status, 'done');
    assert.equal((await t.call('GET', `/v1/invoices/${inv.id}`)).data.balance, 240);
    assert.equal((await t.call('GET', `/v1/jobs/${b.data.id}`)).data.result.total, 88);
  } finally { await t.stop(); }
});

test('the API needs a key and explains mistakes', async () => {
  const t = await setup();
  try {
    assert.equal((await t.api(null)('GET', '/v1/invoices')).status, 401);
    assert.equal((await t.api('lsk_wrong')('GET', '/v1/invoices')).status, 401);
    const bad = await t.call('POST', '/v1/invoices', { customer: 'A' });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error.message, /needs lines/);
    assert.equal((await t.call('DELETE', '/v1/invoices/1-2')).status, 405);
    assert.equal((await t.call('GET', '/v1/nothing')).status, 404);
    assert.equal((await t.call('GET', '/v1/invoices/NOPE-1')).status, 404);
    await t.dash('POST', '/api/connections', { name: 'Second company' });
    const which = await t.call('GET', '/v1/invoices');
    assert.equal(which.status, 400);
    assert.match(which.data.error.message, /more than one connection/);
    assert.equal((await t.call('GET', `/v1/invoices?connection=${t.conn.id}`)).status, 200);
  } finally { await t.stop(); }
});

test('the Web Connector service: wrong password, paused, busy, errors and WSDL', async () => {
  const t = await setup();
  try {
    assert.equal((await runWebConnector({ send: t.soap, qb: t.qb, username: t.conn.id, password: 'nope' })).status, 'nvu');
    assert.equal((await runWebConnector({ send: t.soap, qb: t.qb, username: 'conn_nobody', password: 'x' })).status, 'nvu');
    await t.dash('PATCH', `/api/connections/${t.conn.id}`, { paused: true });
    assert.equal((await t.sync()).status, 'none');
    await t.dash('PATCH', `/api/connections/${t.conn.id}`, { paused: false });
    const [ticket] = soapResult(await t.soap(soapCall('authenticate', { strUserName: t.conn.id, strPassword: t.conn.password })));
    assert.ok(ticket);
    assert.deepEqual(soapResult(await t.soap(soapCall('authenticate', { strUserName: t.conn.id, strPassword: t.conn.password }))), ['', 'busy']);
    soapResult(await t.soap(soapCall('sendRequestXML', { ticket, strHCPResponse: '', strCompanyFileName: 'C:\\x.QBW', qbXMLCountry: 'US', qbXMLMajorVers: '13', qbXMLMinorVers: '0' })));
    assert.equal(soapResult(await t.soap(soapCall('receiveResponseXML', { ticket, response: '', hresult: '0x80040410', message: 'mode' }))), '-101');
    assert.match(soapResult(await t.soap(soapCall('getLastError', { ticket }))), /multi-user mode/);
    soapResult(await t.soap(soapCall('closeConnection', { ticket })));
    const state = (await t.dash('GET', '/api/state')).data;
    assert.match(state.connections[0].last_error, /multi-user mode/);
    assert.equal(state.connections[0].status, 'error');
    assert.match(await t.soap('<not soap'), /soap:Fault/);
    const w = await (await fetch(`${t.base}/qbwc?wsdl`)).text();
    assert.match(w, /<wsdl:operation name="sendRequestXML">/);
    assert.match(soapResult(await t.soap(soapCall('serverVersion'))), /Linkspan/);
  } finally { await t.stop(); }
});

test('webhooks are signed, and ?wait returns the finished job', async () => {
  const hooks = [];
  const fakeFetch = async (url, init) => { hooks.push({ url, init }); return new Response('ok'); };
  const t = await setup({ fetch: fakeFetch });
  try {
    const s = await t.dash('PUT', '/api/settings', { webhookUrl: 'https://example.com/hook' });
    const secret = s.data.webhookSecret;
    assert.match(secret, /^whsec_/);
    await t.sync();
    const waiting = t.call('POST', '/v1/customers?wait=20', { name: 'Seaside Marina' });
    await new Promise((r) => setTimeout(r, 200));
    await t.sync();
    const r = await waiting;
    assert.equal(r.status, 200);
    assert.equal(r.data.status, 'done');
    await new Promise((r2) => setTimeout(r2, 100));
    assert.equal(hooks.length, 1);
    const sig = hooks[0].init.headers['Linkspan-Signature'];
    const [, ts, v1] = sig.match(/^t=(\d+),v1=([a-f0-9]{64})$/);
    assert.equal(crypto.createHmac('sha256', secret).update(`${ts}.${hooks[0].init.body}`).digest('hex'), v1);
    assert.equal(JSON.parse(hooks[0].init.body).type, 'job.done');
  } finally { await t.stop(); }
});

test('the dashboard: password once, sign-in required off this computer, files kept', async () => {
  const t = await start({ env: { LINKSPAN_PASSWORD: 'correct horse' } });
  try {
    assert.equal((await t.dash('GET', '/api/state')).status, 401);
    const res = await fetch(`${t.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Linkspan': '1' }, body: JSON.stringify({ password: 'correct horse' }) });
    assert.equal(res.status, 200);
    const cookie = res.headers.get('set-cookie').split(';')[0];
    const st = await fetch(`${t.base}/api/state`, { headers: { Cookie: cookie } });
    assert.equal(st.status, 200);
    const add = await fetch(`${t.base}/api/connections`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Linkspan': '1' }, body: JSON.stringify({ name: 'Acme' }) });
    const a = await add.json();
    assert.match(a.password, /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    assert.ok(!JSON.stringify(a.connections).includes(a.password));
    const saved = (await import('node:fs')).readFileSync(`${t.dir}/linkspan.json`, 'utf8');
    assert.ok(!saved.includes(a.password));
    assert.match(saved, /scrypt\$/);
    const noHeader = await fetch(`${t.base}/api/connections`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(noHeader.status, 403);
  } finally { await t.stop(); }
});
