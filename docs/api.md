# The Linkspan REST API

Every request needs an API key, made in the dashboard under **API keys**:

```
Authorization: Bearer lsk_...
```

Requests and answers are JSON. Amounts are numbers, dates are `YYYY-MM-DD`, and times are what QuickBooks reports, with their time zone.

## Connections

A connection is one QuickBooks company file. If your server has only one, you can leave it out. Otherwise say which, with `?connection=conn_...` or a `Linkspan-Connection: conn_...` header (or a `"connection"` field in a POST or PATCH body).

| Request | What it does |
| --- | --- |
| `GET /v1/connections` | Every connection, with its status. |
| `GET /v1/connections/{id}` | One connection. |

A connection's `status` is `ok`, `error` (the last sync had a problem: see `last_error`), `not_polling` (the Web Connector hasn't called for three sync periods), `paused`, or `waiting_for_web_connector` (it has never called). It also has `last_poll_at`, `last_sync_at`, `queued` (changes waiting) and `counts`.

## Reading

Reads come from Linkspan's copy of the company file, which is as fresh as the last sync (`synced_at` in every answer). They never wait for QuickBooks.

| Request | What it does |
| --- | --- |
| `GET /v1/customers` | Customers. Filters: `q` (name, company, email), `active` (`true` or `false`). |
| `GET /v1/items` | Service, inventory, non-inventory and other-charge items. Filters: `q`, `type`, `active`. |
| `GET /v1/invoices` | Invoices with their lines. Filters: `q` (number or customer), `customer` (id or name), `status` (`open` or `paid`). |
| `GET /v1/bills` | Bills with their expense and item lines. Filters: `q`, `vendor`, `status`. |
| `GET /v1/payments` | Payments received, with the invoices they were applied to. Filters: `q`, `customer`. |
| `GET /v1/{type}/{id}` | One record, by its QuickBooks id (`ListID` for customers and items, `TxnID` for the rest). |

Every list also takes `updated_since` (a date or time), `limit` (1 to 200, default 50) and `cursor`. Lists are in order of last change, oldest first, so to keep your own copy up to date, page through `updated_since` from the last time you looked:

```json
{ "data": [ ... ], "has_more": true, "next_cursor": "MDAxNz...", "connection": "conn_harbor_supply", "synced_at": "2026-12-20T15:02:11.000Z" }
```

## Writing

QuickBooks Desktop only takes changes when the Web Connector runs on your customer's computer, every few minutes. So a write is a **job**: Linkspan checks it, queues it, and answers `202 Accepted` with the job and a `Location` header. The job finishes on the next sync.

| Request | What it does |
| --- | --- |
| `POST /v1/customers` | A new customer. Needs `name` (41 characters at most, unique across customers, vendors and employees). Also `company_name`, `first_name`, `last_name`, `email`, `phone`, `account_number`, `notes`, `billing_address`, `shipping_address`. |
| `PATCH /v1/customers/{id}` | Changes any of those fields, and `is_active`. Address fields you leave out are kept. |
| `POST /v1/invoices` | A new invoice. Needs `customer` and `lines`. Also `date`, `due_date`, `number` (11 characters at most), `po_number`, `memo`, `terms`, `template`, `billing_address`. Each line has `item` and/or `description`, and `quantity`, `rate`, `amount`. |
| `PATCH /v1/invoices/{id}` | Changes `date`, `due_date`, `number`, `po_number` or `memo`. To change lines, void the invoice in QuickBooks and create a new one. |
| `POST /v1/bills` | A new bill. Needs `vendor`, and `expense_lines` (`account`, `amount`, `memo`, `customer`) and/or `item_lines` (`item`, `description`, `quantity`, `cost`, `amount`). Also `date`, `due_date`, `number`, `memo`, `terms`. |
| `POST /v1/payments` | A payment received. Needs `customer` and `amount`. Also `date`, `number`, `method`, `memo`, `deposit_to`, and `applied_to: [{ "invoice_id": ..., "amount": ... }]`. Without `applied_to`, QuickBooks applies it to the oldest open invoices. |
| `PATCH /v1/items/{id}` | Changes `name`, `is_active`, `description`, `price`, `purchase_description` or `cost`. |
| `GET /v1/jobs/{id}` | A job: `queued`, `done` (with `result`, the record as QuickBooks saved it) or `failed` (with `error`). |
| `GET /v1/jobs` | Recent jobs for a connection. Filter: `status`. |

A reference to another record (`customer`, `item`, `vendor`, `account`, `terms`, `method`, `deposit_to`, `template`) can be its QuickBooks id, its full name, `{ "id": ... }` or `{ "name": ... }`.

Add `?wait=30` (up to 60 seconds) to hold the request open until the job finishes, if the Web Connector happens to run in that time.

Linkspan doesn't delete or void records, and it doesn't create items, vendors or accounts yet. Do those in QuickBooks; they appear here on the next sync.

## Webhooks

Set a webhook address in the dashboard's **Settings**, and Linkspan posts every finished job to it:

```json
{ "type": "job.done", "created": "2026-12-20T15:02:11.000Z", "data": { "id": "job_...", "status": "done", "result": { ... } } }
```

`type` is `job.done` or `job.failed`. Each post has a `Linkspan-Signature: t=<unix seconds>,v1=<hex>` header, where `v1` is the HMAC-SHA256 of `<t>.<body>` with your signing secret. Check it, and reject posts more than five minutes old:

```js
import crypto from 'node:crypto';
function fromLinkspan(header, body, secret) {
  const [, t, v1] = header.match(/^t=(\d+),v1=([a-f0-9]{64})$/) ?? [];
  if (!t || Math.abs(Date.now() / 1000 - t) > 300) return false;
  const want = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(want), Buffer.from(v1));
}
```

Linkspan tries each webhook three times.

## Errors

Errors look like this, with a sentence a person can act on:

```json
{ "error": { "message": "A new invoice: number can be at most 11 characters in QuickBooks; this one has 14.", "type": "invalid_request" } }
```

| Status | When |
| --- | --- |
| `400` | Something you sent is wrong or missing. Nothing was queued. |
| `401` | No API key, or not a key this server knows. |
| `404` | No such record, job, connection or address. |
| `405` | Linkspan can't do that (for example, delete). |
| `413` | The request is over 4 MB. |
| `422` | With `?wait`, QuickBooks refused the change. The job's `error` says why. |
| `429` | Too many requests: 1,200 a minute per key. |

QuickBooks' own errors become sentences too. For example, status 3140 becomes "The customer "Harbor Supply" doesn't exist in this company file. Create it first, or pass its id."
