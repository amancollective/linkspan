import { test } from 'node:test';
import assert from 'node:assert/strict';
import { message, queryRequest, writeRequest, readResponse, explain, explainHresult } from '../src/qbxml.js';
import { parseXml, kid, kids, local } from '../src/xml.js';

const order = (text, rqName, addName) => kids(kid(kid(kid(parseXml(text), 'QBXMLMsgsRq'), rqName), addName)).map((c) => local(c.name));

test('a query asks in pages, from the last change, with lines', () => {
  const t = message([queryRequest('invoices', { requestID: 'q', since: '2026-12-01T09:00:00-05:00' })]);
  assert.match(t, /<\?qbxml version="13.0"\?>/);
  assert.match(t, /iterator="Start"/);
  assert.match(t, /<ModifiedDateRangeFilter>\s*<FromModifiedDate>2026-12-01T09:00:00-05:00<\/FromModifiedDate>/);
  const c = message([queryRequest('customers', { requestID: 'q', iteratorID: '{abc}' })]);
  assert.match(c, /iterator="Continue" iteratorID="\{abc\}"/);
  assert.match(c, /<ActiveStatus>All<\/ActiveStatus>/);
});

test('writes fields in the order QuickBooks requires', () => {
  const inv = message([writeRequest({ id: 'job_1', type: 'invoices', op: 'create', input: { customer: { name: 'Harbor Supply Co.' }, memo: 'Thanks', due_date: '2027-01-01', po_number: 'PO-9', number: 'INV-1', date: '2026-12-20', lines: [{ item: 'Consulting', quantity: 2, rate: 150 }] } })]);
  assert.deepEqual(order(inv, 'InvoiceAddRq', 'InvoiceAdd'), ['CustomerRef', 'TxnDate', 'RefNumber', 'PONumber', 'DueDate', 'Memo', 'InvoiceLineAdd']);
  const cus = message([writeRequest({ id: 'job_2', type: 'customers', op: 'create', input: { notes: 'n', email: 'a@b.example', name: 'A', phone: '1', company_name: 'A Co', billing_address: { city: 'X' }, last_name: 'L', first_name: 'F' } })]);
  assert.deepEqual(order(cus, 'CustomerAddRq', 'CustomerAdd'), ['Name', 'CompanyName', 'FirstName', 'LastName', 'BillAddress', 'Phone', 'Email', 'Notes']);
  const pay = message([writeRequest({ id: 'job_3', type: 'payments', op: 'create', input: { customer: 'A', amount: 10, memo: 'm', method: 'Check', applied_to: [{ invoice_id: '1-2', amount: 10 }] } })]);
  assert.deepEqual(order(pay, 'ReceivePaymentAddRq', 'ReceivePaymentAdd'), ['CustomerRef', 'TotalAmount', 'PaymentMethodRef', 'Memo', 'AppliedToTxnAdd']);
  const bill = message([writeRequest({ id: 'job_4', type: 'bills', op: 'create', input: { vendor: 'V', item_lines: [{ item: 'I', quantity: 1 }], expense_lines: [{ account: 'A', amount: 1 }] } })]);
  assert.deepEqual(order(bill, 'BillAddRq', 'BillAdd'), ['VendorRef', 'ExpenseLineAdd', 'ItemLineAdd']);
});

test('ids go in ListID and names in FullName; edits carry the edit sequence', () => {
  const t = message([writeRequest({ id: 'j', type: 'invoices', op: 'update', input: { memo: 'x' } }, { id: '1A2-1700000000', edit_sequence: '77' })]);
  assert.match(t, /<TxnID>1A2-1700000000<\/TxnID>\s*<EditSequence>77<\/EditSequence>/);
  const r = message([writeRequest({ id: 'j', type: 'invoices', op: 'create', input: { customer: '80000001-1700000001', lines: [{ description: 'x' }] } })]);
  assert.match(r, /<CustomerRef>\s*<ListID>80000001-1700000001<\/ListID>/);
  const item = message([writeRequest({ id: 'j', type: 'items', op: 'update', input: { price: 99 } }, { id: '1-1', edit_sequence: '3', type: 'service', sales_and_purchase: true })]);
  assert.match(item, /<ItemServiceModRq[\s\S]*<SalesAndPurchaseMod>\s*<SalesPrice>99<\/SalesPrice>/);
});

test('reads records and statuses from a response', () => {
  const parts = readResponse(`<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
    <CustomerQueryRs requestID="q" statusCode="0" statusSeverity="Info" statusMessage="Status OK" iteratorRemainingCount="3" iteratorID="{x}">
      <CustomerRet><ListID>8-1</ListID><TimeModified>2026-12-01T10:00:00-05:00</TimeModified><EditSequence>5</EditSequence><Name>A &amp; B</Name><FullName>A &amp; B</FullName><IsActive>true</IsActive><BillAddress><Addr1>1 Main</Addr1><City>Town</City></BillAddress><Balance>12.50</Balance></CustomerRet>
    </CustomerQueryRs></QBXMLMsgsRs></QBXML>`);
  assert.equal(parts[0].remaining, 3);
  assert.equal(parts[0].iteratorID, '{x}');
  const c = parts[0].records[0].record;
  assert.equal(c.name, 'A & B');
  assert.equal(c.billing_address.city, 'Town');
  assert.equal(c.balance, 12.5);
  assert.equal(c.is_active, true);
});

test('explains QuickBooks errors in plain words', () => {
  assert.equal(explain(3140, 'There is an invalid reference to QuickBooks Customer "Harbor Supply" in the Invoice.'), 'The customer "Harbor Supply" doesn\'t exist in this company file. Create it first, or pass its id.');
  assert.match(explain(3100, 'The name "Lakeview Dental" of the list element is already in use.'), /already used/);
  assert.match(explain(3200, 'x'), /changed in QuickBooks/);
  assert.match(explain(9999, 'Odd'), /QuickBooks said: Odd \(code 9999\)/);
  assert.match(explainHresult('0x80040408', ''), /couldn't start QuickBooks/);
});
