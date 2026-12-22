// qbXML: the XML QuickBooks Desktop speaks. This file writes the requests
// Linkspan sends and turns QuickBooks' answers into plain JSON records.
// QuickBooks is strict about the order of elements, so every request lists
// its fields in the order of Intuit's qbXML reference (version 13.0).
import { parseXml, xml, kid, kids, textOf, local } from './xml.js';

export class QbError extends Error {
  constructor(message, { code, raw } = {}) { super(message); this.code = code; this.raw = raw; }
}

export const TYPES = ['customers', 'items', 'invoices', 'bills', 'payments'];
export const DEFAULT_VERSION = '13.0';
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
export const money = (n) => (n == null || n === '' ? undefined : Number(n).toFixed(2));
const qty = (n) => (n == null || n === '' ? undefined : String(Number(n)));
const price = (n) => (n == null || n === '' ? undefined : String(Math.round(Number(n) * 1e5) / 1e5));
const bool = (b) => (b == null ? undefined : b ? 'true' : 'false');
const address = (name, a) => (a && Object.values(a).some(Boolean) ? [name,
  opt('Addr1', a.line1), opt('Addr2', a.line2), opt('Addr3', a.line3),
  opt('City', a.city), opt('State', a.state), opt('PostalCode', a.postal_code), opt('Country', a.country)] : undefined);

