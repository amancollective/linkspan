// Made from src/ by scripts/build-engine.mjs. Don't edit this copy; run "npm run build".
(function () {
'use strict';
var mods = {};
mods.xml = (function () {
// A small XML reader and writer: enough for SOAP and qbXML, with no dependencies.
// Elements become { name, attrs, children, text }. Text inside an element is
// joined; mixed content isn't needed for either format.

class XmlError extends Error {}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function unescapeXml(s) {
  return String(s).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (all, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    return ENT[e] ?? all;
  });
}
const escapeXml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c])
  // Characters XML 1.0 can't carry at all.
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');

/** Parses a whole document and returns its root element. */
function parseXml(src) {
  const s = String(src ?? '');
  if (s.length > 50e6) throw new XmlError('That XML is too big.');
  let i = 0;
  const root = { name: '#doc', attrs: {}, children: [], text: '' };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) { top().text += unescapeXml(s.slice(i)); break; }
    if (lt > i) top().text += unescapeXml(s.slice(i, lt));
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); if (e < 0) throw new XmlError('A comment never ends.'); i = e + 3; continue; }
    if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt + 9); if (e < 0) throw new XmlError('A CDATA section never ends.'); top().text += s.slice(lt + 9, e); i = e + 3; continue; }
    if (s.startsWith('<?', lt)) { const e = s.indexOf('?>', lt + 2); if (e < 0) throw new XmlError('A processing instruction never ends.'); i = e + 2; continue; }
    if (s.startsWith('<!', lt)) {
      // A DOCTYPE. Internal subsets (entity declarations) are refused, so no entity tricks.
      const e = s.indexOf('>', lt + 2);
      if (e < 0 || s.slice(lt, e).includes('[')) throw new XmlError('Document type declarations aren\'t accepted.');
      i = e + 1; continue;
    }
    if (s[lt + 1] === '/') {
      const e = s.indexOf('>', lt + 2);
      if (e < 0) throw new XmlError('A closing tag never ends.');
      const name = s.slice(lt + 2, e).trim();
      const el = stack.pop();
      if (!el || el === root || el.name !== name) throw new XmlError(`Expected </${el?.name}> but found </${name}>.`);
      i = e + 1; continue;
    }
    // An opening tag: read up to the '>' that isn't inside quotes.
    let j = lt + 1, q = null;
    for (; j < s.length; j++) { const c = s[j]; if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') break; }
    if (j >= s.length) throw new XmlError('A tag never ends.');
    let body = s.slice(lt + 1, j);
    const selfClose = body.endsWith('/');
    if (selfClose) body = body.slice(0, -1);
    const m = body.match(/^([^\s/>]+)/);
    if (!m) throw new XmlError('A tag has no name.');
    const el = { name: m[1], attrs: {}, children: [], text: '' };
    for (const a of body.slice(m[1].length).matchAll(/([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) el.attrs[a[1]] = unescapeXml(a[3] ?? a[4]);
    top().children.push(el);
    if (!selfClose) stack.push(el);
    if (stack.length > 200) throw new XmlError('That XML is nested too deeply.');
    i = j + 1;
  }
  if (stack.length !== 1) throw new XmlError(`<${top().name}> is never closed.`);
  const els = root.children;
  if (els.length !== 1) throw new XmlError('An XML document needs exactly one root element.');
  return els[0];
}

/** The name without any namespace prefix. */
const local = (name) => String(name).replace(/^.*:/, '');
const kids = (el, name) => (el?.children ?? []).filter((c) => !name || local(c.name) === name);
const kid = (el, name) => kids(el, name)[0];
const textOf = (el, name) => { const k = name ? kid(el, name) : el; return k ? k.text.trim() : undefined; };

/**
 * Writes XML from a plain description: [name, attrs?, ...children], where a
 * child is a string (text) or another description. Undefined children are skipped,
 * so optional fields can be written inline.
 */
function xml(node, indent = '') {
  if (node == null || node === false) return '';
  if (typeof node === 'string' || typeof node === 'number') return escapeXml(node);
  const [name, ...rest] = node;
  let attrs = {};
  if (rest.length && rest[0] && typeof rest[0] === 'object' && !Array.isArray(rest[0])) attrs = rest.shift();
  const a = Object.entries(attrs).filter(([, v]) => v != null).map(([k, v]) => ` ${k}="${escapeXml(v)}"`).join('');
  // A child that's an array of descriptions (a list) is spread in place.
  const isList = (c) => Array.isArray(c) && (c.length === 0 || typeof c[0] !== 'string');
  const children = [];
  const add = (c) => { if (isList(c)) c.forEach(add); else if (c != null && c !== false && c !== '') children.push(c); };
  rest.forEach(add);
  if (!children.length) return `${indent}<${name}${a}/>`;
  if (children.every((c) => typeof c === 'string' || typeof c === 'number')) return `${indent}<${name}${a}>${children.map(escapeXml).join('')}</${name}>`;
  const inner = children.map((c) => (Array.isArray(c) ? xml(c, indent + '  ') : indent + '  ' + escapeXml(c))).filter(Boolean).join('\n');
  return `${indent}<${name}${a}>\n${inner}\n${indent}</${name}>`;
}

return { XmlError, unescapeXml, escapeXml, parseXml, local, kids, kid, textOf, xml };
})();
mods.qbxml = (function () {
// qbXML: the XML QuickBooks Desktop speaks. This file writes the requests
// Linkspan sends and turns QuickBooks' answers into plain JSON records.
// QuickBooks is strict about the order of elements, so every request lists
// its fields in the order of Intuit's qbXML reference (version 13.0).
const { parseXml, xml, kid, kids, textOf, local } = mods.xml;

class QbError extends Error {
  constructor(message, { code, raw } = {}) { super(message); this.code = code; this.raw = raw; }
}

const TYPES = ['customers', 'items', 'invoices', 'bills', 'payments'];
const DEFAULT_VERSION = '13.0';
const ITEM_KINDS = { ItemService: 'service', ItemNonInventory: 'non_inventory', ItemInventory: 'inventory', ItemOtherCharge: 'other_charge' };
const KIND_ELEMENT = Object.fromEntries(Object.entries(ITEM_KINDS).map(([k, v]) => [v, k]));

/* ------------------------------------------------------------ writing */
const opt = (name, value) => (value == null || value === '' ? undefined : [name, String(value)]);
const ref = (name, r) => {
  if (r == null) return undefined;
  if (typeof r === 'string') return /^[0-9A-F]+-\d+$/i.test(r) ? [name, ['ListID', r]] : [name, ['FullName', r]];
  if (r.id) return [name, ['ListID', r.id]];
  if (r.name) return [name, ['FullName', r.name]];
  return undefined;
};
const money = (n) => (n == null || n === '' ? undefined : Number(n).toFixed(2));
const qty = (n) => (n == null || n === '' ? undefined : String(Number(n)));
const price = (n) => (n == null || n === '' ? undefined : String(Math.round(Number(n) * 1e5) / 1e5));
const bool = (b) => (b == null ? undefined : b ? 'true' : 'false');
const address = (name, a) => (a && Object.values(a).some(Boolean) ? [name,
  opt('Addr1', a.line1), opt('Addr2', a.line2), opt('Addr3', a.line3),
  opt('City', a.city), opt('State', a.state), opt('PostalCode', a.postal_code), opt('Country', a.country)] : undefined);

/** Wraps request elements in a qbXML message. */
function message(requests, { version = DEFAULT_VERSION, onError = 'stopOnError' } = {}) {
  return `<?xml version="1.0" encoding="utf-8"?>\n<?qbxml version="${version}"?>\n${xml(['QBXML', ['QBXMLMsgsRq', { onError }, ...requests]])}`;
}

const QUERY = {
  customers: { rq: 'CustomerQueryRq', list: true },
  items: { rq: 'ItemQueryRq', list: true },
  invoices: { rq: 'InvoiceQueryRq', lines: true },
  bills: { rq: 'BillQueryRq', lines: true },
  payments: { rq: 'ReceivePaymentQueryRq', lines: true },
};

/**
 * A query for one type, changed since a time, read in pages with an iterator.
 * For lists (customers, items) the date is a direct child; for transactions it
 * sits in ModifiedDateRangeFilter.
 */
function queryRequest(type, { requestID, since, iteratorID, pageSize = 100 } = {}) {
  const q = QUERY[type];
  if (!q) throw new QbError(`Unknown type ${type}.`);
  const attrs = iteratorID ? { requestID, iterator: 'Continue', iteratorID } : { requestID, iterator: 'Start' };
  const body = [['MaxReturned', String(pageSize)]];
  if (q.list) {
    body.push(['ActiveStatus', 'All']);
    if (since) body.push(['FromModifiedDate', since]);
  } else {
    if (since) body.push(['ModifiedDateRangeFilter', ['FromModifiedDate', since]]);
    body.push(['IncludeLineItems', 'true']);
    if (type === 'invoices') body.push(['IncludeLinkedTxns', 'true']);
  }
  return [q.rq, attrs, ...body];
}

const LIST_DELETED = ['Customer', 'ItemService', 'ItemNonInventory', 'ItemInventory', 'ItemOtherCharge'];
const TXN_DELETED = ['Invoice', 'Bill', 'ReceivePayment'];
function deletedRequests({ listSince, txnSince } = {}) {
  return [
    ['ListDeletedQueryRq', { requestID: 'del-list' }, ...LIST_DELETED.map((t) => ['ListDelType', t]), listSince ? ['DeletedDateRangeFilter', ['FromDeletedDate', listSince]] : undefined],
    ['TxnDeletedQueryRq', { requestID: 'del-txn' }, ...TXN_DELETED.map((t) => ['TxnDelType', t]), txnSince ? ['DeletedDateRangeFilter', ['FromDeletedDate', txnSince]] : undefined],
  ];
}

const customerFields = (c) => [
  opt('Name', c.name), bool(c.is_active) && ['IsActive', bool(c.is_active)],
  opt('CompanyName', c.company_name), opt('FirstName', c.first_name), opt('LastName', c.last_name),
  address('BillAddress', c.billing_address), address('ShipAddress', c.shipping_address),
  opt('Phone', c.phone), opt('Email', c.email), opt('AccountNumber', c.account_number), opt('Notes', c.notes),
];

/** Builds the write request for a job. `current` is the cached record, for edits. */
function writeRequest(job, current) {
  const { type, op, input: d } = job;
  const requestID = job.id;
  if (type === 'customers' && op === 'create') return ['CustomerAddRq', { requestID }, ['CustomerAdd', ...customerFields(d)]];
  if (type === 'customers' && op === 'update') {
    const merged = { ...d };
    if (d.billing_address) merged.billing_address = { ...current.billing_address, ...d.billing_address };
    if (d.shipping_address) merged.shipping_address = { ...current.shipping_address, ...d.shipping_address };
    return ['CustomerModRq', { requestID }, ['CustomerMod', ['ListID', current.id], ['EditSequence', current.edit_sequence], ...customerFields(merged)]];
  }
  if (type === 'invoices' && op === 'create') return ['InvoiceAddRq', { requestID }, ['InvoiceAdd',
    ref('CustomerRef', d.customer), ref('TemplateRef', d.template), opt('TxnDate', d.date), opt('RefNumber', d.number),
    address('BillAddress', d.billing_address), opt('PONumber', d.po_number), ref('TermsRef', d.terms), opt('DueDate', d.due_date), opt('Memo', d.memo),
    ...d.lines.map((l) => ['InvoiceLineAdd', ref('ItemRef', l.item), opt('Desc', l.description), qty(l.quantity) && ['Quantity', qty(l.quantity)], price(l.rate) && ['Rate', price(l.rate)], money(l.amount) && ['Amount', money(l.amount)]]),
  ]];
  if (type === 'invoices' && op === 'update') return ['InvoiceModRq', { requestID }, ['InvoiceMod', ['TxnID', current.id], ['EditSequence', current.edit_sequence],
    opt('TxnDate', d.date), opt('RefNumber', d.number), opt('PONumber', d.po_number), opt('DueDate', d.due_date), opt('Memo', d.memo)]];
  if (type === 'bills' && op === 'create') return ['BillAddRq', { requestID }, ['BillAdd',
    ref('VendorRef', d.vendor), opt('TxnDate', d.date), opt('DueDate', d.due_date), opt('RefNumber', d.number), ref('TermsRef', d.terms), opt('Memo', d.memo),
    ...(d.expense_lines ?? []).map((l) => ['ExpenseLineAdd', ref('AccountRef', l.account), money(l.amount) && ['Amount', money(l.amount)], opt('Memo', l.memo), ref('CustomerRef', l.customer)]),
    ...(d.item_lines ?? []).map((l) => ['ItemLineAdd', ref('ItemRef', l.item), opt('Desc', l.description), qty(l.quantity) && ['Quantity', qty(l.quantity)], price(l.cost) && ['Cost', price(l.cost)], money(l.amount) && ['Amount', money(l.amount)], ref('CustomerRef', l.customer)]),
  ]];
  if (type === 'payments' && op === 'create') return ['ReceivePaymentAddRq', { requestID }, ['ReceivePaymentAdd',
    ref('CustomerRef', d.customer), opt('TxnDate', d.date), opt('RefNumber', d.number), ['TotalAmount', money(d.amount)],
    ref('PaymentMethodRef', d.method), opt('Memo', d.memo), ref('DepositToAccountRef', d.deposit_to),
    d.applied_to?.length ? d.applied_to.map((a) => ['AppliedToTxnAdd', ['TxnID', a.invoice_id], money(a.amount) && ['PaymentAmount', money(a.amount)]]) : ['IsAutoApply', 'true'],
  ]];
  if (type === 'items' && op === 'update') {
    const el = KIND_ELEMENT[current.type];
    if (!el) throw new QbError(`Linkspan can't change ${current.type} items yet.`);
    const head = [['ListID', current.id], ['EditSequence', current.edit_sequence], opt('Name', d.name), d.is_active == null ? undefined : ['IsActive', bool(d.is_active)]];
    let body;
    if (current.type === 'inventory') {
      body = [opt('SalesDesc', d.description), price(d.price) && ['SalesPrice', price(d.price)], opt('PurchaseDesc', d.purchase_description), price(d.cost) && ['PurchaseCost', price(d.cost)]];
    } else if (current.sales_and_purchase) {
      const sp = [opt('SalesDesc', d.description), price(d.price) && ['SalesPrice', price(d.price)], opt('PurchaseDesc', d.purchase_description), price(d.cost) && ['PurchaseCost', price(d.cost)]].filter(Boolean);
      body = [sp.length ? ['SalesAndPurchaseMod', ...sp] : undefined];
    } else {
      const so = [opt('Desc', d.description), price(d.price) && ['Price', price(d.price)]].filter(Boolean);
      body = [so.length ? ['SalesOrPurchaseMod', ...so] : undefined];
    }
    return [`${el}ModRq`, { requestID }, [`${el}Mod`, ...head, ...body]];
  }
  throw new QbError(`Linkspan can't ${op} ${type}.`);
}

/* ------------------------------------------------------------ reading */
const num = (el, name) => { const t = textOf(el, name); return t == null || t === '' ? null : Number(t); };
const str = (el, name) => textOf(el, name) ?? null;
const boolOf = (el, name) => { const t = textOf(el, name); return t == null ? null : t === 'true'; };
const refOf = (el, name) => { const r = kid(el, name); return r ? { id: str(r, 'ListID'), name: str(r, 'FullName') } : null; };
const addressOf = (el, name) => {
  const a = kid(el, name);
  if (!a) return null;
  return { line1: str(a, 'Addr1'), line2: str(a, 'Addr2'), line3: str(a, 'Addr3'), city: str(a, 'City'), state: str(a, 'State'), postal_code: str(a, 'PostalCode'), country: str(a, 'Country') };
};
const meta = (el, idName) => ({ id: str(el, idName), edit_sequence: str(el, 'EditSequence'), created_at: str(el, 'TimeCreated'), updated_at: str(el, 'TimeModified') });

function customerOf(el) {
  return { ...meta(el, 'ListID'), name: str(el, 'Name'), full_name: str(el, 'FullName'), is_active: boolOf(el, 'IsActive'),
    company_name: str(el, 'CompanyName'), first_name: str(el, 'FirstName'), last_name: str(el, 'LastName'),
    billing_address: addressOf(el, 'BillAddress'), shipping_address: addressOf(el, 'ShipAddress'),
    phone: str(el, 'Phone'), email: str(el, 'Email'), account_number: str(el, 'AccountNumber'),
    balance: num(el, 'Balance'), total_balance: num(el, 'TotalBalance'), notes: str(el, 'Notes') };
}
function itemOf(el) {
  const type = ITEM_KINDS[local(el.name).replace(/Ret$/, '')] ?? 'other';
  const so = kid(el, 'SalesOrPurchase'), sp = kid(el, 'SalesAndPurchase');
  const base = { ...meta(el, 'ListID'), type, name: str(el, 'Name'), full_name: str(el, 'FullName'), is_active: boolOf(el, 'IsActive') };
  if (type === 'inventory') return { ...base, description: str(el, 'SalesDesc'), price: num(el, 'SalesPrice'), purchase_description: str(el, 'PurchaseDesc'), cost: num(el, 'PurchaseCost'), quantity_on_hand: num(el, 'QuantityOnHand'), sales_and_purchase: true };
  if (sp) return { ...base, description: str(sp, 'SalesDesc'), price: num(sp, 'SalesPrice'), purchase_description: str(sp, 'PurchaseDesc'), cost: num(sp, 'PurchaseCost'), quantity_on_hand: null, sales_and_purchase: true };
  return { ...base, description: so ? str(so, 'Desc') : null, price: so ? num(so, 'Price') : null, purchase_description: null, cost: null, quantity_on_hand: null, sales_and_purchase: false };
}
function invoiceOf(el) {
  const total = (num(el, 'Subtotal') ?? 0) + (num(el, 'SalesTaxTotal') ?? 0);
  const paid = boolOf(el, 'IsPaid');
  return { ...meta(el, 'TxnID'), number: str(el, 'RefNumber'), customer: refOf(el, 'CustomerRef'), date: str(el, 'TxnDate'), due_date: str(el, 'DueDate'),
    po_number: str(el, 'PONumber'), memo: str(el, 'Memo'), subtotal: num(el, 'Subtotal'), sales_tax: num(el, 'SalesTaxTotal'), total: Math.round(total * 100) / 100,
    balance: num(el, 'BalanceRemaining'), status: paid ? 'paid' : 'open',
    lines: kids(el, 'InvoiceLineRet').map((l) => ({ id: str(l, 'TxnLineID'), item: refOf(l, 'ItemRef'), description: str(l, 'Desc'), quantity: num(l, 'Quantity'), rate: num(l, 'Rate'), amount: num(l, 'Amount') })) };
}
function billOf(el) {
  return { ...meta(el, 'TxnID'), number: str(el, 'RefNumber'), vendor: refOf(el, 'VendorRef'), date: str(el, 'TxnDate'), due_date: str(el, 'DueDate'), memo: str(el, 'Memo'),
    total: num(el, 'AmountDue'), balance: num(el, 'OpenAmount'), status: boolOf(el, 'IsPaid') ? 'paid' : 'open',
    expense_lines: kids(el, 'ExpenseLineRet').map((l) => ({ id: str(l, 'TxnLineID'), account: refOf(l, 'AccountRef'), amount: num(l, 'Amount'), memo: str(l, 'Memo'), customer: refOf(l, 'CustomerRef') })),
    item_lines: kids(el, 'ItemLineRet').map((l) => ({ id: str(l, 'TxnLineID'), item: refOf(l, 'ItemRef'), description: str(l, 'Desc'), quantity: num(l, 'Quantity'), cost: num(l, 'Cost'), amount: num(l, 'Amount'), customer: refOf(l, 'CustomerRef') })) };
}
function paymentOf(el) {
  return { ...meta(el, 'TxnID'), number: str(el, 'RefNumber'), customer: refOf(el, 'CustomerRef'), date: str(el, 'TxnDate'), amount: num(el, 'TotalAmount'),
    method: refOf(el, 'PaymentMethodRef'), memo: str(el, 'Memo'), unused_amount: num(el, 'UnusedPayment'),
    applied_to: kids(el, 'AppliedToTxnRet').map((a) => ({ invoice_id: str(a, 'TxnID'), number: str(a, 'RefNumber'), amount: num(a, 'Amount') == null ? null : Math.abs(num(a, 'Amount')) })) };
}
const READERS = { Customer: ['customers', customerOf], Invoice: ['invoices', invoiceOf], Bill: ['bills', billOf], ReceivePayment: ['payments', paymentOf] };
for (const k of Object.keys(ITEM_KINDS)) READERS[k] = ['items', itemOf];
READERS.ItemGroup = ['items', null]; READERS.ItemDiscount = ['items', null]; READERS.ItemSubtotal = ['items', null]; READERS.ItemPayment = ['items', null]; READERS.ItemSalesTax = ['items', null]; READERS.ItemSalesTaxGroup = ['items', null]; READERS.ItemFixedAsset = ['items', null];

/** Reads a whole qbXML response into its parts, one per request. */
function readResponse(text) {
  let doc;
  try { doc = parseXml(text); } catch (e) { throw new QbError(`QuickBooks sent back something Linkspan couldn't read: ${e.message}`); }
  const msgs = kid(doc, 'QBXMLMsgsRs');
  if (!msgs) throw new QbError('QuickBooks sent back a response with no messages.');
  return kids(msgs).map((rs) => {
    const a = rs.attrs;
    const records = [];
    const deleted = [];
    for (const c of rs.children) {
      const n = local(c.name);
      if (n === 'ListDeletedRet' || n === 'TxnDeletedRet') { deleted.push({ kind: str(c, n === 'ListDeletedRet' ? 'ListDelType' : 'TxnDelType'), id: str(c, n === 'ListDeletedRet' ? 'ListID' : 'TxnID'), deleted_at: str(c, 'TimeDeleted') }); continue; }
      const r = READERS[n.replace(/Ret$/, '')];
      if (r && r[1]) records.push({ type: r[0], record: r[1](c) });
    }
    return { name: local(rs.name), requestID: a.requestID ?? null, code: Number(a.statusCode ?? 0), severity: a.statusSeverity ?? 'Info', message: a.statusMessage ?? '',
      remaining: a.iteratorRemainingCount == null ? null : Number(a.iteratorRemainingCount), iteratorID: a.iteratorID ?? null, records, deleted };
  });
}

/* ------------------------------------------------------------ errors in plain words */
const DELETED_KIND = { Customer: 'customers', ItemService: 'items', ItemNonInventory: 'items', ItemInventory: 'items', ItemOtherCharge: 'items', Invoice: 'invoices', Bill: 'bills', ReceivePayment: 'payments' };
const deletedType = (kind) => DELETED_KIND[kind] ?? null;

/** Turns a QuickBooks status into a sentence a person can act on. */
function explain(code, message, { thing } = {}) {
  const m = String(message ?? '');
  let x;
  if (code === 3140 && (x = m.match(/reference to QuickBooks (.+?) "(.*?)"/i))) return `The ${x[1].toLowerCase()} "${x[2]}" doesn't exist in this company file. Create it first, or pass its id.`;
  if (code === 3140) return `Something this ${thing ?? 'record'} points to doesn't exist in this company file. Check the names and ids you sent.`;
  if (code === 3100 && (x = m.match(/name "(.*?)"/i))) return `"${x[1]}" is already used in this company file. QuickBooks names must be unique, even across customers, vendors and employees.`;
  if (code === 3100) return 'That name is already used in this company file. QuickBooks names must be unique, even across customers, vendors and employees.';
  if (code === 3200) return 'This record was changed in QuickBooks after Linkspan last read it. Linkspan reads it again on the next sync; send your change again after that.';
  if (code === 3120 || code === 3000) return 'QuickBooks can\'t find that record. It may have been deleted in QuickBooks.';
  if (code === 3170 || code === 3175 || code === 3176) return 'QuickBooks wouldn\'t change it: someone may have it open, or it\'s in a closed accounting period.';
  if (code === 3180) return `QuickBooks couldn't save it. It said: ${m}`;
  if (code === 3250) return 'That feature isn\'t turned on in this company file, or this edition of QuickBooks doesn\'t have it.';
  if (code === 3260) return 'The QuickBooks user Linkspan signs in as isn\'t allowed to do that. Give it more access in QuickBooks under Company > Users.';
  if (code === 3270) return `Something QuickBooks needs is missing. It said: ${m}`;
  return `QuickBooks said: ${m || 'no reason given'} (code ${code}).`;
}

/** Web Connector errors (hresult codes) in plain words. */
const HRESULT = {
  '0x80040400': 'QuickBooks couldn\'t read a request. This is a Linkspan bug; please report it with the request.',
  '0x80040401': 'QuickBooks ran out of memory reading a request.',
  '0x80040408': 'The Web Connector couldn\'t start QuickBooks. Open QuickBooks and the company file, then run the sync again.',
  '0x80040410': 'The company file is open in a mode that blocks other apps. In QuickBooks, switch to multi-user mode or close other windows, then run the sync again.',
  '0x80040416': 'A different company file is open in QuickBooks. Open the one this connection is for.',
  '0x8004041A': 'This company file doesn\'t allow Linkspan to sign in. In QuickBooks, go to Edit > Preferences > Integrated Applications and allow it.',
  '0x8004041D': 'This company file doesn\'t allow Linkspan to sign in. In QuickBooks, go to Edit > Preferences > Integrated Applications and allow it.',
  '0x80040420': 'QuickBooks needs an administrator to approve Linkspan once. Sign in to QuickBooks as the admin and run the sync.',
  '0x80040422': 'This version of QuickBooks needs a newer setting. Try running the Web Connector as administrator.',
};
function explainHresult(hresult, message) {
  const k = Object.keys(HRESULT).find((h) => h.toLowerCase() === String(hresult ?? '').toLowerCase());
  return k ? HRESULT[k] : `The Web Connector reported ${hresult || 'an error'}: ${message || 'no reason given'}`;
}

return { QbError, TYPES, DEFAULT_VERSION, money, message, queryRequest, LIST_DELETED, TXN_DELETED, deletedRequests, writeRequest, customerOf, itemOf, invoiceOf, billOf, paymentOf, readResponse, deletedType, explain, explainHresult };
})();
mods.store = (function () {
// What Linkspan keeps: your QuickBooks connections, a copy of each company
// file's customers, items, invoices, bills and payments, the write jobs waiting
// for the Web Connector, and API keys (only their fingerprints).
// The store itself never touches the disk: `persist` does, so the demo can
// keep everything in memory. See FileStore at the bottom.
const { TYPES } = mods.qbxml;

class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const rand = (n) => { const b = new Uint8Array(n); globalThis.crypto.getRandomValues(b); return b; };
const b32 = 'abcdefghijkmnpqrstuvwxyz23456789';
const randomId = (prefix, n = 12) => `${prefix}_${Array.from(rand(n), (x) => b32[x % b32.length]).join('')}`;
const guid = () => {
  const h = Array.from(rand(16), (x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();
  return `{${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89AB'[parseInt(h[16], 16) % 4]}${h.slice(17, 20)}-${h.slice(20, 32)}}`;
};
const line = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

const JOB_KEEP_DAYS = 30;
const DAY = 864e5;

class Store {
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
const singular = (t) => ({ customers: 'customer', items: 'item', invoices: 'invoice', bills: 'bill', payments: 'payment' })[t] ?? t;
/** A record as the API shows it: without Linkspan's own bookkeeping. */
function publicRecord(r) {
  const { sales_and_purchase, ...rest } = r;
  return rest;
}

/** Keeps the store in files: linkspan.json for settings, one file per connection. */
async function fileStore(dir, opts = {}) {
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

return { InputError, randomId, guid, JOB_KEEP_DAYS, Store, singular, publicRecord, fileStore };
})();
mods.validate = (function () {
// Checks what an app sends before it's queued, so mistakes show up at once
// with a clear message, not hours later when the Web Connector runs.
// The length limits are QuickBooks Desktop's own.
const { InputError } = mods.store;

const LIMITS = {
  name: 41, company_name: 41, first_name: 25, last_name: 25, phone: 21, email: 1023, account_number: 99, notes: 4095,
  line1: 41, line2: 41, line3: 41, city: 31, state: 21, postal_code: 13, country: 31,
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function text(where, field, v, max, { required } = {}) {
  if (v == null || v === '') { if (required) throw new InputError(`${where} needs ${field}.`); return undefined; }
  if (typeof v !== 'string' && typeof v !== 'number') throw new InputError(`${where}: ${field} should be text.`);
  const s = String(v).trim();
  if (s.length > max) throw new InputError(`${where}: ${field} can be at most ${max} characters in QuickBooks; this one has ${s.length}.`);
  return s;
}
function amount(where, field, v, { required, positive } = {}) {
  if (v == null || v === '') { if (required) throw new InputError(`${where} needs ${field}.`); return undefined; }
  const n = Number(v);
  if (!Number.isFinite(n)) throw new InputError(`${where}: ${field} should be a number, such as 120.50.`);
  if (positive && n <= 0) throw new InputError(`${where}: ${field} should be more than 0.`);
  if (Math.abs(n) >= 1e12) throw new InputError(`${where}: ${field} is too large.`);
  return n;
}
function date(where, field, v) {
  if (v == null || v === '') return undefined;
  if (!DATE.test(String(v)) || Number.isNaN(Date.parse(v))) throw new InputError(`${where}: ${field} should be a date like 2026-12-31.`);
  return String(v);
}
function reference(where, field, v, { required } = {}) {
  if (v == null || v === '') { if (required) throw new InputError(`${where} needs ${field}: its QuickBooks id, or its full name.`); return undefined; }
  if (typeof v === 'string') return text(where, field, v, 209);
  if (typeof v === 'object' && (v.id || v.name)) return v.id ? { id: text(where, `${field}.id`, v.id, 36) } : { name: text(where, `${field}.name`, v.name, 209) };
  throw new InputError(`${where}: ${field} should be an id, a full name, or { "id": ... } or { "name": ... }.`);
}
function address(where, a) {
  if (a == null) return undefined;
  if (typeof a !== 'object') throw new InputError(`${where}: the address should be an object with line1, city, state, postal_code and country.`);
  const out = {};
  for (const k of ['line1', 'line2', 'line3', 'city', 'state', 'postal_code', 'country']) { const v = text(where, `address ${k}`, a[k], LIMITS[k]); if (v !== undefined) out[k] = v; }
  return out;
}
function onlyKnown(where, b, known) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new InputError('Send a JSON object.');
  const extra = Object.keys(b).filter((k) => !known.includes(k));
  if (extra.length) throw new InputError(`${where}: Linkspan doesn't know ${extra.map((x) => `"${x}"`).join(', ')}. It takes ${known.join(', ')}.`);
}
const strip = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

const CUSTOMER = ['name', 'company_name', 'first_name', 'last_name', 'email', 'phone', 'account_number', 'notes', 'billing_address', 'shipping_address', 'is_active'];
function customer(b, { create }) {
  const W = create ? 'A new customer' : 'A customer change';
  onlyKnown(W, b, CUSTOMER);
  const out = strip({
    name: text(W, 'name', b.name, LIMITS.name, { required: create }), company_name: text(W, 'company_name', b.company_name, LIMITS.company_name),
    first_name: text(W, 'first_name', b.first_name, LIMITS.first_name), last_name: text(W, 'last_name', b.last_name, LIMITS.last_name),
    email: text(W, 'email', b.email, LIMITS.email), phone: text(W, 'phone', b.phone, LIMITS.phone), account_number: text(W, 'account_number', b.account_number, LIMITS.account_number),
    notes: text(W, 'notes', b.notes, LIMITS.notes), billing_address: address(W, b.billing_address), shipping_address: address(W, b.shipping_address),
    is_active: b.is_active == null ? undefined : Boolean(b.is_active),
  });
  if (out.name && /:/.test(out.name)) throw new InputError(`${W}: QuickBooks uses ":" for sub-customers, so a name can't contain it.`);
  if (!create && !Object.keys(out).length) throw new InputError('Send at least one field to change.');
  return out;
}

const INVOICE = ['customer', 'date', 'due_date', 'number', 'po_number', 'memo', 'terms', 'template', 'billing_address', 'lines'];
function invoice(b, { create }) {
  const W = create ? 'A new invoice' : 'An invoice change';
  if (!create) {
    onlyKnown(W, b, ['date', 'due_date', 'number', 'po_number', 'memo']);
    const out = strip({ date: date(W, 'date', b.date), due_date: date(W, 'due_date', b.due_date), number: text(W, 'number', b.number, 11), po_number: text(W, 'po_number', b.po_number, 25), memo: text(W, 'memo', b.memo, 4095) });
    if (!Object.keys(out).length) throw new InputError('Send at least one field to change: date, due_date, number, po_number or memo. To change the lines, void the invoice in QuickBooks and create a new one.');
    return out;
  }
  onlyKnown(W, b, INVOICE);
  if (!Array.isArray(b.lines) || !b.lines.length) throw new InputError('A new invoice needs lines: [{ "item": "Consulting", "quantity": 2, "rate": 150 }].');
  if (b.lines.length > 500) throw new InputError('An invoice can have at most 500 lines here.');
  return strip({
    customer: reference(W, 'customer', b.customer, { required: true }), date: date(W, 'date', b.date), due_date: date(W, 'due_date', b.due_date),
    number: text(W, 'number', b.number, 11), po_number: text(W, 'po_number', b.po_number, 25), memo: text(W, 'memo', b.memo, 4095),
    terms: reference(W, 'terms', b.terms), template: reference(W, 'template', b.template), billing_address: address(W, b.billing_address),
    lines: b.lines.map((l, i) => {
      const L = `Line ${i + 1} of the invoice`;
      onlyKnown(L, l, ['item', 'description', 'quantity', 'rate', 'amount']);
      const out = strip({ item: reference(L, 'item', l.item), description: text(L, 'description', l.description, 4095), quantity: amount(L, 'quantity', l.quantity), rate: amount(L, 'rate', l.rate), amount: amount(L, 'amount', l.amount) });
      if (!out.item && !out.description) throw new InputError(`${L} needs an item, or at least a description.`);
      return out;
    }),
  });
}

function bill(b) {
  const W = 'A new bill';
  onlyKnown(W, b, ['vendor', 'date', 'due_date', 'number', 'memo', 'terms', 'expense_lines', 'item_lines']);
  const ex = b.expense_lines ?? [], it = b.item_lines ?? [];
  if (!Array.isArray(ex) || !Array.isArray(it)) throw new InputError(`${W}: expense_lines and item_lines should be lists.`);
  if (!ex.length && !it.length) throw new InputError('A new bill needs expense_lines or item_lines: [{ "account": "Utilities", "amount": 240 }].');
  return strip({
    vendor: reference(W, 'vendor', b.vendor, { required: true }), date: date(W, 'date', b.date), due_date: date(W, 'due_date', b.due_date),
    number: text(W, 'number', b.number, 20), memo: text(W, 'memo', b.memo, 4095), terms: reference(W, 'terms', b.terms),
    expense_lines: ex.map((l, i) => { const L = `Expense line ${i + 1}`; onlyKnown(L, l, ['account', 'amount', 'memo', 'customer']); return strip({ account: reference(L, 'account', l.account, { required: true }), amount: amount(L, 'amount', l.amount, { required: true }), memo: text(L, 'memo', l.memo, 4095), customer: reference(L, 'customer', l.customer) }); }),
    item_lines: it.map((l, i) => { const L = `Item line ${i + 1}`; onlyKnown(L, l, ['item', 'description', 'quantity', 'cost', 'amount', 'customer']); return strip({ item: reference(L, 'item', l.item, { required: true }), description: text(L, 'description', l.description, 4095), quantity: amount(L, 'quantity', l.quantity), cost: amount(L, 'cost', l.cost), amount: amount(L, 'amount', l.amount), customer: reference(L, 'customer', l.customer) }); }),
  });
}

function payment(b) {
  const W = 'A new payment';
  onlyKnown(W, b, ['customer', 'date', 'number', 'amount', 'method', 'memo', 'deposit_to', 'applied_to']);
  const applied = b.applied_to ?? [];
  if (!Array.isArray(applied)) throw new InputError(`${W}: applied_to should be a list of { "invoice_id": ..., "amount": ... }.`);
  const out = strip({
    customer: reference(W, 'customer', b.customer, { required: true }), date: date(W, 'date', b.date), number: text(W, 'number', b.number, 20),
    amount: amount(W, 'amount', b.amount, { required: true, positive: true }), method: reference(W, 'method', b.method), memo: text(W, 'memo', b.memo, 4095),
    deposit_to: reference(W, 'deposit_to', b.deposit_to),
    applied_to: applied.length ? applied.map((a, i) => { const L = `Payment application ${i + 1}`; onlyKnown(L, a, ['invoice_id', 'amount']); return strip({ invoice_id: text(L, 'invoice_id', a.invoice_id, 36, { required: true }), amount: amount(L, 'amount', a.amount, { positive: true }) }); }) : undefined,
  });
  const sum = (out.applied_to ?? []).reduce((s, a) => s + (a.amount ?? 0), 0);
  if (sum - out.amount > 0.005) throw new InputError(`${W}: the amounts applied to invoices (${sum.toFixed(2)}) add up to more than the payment (${out.amount.toFixed(2)}).`);
  return out;
}

function item(b) {
  const W = 'An item change';
  onlyKnown(W, b, ['name', 'is_active', 'description', 'price', 'purchase_description', 'cost']);
  const out = strip({ name: text(W, 'name', b.name, 31), is_active: b.is_active == null ? undefined : Boolean(b.is_active), description: text(W, 'description', b.description, 4095),
    price: amount(W, 'price', b.price), purchase_description: text(W, 'purchase_description', b.purchase_description, 4095), cost: amount(W, 'cost', b.cost) });
  if (!Object.keys(out).length) throw new InputError('Send at least one field to change: name, is_active, description, price, purchase_description or cost.');
  return out;
}

/** What each type allows, and the cleaned-up input for a job. */
function validate(type, op, body) {
  if (type === 'customers' && (op === 'create' || op === 'update')) return customer(body, { create: op === 'create' });
  if (type === 'invoices' && (op === 'create' || op === 'update')) return invoice(body, { create: op === 'create' });
  if (type === 'bills' && op === 'create') return bill(body);
  if (type === 'payments' && op === 'create') return payment(body);
  if (type === 'items' && op === 'update') return item(body);
  const what = { 'items:create': 'Create items in QuickBooks itself for now; Linkspan can change their name, price, cost and descriptions.', 'bills:update': 'Change bills in QuickBooks itself for now.', 'payments:update': 'Change payments in QuickBooks itself for now.' }[`${type}:${op}`];
  throw new InputError(what ?? `Linkspan can't ${op} ${type}.`, 405);
}

return { validate };
})();
mods.sync = (function () {
// One Web Connector session: what to send QuickBooks next, and what to do with
// each answer. A session sends waiting changes first, then asks for everything
// that changed since the last sync, then what was deleted.
const { message, queryRequest, deletedRequests, writeRequest, readResponse, explain, deletedType, TYPES, DEFAULT_VERSION, QbError } = mods.qbxml;
const { publicRecord, randomId } = mods.store;

/** Picks the qbXML version to speak: ours, or the company's if it's older. */
function versionFor(major, minor) {
  const m = Number(major);
  if (!Number.isFinite(m) || m <= 0) return DEFAULT_VERSION;
  if (m > 13) return DEFAULT_VERSION;
  return `${m}.${Number(minor) || 0}`;
}

function beginSession(store, conn) {
  const jobs = store.queued(conn.id).map((j) => ({ kind: 'job', jobId: j.id }));
  const steps = [...jobs, ...TYPES.map((type) => ({ kind: 'query', type, iteratorID: null, newest: null, pages: 0 })), { kind: 'deleted' }];
  return { ticket: randomId('tkt', 20), connId: conn.id, steps, done: 0, total: steps.length, startedAt: store.now(), sent: null, error: '', counts: { written: 0, failed: 0, read: 0, deleted: 0 }, finished: [] };
}

/** The next qbXML request, or null when the session has nothing left to do. */
function nextRequest(store, s, { version = DEFAULT_VERSION } = {}) {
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
function takeResponse(store, s, text) {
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

function progress(s) {
  if (!s.steps.length) return 100;
  return Math.max(1, Math.min(99, Math.floor((s.done / s.total) * 100)));
}



return { versionFor, beginSession, nextRequest, takeResponse, progress };
})();
mods.qbwc = (function () {
// The QuickBooks Web Connector side: the SOAP service the Web Connector calls
// every few minutes on your customer's computer, and the .qwc file they open
// once to set it up. Intuit's Web Connector programmer's guide describes the
// methods; this file answers each one.
const { parseXml, kid, kids, textOf, local, escapeXml, xml } = mods.xml;
const { beginSession, nextRequest, takeResponse, versionFor } = mods.sync;
const { explainHresult } = mods.qbxml;

const NS = 'http://developer.intuit.com/';
const SERVER_VERSION = 'Linkspan 1.0.0';
const SESSION_MS = 30 * 60e3;

class SoapError extends Error {}

function envelope(method, inner) {
  return `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">
  <soap:Body>
    <${method}Response xmlns="${NS}">
      ${inner}
    </${method}Response>
  </soap:Body>
</soap:Envelope>`;
}
const result = (method, value) => envelope(method, `<${method}Result>${escapeXml(value)}</${method}Result>`);
const arrayResult = (method, values) => envelope(method, `<${method}Result>${values.map((v) => `<string>${escapeXml(v)}</string>`).join('')}</${method}Result>`);
function soapFault(message) {
  return `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><soap:Fault><faultcode>soap:Client</faultcode><faultstring>${escapeXml(message)}</faultstring></soap:Fault></soap:Body></soap:Envelope>`;
}

/** Reads a SOAP call into its method name and parameters. */
function readCall(text) {
  let doc;
  try { doc = parseXml(text); } catch (e) { throw new SoapError(`That isn't a SOAP message: ${e.message}`); }
  if (local(doc.name) !== 'Envelope') throw new SoapError('That isn\'t a SOAP envelope.');
  const body = kid(doc, 'Body');
  const call = kids(body)[0];
  if (!call) throw new SoapError('The SOAP body is empty.');
  const params = {};
  for (const c of call.children) params[local(c.name)] = c.text;
  return { method: local(call.name), params };
}

/**
 * Keeps Web Connector sessions and answers its calls.
 * `checkPassword(conn, password)` says whether a password is right.
 * `onFinished(conn, session)` hears about every session that ends, with the jobs it finished.
 */
function webConnector(store, { checkPassword, onFinished = () => {}, onJob = () => {} } = {}) {
  const sessions = new Map();
  const get = (ticket) => {
    const s = sessions.get(String(ticket ?? ''));
    if (!s || store.now() - s.touched > SESSION_MS) return null;
    s.touched = store.now();
    return s;
  };
  const tidy = () => { for (const [k, s] of sessions) if (store.now() - s.touched > SESSION_MS) sessions.delete(k); };
  const conn = (s) => store.connections.find((c) => c.id === s.connId);
  const flushJobs = (s) => { while (s.finished.length) onJob(s.finished.shift()); };
  const end = (s, error) => {
    const c = conn(s);
    sessions.delete(s.ticket);
    if (!c) return;
    c.syncing = false;
    if (error) { c.lastError = error; store.note(c.id, error, 'error'); }
    else {
      c.lastSyncAt = store.iso();
      c.lastError = s.error || '';
      const n = s.counts;
      store.note(c.id, `Synced: ${n.written} change${n.written === 1 ? '' : 's'} written${n.failed ? `, ${n.failed} refused` : ''}, ${n.read} record${n.read === 1 ? '' : 's'} read${n.deleted ? `, ${n.deleted} deleted` : ''}.`);
    }
    store.saveConfig();
    store.saveConnection(c.id);
    flushJobs(s);
    onFinished(c, s);
  };

  async function call(method, p) {
    tidy();
    switch (method) {
      case 'serverVersion': return result('serverVersion', SERVER_VERSION);
      case 'clientVersion': return result('clientVersion', '');
      case 'authenticate': {
        const c = store.byUsername(String(p.strUserName ?? ''));
        if (!c || !(await checkPassword(c, String(p.strPassword ?? '')))) return arrayResult('authenticate', ['', 'nvu']);
        c.lastPollAt = store.iso();
        store.saveConfig();
        if (c.paused) return arrayResult('authenticate', ['', 'none']);
        const busy = [...sessions.values()].some((s) => s.connId === c.id);
        if (busy) return arrayResult('authenticate', ['', 'busy']);
        const s = beginSession(store, c);
        s.touched = store.now();
        sessions.set(s.ticket, s);
        c.syncing = true;
        return arrayResult('authenticate', [s.ticket, '']);
      }
      case 'sendRequestXML': {
        const s = get(p.ticket);
        if (!s) return result('sendRequestXML', '');
        const c = conn(s);
        if (p.strCompanyFileName) c.companyFile = String(p.strCompanyFileName).slice(0, 300);
        if (p.qbXMLCountry) c.country = String(p.qbXMLCountry).slice(0, 4);
        if (p.strHCPResponse) { const m = String(p.strHCPResponse).match(/<ProductName>([^<]*)<\/ProductName>/); if (m) c.qbVersion = m[1].slice(0, 80); }
        if (p.qbXMLMajorVers) s.version = versionFor(p.qbXMLMajorVers, p.qbXMLMinorVers);
        const rq = nextRequest(store, s, { version: s.version });
        flushJobs(s);
        if (rq == null) { s.lastMessage = 'Nothing left to do.'; return result('sendRequestXML', ''); }
        return result('sendRequestXML', rq);
      }
      case 'receiveResponseXML': {
        const s = get(p.ticket);
        if (!s) return result('receiveResponseXML', '-101');
        if (p.hresult) {
          s.lastMessage = explainHresult(p.hresult, p.message);
          s.failed = true;
          return result('receiveResponseXML', '-101');
        }
        const pct = takeResponse(store, s, String(p.response ?? ''));
        flushJobs(s);
        return result('receiveResponseXML', String(pct));
      }
      case 'connectionError': {
        const s = get(p.ticket);
        if (s) end(s, explainHresult(p.hresult, p.message));
        return result('connectionError', 'done');
      }
      case 'getLastError': {
        const s = get(p.ticket);
        return result('getLastError', s?.lastMessage || 'Linkspan lost track of this session. It starts again on the next run.');
      }
      case 'closeConnection': {
        const s = get(p.ticket);
        if (s) end(s, s.failed ? s.lastMessage : '');
        return result('closeConnection', 'Linkspan sync finished.');
      }
      default: throw new SoapError(`Linkspan doesn't have a method called ${method}.`);
    }
  }
  return {
    sessions,
    async handle(text) {
      try { const { method, params } = readCall(text); return await call(method, params); } catch (e) { if (e instanceof SoapError) return soapFault(e.message); throw e; }
    },
    call,
  };
}

/** The .qwc file your customer opens in the Web Connector. */
function qwcFile(conn, { appUrl, supportUrl }) {
  return `<?xml version="1.0"?>\n${xml(['QBWCXML',
    ['AppName', `Linkspan: ${conn.name}`.slice(0, 120)],
    ['AppID', ''],
    ['AppURL', appUrl],
    ['AppDescription', 'Keeps this QuickBooks company file in sync with Linkspan, so apps can read and write it through a REST API.'],
    ['AppSupport', supportUrl],
    ['UserName', conn.username],
    ['OwnerID', conn.ownerId],
    ['FileID', conn.fileId],
    ['QBType', 'QBFS'],
    ['Scheduler', ['RunEveryNMinutes', String(conn.minutes)]],
    ['IsReadOnly', 'false'],
  ])}\n`;
}

/** A WSDL for the service, for SOAP tools. The Web Connector itself doesn't need it. */
function wsdl(location) {
  const ops = {
    serverVersion: [], clientVersion: ['strVersion'], authenticate: ['strUserName', 'strPassword'],
    sendRequestXML: ['ticket', 'strHCPResponse', 'strCompanyFileName', 'qbXMLCountry', 'qbXMLMajorVers:int', 'qbXMLMinorVers:int'],
    receiveResponseXML: ['ticket', 'response', 'hresult', 'message'], connectionError: ['ticket', 'hresult', 'message'], getLastError: ['ticket'], closeConnection: ['ticket'],
  };
  const results = { authenticate: 'tns:ArrayOfString', receiveResponseXML: 's:int' };
  const el = (name, params) => `<s:element name="${name}"><s:complexType><s:sequence>${params.map((p) => { const [n, t] = p.split(':'); return `<s:element minOccurs="${t ? 1 : 0}" maxOccurs="1" name="${n}" type="s:${t || 'string'}"/>`; }).join('')}</s:sequence></s:complexType></s:element>`;
  const types = Object.entries(ops).map(([m, ps]) => el(m, ps) + `<s:element name="${m}Response"><s:complexType><s:sequence><s:element minOccurs="0" maxOccurs="1" name="${m}Result" type="${results[m] ?? 's:string'}"/></s:sequence></s:complexType></s:element>`).join('');
  return `<?xml version="1.0" encoding="utf-8"?>
<wsdl:definitions xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:s="http://www.w3.org/2001/XMLSchema" xmlns:tns="${NS}" xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" targetNamespace="${NS}">
<wsdl:types><s:schema elementFormDefault="qualified" targetNamespace="${NS}"><s:complexType name="ArrayOfString"><s:sequence><s:element minOccurs="0" maxOccurs="unbounded" name="string" nillable="true" type="s:string"/></s:sequence></s:complexType>${types}</s:schema></wsdl:types>
${Object.keys(ops).map((m) => `<wsdl:message name="${m}SoapIn"><wsdl:part name="parameters" element="tns:${m}"/></wsdl:message><wsdl:message name="${m}SoapOut"><wsdl:part name="parameters" element="tns:${m}Response"/></wsdl:message>`).join('\n')}
<wsdl:portType name="QBWebConnectorSvcSoap">${Object.keys(ops).map((m) => `<wsdl:operation name="${m}"><wsdl:input message="tns:${m}SoapIn"/><wsdl:output message="tns:${m}SoapOut"/></wsdl:operation>`).join('')}</wsdl:portType>
<wsdl:binding name="QBWebConnectorSvcSoap" type="tns:QBWebConnectorSvcSoap"><soap:binding transport="http://schemas.xmlsoap.org/soap/http"/>${Object.keys(ops).map((m) => `<wsdl:operation name="${m}"><soap:operation soapAction="${NS}${m}" style="document"/><wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation>`).join('')}</wsdl:binding>
<wsdl:service name="QBWebConnectorSvc"><wsdl:port name="QBWebConnectorSvcSoap" binding="tns:QBWebConnectorSvcSoap"><soap:address location="${escapeXml(location)}"/></wsdl:port></wsdl:service>
</wsdl:definitions>
`;
}

/** Builds a SOAP call the way the Web Connector does. Used by the tests and the demo's pretend Web Connector. */
function soapCall(method, params = {}) {
  const inner = Object.entries(params).map(([k, v]) => `<${k}>${escapeXml(v)}</${k}>`).join('');
  return `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${method} xmlns="${NS}">${inner}</${method}></soap:Body></soap:Envelope>`;
}
/** Reads a SOAP response's result: a string, or a list of strings. */
function soapResult(text) {
  const doc = parseXml(text);
  const body = kid(doc, 'Body');
  const resp = kids(body)[0];
  if (local(resp.name) === 'Fault') throw new SoapError(textOf(resp, 'faultstring'));
  const r = kids(resp)[0];
  const strings = kids(r, 'string');
  return strings.length ? strings.map((x) => x.text) : (r?.text ?? '');
}

return { SERVER_VERSION, SoapError, soapFault, readCall, webConnector, qwcFile, wsdl, soapCall, soapResult };
})();
mods.sim = (function () {
// A pretend QuickBooks company file that answers qbXML. The tests and the demo
// use it in place of QuickBooks Desktop, which only runs on Windows. It knows
// the requests Linkspan sends and the main errors QuickBooks gives, and it is
// strict about required fields and references, like QuickBooks.
const { parseXml, kid, kids, textOf, local, xml } = mods.xml;
const { soapCall, soapResult } = mods.qbwc;

const pad = (n, w = 2) => String(n).padStart(w, '0');
const qbTime = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+00:00`; };
const today = (ms) => qbTime(ms).slice(0, 10);
const m2 = (n) => (Math.round(Number(n) * 100) / 100).toFixed(2);

function sampleCompany() {
  return {
    name: 'Harbor Supply Co. (sample)',
    customers: [
      { name: 'Harbor Supply Co.', company: 'Harbor Supply Co.', first: 'Dana', last: 'Okafor', email: 'ap@harborsupply.example', phone: '555-0142', addr: { Addr1: '18 Wharf Road', City: 'Portland', State: 'ME', PostalCode: '04101', Country: 'USA' } },
      { name: 'Birch & Pine Builders', company: 'Birch & Pine Builders LLC', first: 'Sam', last: 'Reyes', email: 'office@birchpine.example', phone: '555-0177' },
      { name: 'Lakeview Dental', company: 'Lakeview Dental Group', email: 'billing@lakeviewdental.example' },
      { name: 'Northwind Canoe Co.', company: 'Northwind Canoe Co.', first: 'Priya', last: 'Nair', email: 'priya@northwind.example' },
    ],
    vendors: ['Granite Freight', 'City Water & Power', 'Office Depot'],
    accounts: ['Utilities', 'Freight and Delivery', 'Office Supplies', 'Checking', 'Undeposited Funds', 'Sales', 'Cost of Goods Sold', 'Inventory Asset'],
    methods: ['Check', 'Cash', 'ACH', 'Visa'],
    items: [
      { kind: 'ItemService', name: 'Consulting', desc: 'Consulting, per hour', price: 150 },
      { kind: 'ItemService', name: 'Installation', desc: 'On-site installation', price: 95, both: true, cost: 60 },
      { kind: 'ItemInventory', name: 'Marine Rope 50ft', desc: '50 ft braided marine rope', price: 42.5, cost: 21, qty: 140 },
      { kind: 'ItemInventory', name: 'Dock Cleat', desc: 'Stainless dock cleat, 8 in', price: 18, cost: 7.25, qty: 600 },
      { kind: 'ItemNonInventory', name: 'Freight', desc: 'Freight charge', price: 0 },
    ],
    invoices: [
      { customer: 'Harbor Supply Co.', number: 'INV-1040', date: '2026-11-18', due: '2026-12-18', lines: [['Marine Rope 50ft', 20, 42.5], ['Dock Cleat', 100, 18]], paid: true },
      { customer: 'Harbor Supply Co.', number: 'INV-1042', date: '2026-12-02', due: '2027-01-01', lines: [['Consulting', 8, 150], ['Installation', 12, 95], ['Dock Cleat', 100, 18]] },
      { customer: 'Birch & Pine Builders', number: 'INV-1043', date: '2026-12-05', due: '2027-01-04', lines: [['Consulting', 6, 150]] },
      { customer: 'Lakeview Dental', number: 'INV-1044', date: '2026-12-09', due: '2027-01-08', lines: [['Installation', 4, 95], ['Freight', 1, 60]] },
    ],
    bills: [
      { vendor: 'Granite Freight', number: 'GF-8812', date: '2026-12-01', due: '2026-12-31', expenses: [['Freight and Delivery', 640]] },
      { vendor: 'City Water & Power', number: 'NOV-26', date: '2026-12-03', due: '2026-12-20', expenses: [['Utilities', 212.4]] },
    ],
    payments: [{ customer: 'Harbor Supply Co.', number: '4471', date: '2026-12-01', amount: 2650, method: 'Check', applyTo: 'INV-1040' }],
  };
}

class SimQuickBooks {
  constructor({ company = sampleCompany(), now = () => Date.now(), product = 'QuickBooks Desktop Pro 2024 (pretend)' } = {}) {
    this.now = now;
    this.product = product;
    this.seq = 1;
    this.tick = 0;
    this.lists = { Customer: [], Vendor: [], Account: [], PaymentMethod: [], Item: [] };
    this.txns = { Invoice: [], Bill: [], ReceivePayment: [] };
    this.deleted = [];
    this.iterators = new Map();
    this.requests = [];
    const t0 = now() - 30 * 864e5;
    const at = () => qbTime(t0 + this.tick++ * 60e3);
    for (const c of company.customers) this.lists.Customer.push(this.listRec('Customer', { Name: c.name, CompanyName: c.company, FirstName: c.first, LastName: c.last, Email: c.email, Phone: c.phone, BillAddress: c.addr, Balance: 0 }, at()));
    for (const v of company.vendors) this.lists.Vendor.push(this.listRec('Vendor', { Name: v }, at()));
    for (const a of company.accounts) this.lists.Account.push(this.listRec('Account', { Name: a }, at()));
    for (const p of company.methods) this.lists.PaymentMethod.push(this.listRec('PaymentMethod', { Name: p }, at()));
    for (const it of company.items) this.lists.Item.push(this.listRec('Item', { kind: it.kind, Name: it.name, desc: it.desc, price: it.price, cost: it.cost, both: it.both || it.kind === 'ItemInventory', qty: it.qty }, at()));
    for (const inv of company.invoices) {
      const r = this.newInvoice({ customer: this.find('Customer', inv.customer), number: inv.number, date: inv.date, due: inv.due, lines: inv.lines.map(([item, q, rate]) => ({ item: this.find('Item', item), q, rate })) }, at());
      if (inv.paid) r.paid = r.total;
    }
    for (const b of company.bills) this.txns.Bill.push({ TxnID: this.txnId(), EditSequence: String(this.seq++), TimeCreated: at(), vendor: this.find('Vendor', b.vendor), RefNumber: b.number, TxnDate: b.date, DueDate: b.due, expenses: b.expenses.map(([a, amt]) => ({ id: this.lineId(), account: this.find('Account', a), amount: amt })), items: [], paid: false });
    for (const b of this.txns.Bill) b.TimeModified = b.TimeCreated;
    for (const p of company.payments) {
      const inv = this.txns.Invoice.find((x) => x.RefNumber === p.applyTo);
      this.txns.ReceivePayment.push({ TxnID: this.txnId(), EditSequence: String(this.seq++), TimeCreated: at(), customer: this.find('Customer', p.customer), RefNumber: p.number, TxnDate: p.date, amount: p.amount, method: this.find('PaymentMethod', p.method), applied: inv ? [{ inv, amount: p.amount }] : [] });
    }
    for (const p of this.txns.ReceivePayment) p.TimeModified = p.TimeCreated;
    this.balances();
  }
  listId() { return `${(0x80000000 + this.seq++).toString(16).toUpperCase()}-${1700000000 + this.seq}`; }
  txnId() { return `${(0x1A0 + this.seq++).toString(16).toUpperCase()}-${1700000000 + this.seq}`; }
  lineId() { return `${(0x2B0 + this.seq++).toString(16).toUpperCase()}-${1700000000 + this.seq}`; }
  stamp() { return qbTime(this.now() + this.tick++ * 1000); }
  listRec(kind, f, time) { return { ListID: this.listId(), EditSequence: String(this.seq++), TimeCreated: time, TimeModified: time, IsActive: true, ...f }; }
  find(kind, name) { return this.lists[kind].find((x) => x.Name === name) ?? null; }
  newInvoice({ customer, number, date, due, po, memo, lines }, time) {
    const ls = lines.map((l) => ({ id: this.lineId(), item: l.item, desc: l.desc ?? l.item?.desc, q: l.q, rate: l.rate ?? l.item?.price ?? 0, amount: l.amount ?? Math.round((l.q ?? 1) * (l.rate ?? l.item?.price ?? 0) * 100) / 100 }));
    const r = { TxnID: this.txnId(), EditSequence: String(this.seq++), TimeCreated: time, TimeModified: time, customer, RefNumber: number, TxnDate: date, DueDate: due, PONumber: po, Memo: memo, lines: ls, total: ls.reduce((s, l) => s + l.amount, 0), paid: 0 };
    this.txns.Invoice.push(r);
    return r;
  }
  balances() {
    for (const inv of this.txns.Invoice) if (!inv.paidFixed) inv.paid = 0;
    for (const p of this.txns.ReceivePayment) for (const a of p.applied) a.inv.paid += a.amount;
    for (const c of this.lists.Customer) c.Balance = this.txns.Invoice.filter((i) => i.customer === c).reduce((s, i) => s + i.total - i.paid, 0);
  }

  /* --------------------------------------------- things done "in QuickBooks" (for the demo) */
  editCustomerInQuickBooks(name, fields) { const c = this.find('Customer', name); Object.assign(c, fields); c.EditSequence = String(this.seq++); c.TimeModified = this.stamp(); return c; }
  deleteInvoiceInQuickBooks(number) {
    const i = this.txns.Invoice.findIndex((x) => x.RefNumber === number);
    if (i < 0) return false;
    const [r] = this.txns.Invoice.splice(i, 1);
    this.deleted.push({ txn: true, type: 'Invoice', id: r.TxnID, ref: r.RefNumber, at: this.stamp() });
    this.balances();
    return true;
  }

  /* --------------------------------------------- answering qbXML */
  respond(text) {
    this.requests.push(text);
    const doc = parseXml(text);
    const rq = kid(doc, 'QBXMLMsgsRq');
    if (!rq) throw new Error('No QBXMLMsgsRq');
    const stopOnError = (rq.attrs.onError ?? 'stopOnError') === 'stopOnError';
    const out = [];
    let stopped = false;
    for (const r of kids(rq)) {
      if (stopped) break;
      const res = this.one(r);
      out.push(res);
      if (stopOnError && res[1].statusSeverity === 'Error') stopped = true;
    }
    return `<?xml version="1.0" ?>\n${xml(['QBXML', ['QBXMLMsgsRs', ...out]])}`;
  }
  status(name, requestID, code, message, extra = {}, children = []) {
    return [name.replace(/Rq$/, 'Rs'), { requestID, statusCode: String(code), statusSeverity: code === 0 || code === 1 ? 'Info' : code >= 500 && code < 600 ? 'Warn' : 'Error', statusMessage: message, ...extra }, ...children];
  }
  one(r) {
    const name = local(r.name);
    const id = r.attrs.requestID;
    try {
      if (name === 'CustomerQueryRq') return this.query(r, name, id, this.lists.Customer, (c) => this.customerRet(c), true);
      if (name === 'ItemQueryRq') return this.query(r, name, id, this.lists.Item, (c) => this.itemRet(c), true);
      if (name === 'InvoiceQueryRq') return this.query(r, name, id, this.txns.Invoice, (c) => this.invoiceRet(c), false);
      if (name === 'BillQueryRq') return this.query(r, name, id, this.txns.Bill, (c) => this.billRet(c), false);
      if (name === 'ReceivePaymentQueryRq') return this.query(r, name, id, this.txns.ReceivePayment, (c) => this.paymentRet(c), false);
      if (name === 'ListDeletedQueryRq' || name === 'TxnDeletedQueryRq') return this.deletedQuery(r, name, id);
      if (name === 'CustomerAddRq') return this.customerAdd(r, name, id);
      if (name === 'CustomerModRq') return this.customerMod(r, name, id);
      if (name === 'InvoiceAddRq') return this.invoiceAdd(r, name, id);
      if (name === 'InvoiceModRq') return this.invoiceMod(r, name, id);
      if (name === 'BillAddRq') return this.billAdd(r, name, id);
      if (name === 'ReceivePaymentAddRq') return this.paymentAdd(r, name, id);
      if (/^Item(Service|NonInventory|Inventory|OtherCharge)ModRq$/.test(name)) return this.itemMod(r, name, id);
      return this.status(name, id, 3250, `The request "${name}" is not supported by this pretend QuickBooks.`);
    } catch (e) {
      if (e.qb) return this.status(name, id, e.qb, e.message);
      throw e;
    }
  }
  fail(code, message) { const e = new Error(message); e.qb = code; throw e; }
  ref(el, name, kind, label) {
    const r = kid(el, name);
    if (!r) return null;
    const lid = textOf(r, 'ListID'), full = textOf(r, 'FullName');
    const pool = kind === 'Item' ? this.lists.Item : this.lists[kind];
    const found = pool.find((x) => (lid ? x.ListID === lid : x.Name === full));
    if (!found) this.fail(3140, `There is an invalid reference to QuickBooks ${label} "${lid || full}" in the ${name.replace(/Ref$/, '')}. QuickBooks error message: Invalid argument. The specified record does not exist in the list.`);
    return found;
  }
  query(r, name, id, pool, toRet, isList) {
    const max = Number(textOf(r, 'MaxReturned')) || 1e9;
    let iter = r.attrs.iteratorID ? this.iterators.get(r.attrs.iteratorID) : null;
    if (r.attrs.iterator === 'Continue' && !iter) return this.status(name, id, 3175, 'The iterator has expired or was never started.');
    if (!iter) {
      const since = isList ? textOf(r, 'FromModifiedDate') : textOf(kid(r, 'ModifiedDateRangeFilter'), 'FromModifiedDate');
      const rows = pool.filter((x) => !since || Date.parse(x.TimeModified) >= Date.parse(since));
      iter = { rows, pos: 0, id: `{${(this.seq++).toString(16).padStart(8, '0')}-ITER}` };
      if (r.attrs.iterator === 'Start') this.iterators.set(iter.id, iter);
    }
    const page = iter.rows.slice(iter.pos, iter.pos + max);
    iter.pos += page.length;
    const remaining = iter.rows.length - iter.pos;
    const extra = r.attrs.iterator ? { iteratorRemainingCount: String(remaining), iteratorID: iter.id } : {};
    if (!page.length) return this.status(name, id, 1, 'A query request did not find a matching object in QuickBooks', extra);
    return this.status(name, id, 0, 'Status OK', extra, page.map(toRet));
  }
  deletedQuery(r, name, id) {
    const isTxn = name.startsWith('Txn');
    const types = kids(r, isTxn ? 'TxnDelType' : 'ListDelType').map((x) => x.text);
    const since = textOf(kid(r, 'DeletedDateRangeFilter'), 'FromDeletedDate');
    const rows = this.deleted.filter((d) => d.txn === isTxn && types.includes(d.type) && (!since || Date.parse(d.at) >= Date.parse(since)));
    if (!rows.length) return this.status(name, id, 1, 'A query request did not find a matching object in QuickBooks');
    return this.status(name, id, 0, 'Status OK', {}, rows.map((d) => (isTxn
      ? ['TxnDeletedRet', ['TxnDelType', d.type], ['TxnID', d.id], ['TimeCreated', d.at], ['TimeDeleted', d.at], ['RefNumber', d.ref]]
      : ['ListDeletedRet', ['ListDelType', d.type], ['ListID', d.id], ['TimeCreated', d.at], ['TimeDeleted', d.at], ['FullName', d.ref]])));
  }
  needs(el, field) { const v = textOf(el, field); if (v == null || v === '') this.fail(3270, `Required field "${field}" is missing.`); return v; }
  nameFree(n, except) {
    const all = [...this.lists.Customer, ...this.lists.Vendor];
    if (all.some((x) => x !== except && x.Name.toLowerCase() === n.toLowerCase())) this.fail(3100, `The name "${n}" of the list element is already in use.`);
  }
  addr(el) { if (!el) return undefined; const a = {}; for (const k of ['Addr1', 'Addr2', 'Addr3', 'City', 'State', 'PostalCode', 'Country']) { const v = textOf(el, k); if (v != null) a[k] = v; } return a; }
  customerFields(el) {
    const f = {};
    for (const k of ['Name', 'CompanyName', 'FirstName', 'LastName', 'Phone', 'Email', 'AccountNumber', 'Notes']) { const v = textOf(el, k); if (v != null) f[k] = v; }
    if (kid(el, 'IsActive')) f.IsActive = textOf(el, 'IsActive') === 'true';
    if (kid(el, 'BillAddress')) f.BillAddress = this.addr(kid(el, 'BillAddress'));
    if (kid(el, 'ShipAddress')) f.ShipAddress = this.addr(kid(el, 'ShipAddress'));
    return f;
  }
  customerAdd(r, name, id) {
    const a = kid(r, 'CustomerAdd');
    const n = this.needs(a, 'Name');
    if (n.length > 41) this.fail(3070, `The string "${n}" in the field "Name" is too long.`);
    this.nameFree(n);
    const t = this.stamp();
    const c = this.listRec('Customer', { ...this.customerFields(a), Balance: 0 }, t);
    this.lists.Customer.push(c);
    return this.status(name, id, 0, 'Status OK', {}, [this.customerRet(c)]);
  }
  checkSeq(rec, el) {
    if (textOf(el, 'EditSequence') !== rec.EditSequence) this.fail(3200, `The provided edit sequence "${textOf(el, 'EditSequence')}" is out-of-date.`);
  }
  customerMod(r, name, id) {
    const m = kid(r, 'CustomerMod');
    const c = this.lists.Customer.find((x) => x.ListID === textOf(m, 'ListID'));
    if (!c) this.fail(3120, `Object "${textOf(m, 'ListID')}" specified in the request cannot be found.`);
    this.checkSeq(c, m);
    const f = this.customerFields(m);
    if (f.Name) this.nameFree(f.Name, c);
    Object.assign(c, f, { EditSequence: String(this.seq++), TimeModified: this.stamp() });
    return this.status(name, id, 0, 'Status OK', {}, [this.customerRet(c)]);
  }
  invoiceAdd(r, name, id) {
    const a = kid(r, 'InvoiceAdd');
    const customer = this.ref(a, 'CustomerRef', 'Customer', 'Customer');
    if (!customer) this.fail(3270, 'Required field "CustomerRef" is missing.');
    const lines = kids(a, 'InvoiceLineAdd').map((l) => ({ item: this.ref(l, 'ItemRef', 'Item', 'Item'), desc: textOf(l, 'Desc'), q: textOf(l, 'Quantity') == null ? undefined : Number(textOf(l, 'Quantity')), rate: textOf(l, 'Rate') == null ? undefined : Number(textOf(l, 'Rate')), amount: textOf(l, 'Amount') == null ? undefined : Number(textOf(l, 'Amount')) }));
    const number = textOf(a, 'RefNumber') ?? String(1000 + this.txns.Invoice.length + 41);
    const dup = this.txns.Invoice.some((x) => x.RefNumber === number);
    const inv = this.newInvoice({ customer, number, date: textOf(a, 'TxnDate') ?? today(this.now()), due: textOf(a, 'DueDate'), po: textOf(a, 'PONumber'), memo: textOf(a, 'Memo'), lines }, this.stamp());
    this.balances();
    if (dup) return this.status(name, id, 530, `The invoice number "${number}" is already in use. The invoice was saved anyway.`, {}, [this.invoiceRet(inv)]);
    return this.status(name, id, 0, 'Status OK', {}, [this.invoiceRet(inv)]);
  }
  invoiceMod(r, name, id) {
    const m = kid(r, 'InvoiceMod');
    const inv = this.txns.Invoice.find((x) => x.TxnID === textOf(m, 'TxnID'));
    if (!inv) this.fail(3120, `Object "${textOf(m, 'TxnID')}" specified in the request cannot be found.`);
    this.checkSeq(inv, m);
    for (const [k, f] of [['TxnDate', 'TxnDate'], ['RefNumber', 'RefNumber'], ['PONumber', 'PONumber'], ['DueDate', 'DueDate'], ['Memo', 'Memo']]) { const v = textOf(m, k); if (v != null) inv[f] = v; }
    Object.assign(inv, { EditSequence: String(this.seq++), TimeModified: this.stamp() });
    return this.status(name, id, 0, 'Status OK', {}, [this.invoiceRet(inv)]);
  }
  billAdd(r, name, id) {
    const a = kid(r, 'BillAdd');
    const vendor = this.ref(a, 'VendorRef', 'Vendor', 'Vendor');
    if (!vendor) this.fail(3270, 'Required field "VendorRef" is missing.');
    const t = this.stamp();
    const b = { TxnID: this.txnId(), EditSequence: String(this.seq++), TimeCreated: t, TimeModified: t, vendor, RefNumber: textOf(a, 'RefNumber'), TxnDate: textOf(a, 'TxnDate') ?? today(this.now()), DueDate: textOf(a, 'DueDate'), Memo: textOf(a, 'Memo'),
      expenses: kids(a, 'ExpenseLineAdd').map((l) => ({ id: this.lineId(), account: this.ref(l, 'AccountRef', 'Account', 'Account'), amount: Number(textOf(l, 'Amount') ?? 0), memo: textOf(l, 'Memo') })),
      items: kids(a, 'ItemLineAdd').map((l) => { const item = this.ref(l, 'ItemRef', 'Item', 'Item'); const q = Number(textOf(l, 'Quantity') ?? 1); const cost = Number(textOf(l, 'Cost') ?? item.cost ?? 0); return { id: this.lineId(), item, desc: textOf(l, 'Desc'), q, cost, amount: textOf(l, 'Amount') != null ? Number(textOf(l, 'Amount')) : Math.round(q * cost * 100) / 100 }; }),
      paid: false };
    this.txns.Bill.push(b);
    return this.status(name, id, 0, 'Status OK', {}, [this.billRet(b)]);
  }
  paymentAdd(r, name, id) {
    const a = kid(r, 'ReceivePaymentAdd');
    const customer = this.ref(a, 'CustomerRef', 'Customer', 'Customer');
    if (!customer) this.fail(3270, 'Required field "CustomerRef" is missing.');
    const amount = Number(this.needs(a, 'TotalAmount'));
    const applied = [];
    for (const x of kids(a, 'AppliedToTxnAdd')) {
      const inv = this.txns.Invoice.find((i) => i.TxnID === textOf(x, 'TxnID'));
      if (!inv) this.fail(3140, `There is an invalid reference to QuickBooks Invoice "${textOf(x, 'TxnID')}" in the ReceivePayment.`);
      applied.push({ inv, amount: Number(textOf(x, 'PaymentAmount') ?? Math.min(amount, inv.total - inv.paid)) });
    }
    if (textOf(a, 'IsAutoApply') === 'true') {
      let left = amount;
      for (const inv of this.txns.Invoice.filter((i) => i.customer === customer && i.total - i.paid > 0.004).sort((x, y) => x.TxnDate.localeCompare(y.TxnDate))) {
        if (left <= 0) break;
        const take = Math.min(left, inv.total - inv.paid);
        applied.push({ inv, amount: take }); left -= take;
      }
    }
    const t = this.stamp();
    const p = { TxnID: this.txnId(), EditSequence: String(this.seq++), TimeCreated: t, TimeModified: t, customer, RefNumber: textOf(a, 'RefNumber'), TxnDate: textOf(a, 'TxnDate') ?? today(this.now()), amount, method: this.ref(a, 'PaymentMethodRef', 'PaymentMethod', 'PaymentMethod'), Memo: textOf(a, 'Memo'), applied };
    this.txns.ReceivePayment.push(p);
    this.balances();
    for (const x of applied) { x.inv.EditSequence = String(this.seq++); x.inv.TimeModified = t; }
    return this.status(name, id, 0, 'Status OK', {}, [this.paymentRet(p)]);
  }
  itemMod(r, name, id) {
    const kind = name.replace(/ModRq$/, '');
    const m = kid(r, `${kind}Mod`);
    const it = this.lists.Item.find((x) => x.ListID === textOf(m, 'ListID'));
    if (!it) this.fail(3120, `Object "${textOf(m, 'ListID')}" specified in the request cannot be found.`);
    if (it.kind !== kind) this.fail(3000, `The given object ID "${it.ListID}" in the field "list id" is invalid for a ${kind}.`);
    this.checkSeq(it, m);
    if (textOf(m, 'Name') != null) it.Name = textOf(m, 'Name');
    if (kid(m, 'IsActive')) it.IsActive = textOf(m, 'IsActive') === 'true';
    const src = kid(m, 'SalesOrPurchaseMod') ?? kid(m, 'SalesAndPurchaseMod') ?? m;
    if (kid(m, 'SalesOrPurchaseMod') && it.both) this.fail(3180, 'There was an error when saving an item. This item has separate sales and purchase information.');
    if (kid(m, 'SalesAndPurchaseMod') && !it.both) this.fail(3180, 'There was an error when saving an item. This item has no purchase information.');
    for (const [k, f] of [['Desc', 'desc'], ['SalesDesc', 'desc'], ['Price', 'price'], ['SalesPrice', 'price'], ['PurchaseDesc', 'pdesc'], ['PurchaseCost', 'cost']]) { const v = textOf(src, k); if (v != null) it[f] = /Price|Cost/.test(k) ? Number(v) : v; }
    Object.assign(it, { EditSequence: String(this.seq++), TimeModified: this.stamp() });
    return this.status(name, id, 0, 'Status OK', {}, [this.itemRet(it)]);
  }

  /* --------------------------------------------- Ret elements */
  head(r, idName) { return [[idName, r[idName]], ['TimeCreated', r.TimeCreated], ['TimeModified', r.TimeModified], ['EditSequence', r.EditSequence]]; }
  refEl(name, x) { return x ? [name, ['ListID', x.ListID], ['FullName', x.Name]] : undefined; }
  addrEl(name, a) { return a && Object.keys(a).length ? [name, ...Object.entries(a).map(([k, v]) => [k, v])] : undefined; }
  opt(name, v) { return v == null || v === '' ? undefined : [name, String(v)]; }
  customerRet(c) {
    return ['CustomerRet', ...this.head(c, 'ListID'), ['Name', c.Name], ['FullName', c.Name], ['IsActive', String(c.IsActive)], this.opt('CompanyName', c.CompanyName), this.opt('FirstName', c.FirstName), this.opt('LastName', c.LastName),
      this.addrEl('BillAddress', c.BillAddress), this.addrEl('ShipAddress', c.ShipAddress), this.opt('Phone', c.Phone), this.opt('Email', c.Email), this.opt('AccountNumber', c.AccountNumber), ['Balance', m2(c.Balance ?? 0)], ['TotalBalance', m2(c.Balance ?? 0)], this.opt('Notes', c.Notes)];
  }
  itemRet(it) {
    const head = [...this.head(it, 'ListID'), ['Name', it.Name], ['FullName', it.Name], ['IsActive', String(it.IsActive)]];
    if (it.kind === 'ItemInventory') return ['ItemInventoryRet', ...head, this.opt('SalesDesc', it.desc), ['SalesPrice', m2(it.price ?? 0)], this.refEl('IncomeAccountRef', this.find('Account', 'Sales')), this.opt('PurchaseDesc', it.pdesc), ['PurchaseCost', m2(it.cost ?? 0)], this.refEl('COGSAccountRef', this.find('Account', 'Cost of Goods Sold')), this.refEl('AssetAccountRef', this.find('Account', 'Inventory Asset')), ['QuantityOnHand', String(it.qty ?? 0)]];
    const inner = it.both
      ? ['SalesAndPurchase', this.opt('SalesDesc', it.desc), ['SalesPrice', m2(it.price ?? 0)], this.refEl('IncomeAccountRef', this.find('Account', 'Sales')), this.opt('PurchaseDesc', it.pdesc), ['PurchaseCost', m2(it.cost ?? 0)], this.refEl('ExpenseAccountRef', this.find('Account', 'Cost of Goods Sold'))]
      : ['SalesOrPurchase', this.opt('Desc', it.desc), ['Price', m2(it.price ?? 0)], this.refEl('AccountRef', this.find('Account', 'Sales'))];
    return [`${it.kind}Ret`, ...head, inner];
  }
  invoiceRet(i) {
    return ['InvoiceRet', ...this.head(i, 'TxnID'), this.refEl('CustomerRef', i.customer), ['TxnDate', i.TxnDate], this.opt('RefNumber', i.RefNumber), this.opt('PONumber', i.PONumber), this.opt('DueDate', i.DueDate),
      ['Subtotal', m2(i.total)], ['SalesTaxTotal', '0.00'], ['AppliedAmount', m2(-i.paid)], ['BalanceRemaining', m2(i.total - i.paid)], this.opt('Memo', i.Memo), ['IsPaid', String(i.total - i.paid < 0.005)],
      ...i.lines.map((l) => ['InvoiceLineRet', ['TxnLineID', l.id], this.refEl('ItemRef', l.item), this.opt('Desc', l.desc), l.q == null ? undefined : ['Quantity', String(l.q)], ['Rate', String(l.rate)], ['Amount', m2(l.amount)]])];
  }
  billRet(b) {
    const total = b.expenses.reduce((s, l) => s + l.amount, 0) + b.items.reduce((s, l) => s + l.amount, 0);
    return ['BillRet', ...this.head(b, 'TxnID'), this.refEl('VendorRef', b.vendor), ['TxnDate', b.TxnDate], this.opt('DueDate', b.DueDate), ['AmountDue', m2(total)], this.opt('RefNumber', b.RefNumber), this.opt('Memo', b.Memo), ['IsPaid', String(b.paid)], ['OpenAmount', m2(b.paid ? 0 : total)],
      ...b.expenses.map((l) => ['ExpenseLineRet', ['TxnLineID', l.id], this.refEl('AccountRef', l.account), ['Amount', m2(l.amount)], this.opt('Memo', l.memo)]),
      ...b.items.map((l) => ['ItemLineRet', ['TxnLineID', l.id], this.refEl('ItemRef', l.item), this.opt('Desc', l.desc), ['Quantity', String(l.q)], ['Cost', String(l.cost)], ['Amount', m2(l.amount)]])];
  }
  paymentRet(p) {
    const used = p.applied.reduce((s, a) => s + a.amount, 0);
    return ['ReceivePaymentRet', ...this.head(p, 'TxnID'), this.refEl('CustomerRef', p.customer), ['TxnDate', p.TxnDate], this.opt('RefNumber', p.RefNumber), ['TotalAmount', m2(p.amount)], this.refEl('PaymentMethodRef', p.method), this.opt('Memo', p.Memo), ['UnusedPayment', m2(p.amount - used)],
      ...p.applied.map((a) => ['AppliedToTxnRet', ['TxnID', a.inv.TxnID], ['TxnType', 'Invoice'], ['TxnDate', a.inv.TxnDate], ['RefNumber', a.inv.RefNumber], ['BalanceRemaining', m2(a.inv.total - a.inv.paid)], ['Amount', m2(-a.amount)]])];
  }
}

/**
 * Plays the Web Connector: signs in, asks for requests, passes them to the
 * pretend QuickBooks and hands back the answers, until the session ends.
 */
async function runWebConnector({ send, qb, username, password, companyFile = 'C:\\Users\\Public\\Documents\\Intuit\\QuickBooks\\Company Files\\Harbor Supply.QBW', onStep = () => {} }) {
  const call = async (m, p) => soapResult(await send(soapCall(m, p)));
  await call('clientVersion', { strVersion: '2.3.0.215' });
  const [ticket, status] = await call('authenticate', { strUserName: username, strPassword: password });
  if (!ticket) return { status: status || 'nvu', steps: 0 };
  let steps = 0, pct = 0, err = '';
  let first = true;
  while (pct < 100) {
    const rq = await call('sendRequestXML', { ticket, strHCPResponse: first ? `<HostRet><ProductName>${qb.product}</ProductName></HostRet>` : '', strCompanyFileName: companyFile, qbXMLCountry: 'US', qbXMLMajorVers: '13', qbXMLMinorVers: '0' });
    first = false;
    if (!rq) { err = await call('getLastError', { ticket }); break; }
    const resp = qb.respond(rq);
    onStep({ request: rq, response: resp });
    pct = Number(await call('receiveResponseXML', { ticket, response: resp, hresult: '', message: '' }));
    steps++;
    if (pct < 0) { err = await call('getLastError', { ticket }); break; }
    if (steps > 100000) throw new Error('Too many steps');
  }
  await call('closeConnection', { ticket });
  return { status: 'ok', steps, error: err };
}

return { sampleCompany, SimQuickBooks, runWebConnector };
})();
mods.api = (function () {
// Linkspan's two JSON APIs. The REST API (/v1/...) is what your app calls with
// an API key. The dashboard API (/api/...) is what the dashboard uses after you
// sign in. The server uses this file, and so does the demo on GitHub Pages,
// which runs the same code in the browser against a pretend QuickBooks.
const { InputError, randomId, publicRecord, singular } = mods.store;
const { validate } = mods.validate;
const { TYPES } = mods.qbxml;

const TYPE_RE = TYPES.join('|');

/** How a connection looks to the API and the dashboard. Never includes the password. */
function connectionView(store, c, { now = store.now() } = {}) {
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
const jobView = (j) => ({ id: j.id, connection: j.connection, type: j.type, op: j.op, record_id: j.recordId ?? j.result?.id ?? null, status: j.status, created_at: j.createdAt, finished_at: j.finishedAt, error: j.error, warning: j.warning ?? null, result: j.result ?? null, input: j.input });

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
function rest(store, method, route, query = {}, body = null, headers = {}) {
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
function dashboardState(store, extra = {}) {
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
async function dashboard(store, method, route, body, secrets) {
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



return { connectionView, jobView, rest, dashboardState, dashboard };
})();
window.LinkspanEngine = mods;
})();
