import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validate } from '../src/validate.js';

test('checks new invoices before they are queued', () => {
  assert.throws(() => validate('invoices', 'create', { customer: 'A' }), /needs lines/);
  assert.throws(() => validate('invoices', 'create', { lines: [{ item: 'X' }] }), /needs customer/);
  assert.throws(() => validate('invoices', 'create', { customer: 'A', number: 'INV-123456789', lines: [{ item: 'X' }] }), /at most 11 characters/);
  assert.throws(() => validate('invoices', 'create', { customer: 'A', date: '12/20/2026', lines: [{ item: 'X' }] }), /date like 2026-12-31/);
  assert.throws(() => validate('invoices', 'create', { customer: 'A', lines: [{ item: 'X', quantity: 'two' }] }), /should be a number/);
  assert.throws(() => validate('invoices', 'create', { customer: 'A', colour: 'red', lines: [{ item: 'X' }] }), /doesn't know "colour"/);
  assert.deepEqual(validate('invoices', 'create', { customer: { id: '8-1' }, lines: [{ item: 'X', quantity: '2', rate: 10 }] }), { customer: { id: '8-1' }, lines: [{ item: 'X', quantity: 2, rate: 10 }] });
});

test('customers, payments, bills and items', () => {
  assert.throws(() => validate('customers', 'create', { name: 'A'.repeat(42) }), /at most 41/);
  assert.throws(() => validate('customers', 'create', { name: 'Parent:Child' }), /sub-customers/);
  assert.throws(() => validate('customers', 'update', {}), /at least one field/);
  assert.throws(() => validate('payments', 'create', { customer: 'A', amount: 10, applied_to: [{ invoice_id: '1', amount: 20 }] }), /add up to more/);
  assert.throws(() => validate('payments', 'create', { customer: 'A', amount: -5 }), /more than 0/);
  assert.throws(() => validate('bills', 'create', { vendor: 'V' }), /expense_lines or item_lines/);
  assert.throws(() => validate('items', 'create', { name: 'X' }), /Create items in QuickBooks/);
  assert.throws(() => validate('invoices', 'update', { lines: [] }), /doesn't know "lines"/);
  assert.deepEqual(validate('items', 'update', { price: '12.5' }), { price: 12.5 });
});