/** Wraps request elements in a qbXML message. */
export function message(requests, { version = DEFAULT_VERSION, onError = 'stopOnError' } = {}) {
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
export function queryRequest(type, { requestID, since, iteratorID, pageSize = 100 } = {}) {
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

export const LIST_DELETED = ['Customer', 'ItemService', 'ItemNonInventory', 'ItemInventory', 'ItemOtherCharge'];
export const TXN_DELETED = ['Invoice', 'Bill', 'ReceivePayment'];
export function deletedRequests({ listSince, txnSince } = {}) {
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
export function writeRequest(job, current) {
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

export function customerOf(el) {
  return { ...meta(el, 'ListID'), name: str(el, 'Name'), full_name: str(el, 'FullName'), is_active: boolOf(el, 'IsActive'),
    company_name: str(el, 'CompanyName'), first_name: str(el, 'FirstName'), last_name: str(el, 'LastName'),
    billing_address: addressOf(el, 'BillAddress'), shipping_address: addressOf(el, 'ShipAddress'),
    phone: str(el, 'Phone'), email: str(el, 'Email'), account_number: str(el, 'AccountNumber'),
    balance: num(el, 'Balance'), total_balance: num(el, 'TotalBalance'), notes: str(el, 'Notes') };
}
export function itemOf(el) {
  const type = ITEM_KINDS[local(el.name).replace(/Ret$/, '')] ?? 'other';
  const so = kid(el, 'SalesOrPurchase'), sp = kid(el, 'SalesAndPurchase');
  const base = { ...meta(el, 'ListID'), type, name: str(el, 'Name'), full_name: str(el, 'FullName'), is_active: boolOf(el, 'IsActive') };
  if (type === 'inventory') return { ...base, description: str(el, 'SalesDesc'), price: num(el, 'SalesPrice'), purchase_description: str(el, 'PurchaseDesc'), cost: num(el, 'PurchaseCost'), quantity_on_hand: num(el, 'QuantityOnHand'), sales_and_purchase: true };
  if (sp) return { ...base, description: str(sp, 'SalesDesc'), price: num(sp, 'SalesPrice'), purchase_description: str(sp, 'PurchaseDesc'), cost: num(sp, 'PurchaseCost'), quantity_on_hand: null, sales_and_purchase: true };
  return { ...base, description: so ? str(so, 'Desc') : null, price: so ? num(so, 'Price') : null, purchase_description: null, cost: null, quantity_on_hand: null, sales_and_purchase: false };
}
export function invoiceOf(el) {
  const total = (num(el, 'Subtotal') ?? 0) + (num(el, 'SalesTaxTotal') ?? 0);
  const paid = boolOf(el, 'IsPaid');
  return { ...meta(el, 'TxnID'), number: str(el, 'RefNumber'), customer: refOf(el, 'CustomerRef'), date: str(el, 'TxnDate'), due_date: str(el, 'DueDate'),
    po_number: str(el, 'PONumber'), memo: str(el, 'Memo'), subtotal: num(el, 'Subtotal'), sales_tax: num(el, 'SalesTaxTotal'), total: Math.round(total * 100) / 100,
    balance: num(el, 'BalanceRemaining'), status: paid ? 'paid' : 'open',
    lines: kids(el, 'InvoiceLineRet').map((l) => ({ id: str(l, 'TxnLineID'), item: refOf(l, 'ItemRef'), description: str(l, 'Desc'), quantity: num(l, 'Quantity'), rate: num(l, 'Rate'), amount: num(l, 'Amount') })) };
}
export function billOf(el) {
  return { ...meta(el, 'TxnID'), number: str(el, 'RefNumber'), vendor: refOf(el, 'VendorRef'), date: str(el, 'TxnDate'), due_date: str(el, 'DueDate'), memo: str(el, 'Memo'),
    total: num(el, 'AmountDue'), balance: num(el, 'OpenAmount'), status: boolOf(el, 'IsPaid') ? 'paid' : 'open',
    expense_lines: kids(el, 'ExpenseLineRet').map((l) => ({ id: str(l, 'TxnLineID'), account: refOf(l, 'AccountRef'), amount: num(l, 'Amount'), memo: str(l, 'Memo'), customer: refOf(l, 'CustomerRef') })),
    item_lines: kids(el, 'ItemLineRet').map((l) => ({ id: str(l, 'TxnLineID'), item: refOf(l, 'ItemRef'), description: str(l, 'Desc'), quantity: num(l, 'Quantity'), cost: num(l, 'Cost'), amount: num(l, 'Amount'), customer: refOf(l, 'CustomerRef') })) };
}
export function paymentOf(el) {
  return { ...meta(el, 'TxnID'), number: str(el, 'RefNumber'), customer: refOf(el, 'CustomerRef'), date: str(el, 'TxnDate'), amount: num(el, 'TotalAmount'),
    method: refOf(el, 'PaymentMethodRef'), memo: str(el, 'Memo'), unused_amount: num(el, 'UnusedPayment'),
    applied_to: kids(el, 'AppliedToTxnRet').map((a) => ({ invoice_id: str(a, 'TxnID'), number: str(a, 'RefNumber'), amount: num(a, 'Amount') == null ? null : Math.abs(num(a, 'Amount')) })) };
}
const READERS = { Customer: ['customers', customerOf], Invoice: ['invoices', invoiceOf], Bill: ['bills', billOf], ReceivePayment: ['payments', paymentOf] };
for (const k of Object.keys(ITEM_KINDS)) READERS[k] = ['items', itemOf];
READERS.ItemGroup = ['items', null]; READERS.ItemDiscount = ['items', null]; READERS.ItemSubtotal = ['items', null]; READERS.ItemPayment = ['items', null]; READERS.ItemSalesTax = ['items', null]; READERS.ItemSalesTaxGroup = ['items', null]; READERS.ItemFixedAsset = ['items', null];

/** Reads a whole qbXML response into its parts, one per request. */
export function readResponse(text) {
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
export const deletedType = (kind) => DELETED_KIND[kind] ?? null;

/** Turns a QuickBooks status into a sentence a person can act on. */
export function explain(code, message, { thing } = {}) {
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
export function explainHresult(hresult, message) {
  const k = Object.keys(HRESULT).find((h) => h.toLowerCase() === String(hresult ?? '').toLowerCase());
  return k ? HRESULT[k] : `The Web Connector reported ${hresult || 'an error'}: ${message || 'no reason given'}`;
}
