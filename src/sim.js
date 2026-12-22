// A pretend QuickBooks company file that answers qbXML. The tests and the demo
// use it in place of QuickBooks Desktop, which only runs on Windows. It knows
// the requests Linkspan sends and the main errors QuickBooks gives, and it is
// strict about required fields and references, like QuickBooks.
import { parseXml, kid, kids, textOf, local, xml } from './xml.js';
import { soapCall, soapResult } from './qbwc.js';

const pad = (n, w = 2) => String(n).padStart(w, '0');
const qbTime = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+00:00`; };
const today = (ms) => qbTime(ms).slice(0, 10);
const m2 = (n) => (Math.round(Number(n) * 100) / 100).toFixed(2);

export function sampleCompany() {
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

export class SimQuickBooks {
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
export async function runWebConnector({ send, qb, username, password, companyFile = 'C:\\Users\\Public\\Documents\\Intuit\\QuickBooks\\Company Files\\Harbor Supply.QBW', onStep = () => {} }) {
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
