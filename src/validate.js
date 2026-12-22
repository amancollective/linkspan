// Checks what an app sends before it's queued, so mistakes show up at once
// with a clear message, not hours later when the Web Connector runs.
// The length limits are QuickBooks Desktop's own.
import { InputError } from './store.js';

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
export function validate(type, op, body) {
  if (type === 'customers' && (op === 'create' || op === 'update')) return customer(body, { create: op === 'create' });
  if (type === 'invoices' && (op === 'create' || op === 'update')) return invoice(body, { create: op === 'create' });
  if (type === 'bills' && op === 'create') return bill(body);
  if (type === 'payments' && op === 'create') return payment(body);
  if (type === 'items' && op === 'update') return item(body);
  const what = { 'items:create': 'Create items in QuickBooks itself for now; Linkspan can change their name, price, cost and descriptions.', 'bills:update': 'Change bills in QuickBooks itself for now.', 'payments:update': 'Change payments in QuickBooks itself for now.' }[`${type}:${op}`];
  throw new InputError(what ?? `Linkspan can't ${op} ${type}.`, 405);
}
