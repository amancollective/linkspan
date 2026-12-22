<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/linkspan-logo.svg">
    <img src="assets/brand/linkspan-logo-on-light.svg" alt="Linkspan" width="300">
  </picture>
</p>

<p align="center"><b>QuickBooks Desktop, with a REST API.</b><br>Linkspan speaks the QuickBooks Web Connector and qbXML so your app doesn't have to. It keeps a copy of each customer's company file and gives your app JSON endpoints for customers, items, invoices, bills and payments, errors written for people, and a status page for every customer. You host it.</p>

<p align="center">
  <a href="https://amancollective.github.io/linkspan/app/"><b>Try the demo</b></a> ·
  <a href="#install-it">Install it</a> ·
  <a href="#connect-a-company-file">Connect a company file</a> ·
  <a href="docs/api.md">API reference</a>
</p>

![Linkspan's dashboard for Harbor Supply Co. showing it synced, with counts of customers, items, invoices, bills and payments, next to an API request for open invoices and its JSON answer.](docs/example.png)

## What it does

Thousands of businesses still run QuickBooks Desktop, and they aren't moving. If your product serves them, you have to sync with it, and that means a SOAP service for the Web Connector to call, qbXML whose element order matters, session tickets, iterators, edit sequences and error codes like 3140. Linkspan is that part, done once.

```bash
curl "https://linkspan.yourcompany.com/v1/invoices?status=open&updated_since=2026-12-01" \
  -H "Authorization: Bearer $LINKSPAN_KEY"
```

```json
{ "data": [{ "id": "1D8-1700000057", "number": "INV-1042", "customer": { "id": "80000001-1700000002", "name": "Harbor Supply Co." },
             "date": "2026-12-02", "due_date": "2027-01-01", "total": 4140, "balance": 4140, "status": "open", "lines": [ ... ] }],
  "has_more": false, "next_cursor": null, "synced_at": "2026-12-20T15:02:11.000Z" }
```

- **Five types, read and write.** Customers, items, invoices, bills and payments. Create customers, invoices, bills and payments; change customers, invoice details and items. See the [API reference](docs/api.md).
- **Only what changed.** The first sync reads the whole company file in pages of 100. After that, each run asks QuickBooks only for what changed or was deleted since the last one.
- **Checked before it's queued.** Lengths, dates, amounts and required fields are checked against QuickBooks' own limits when your app sends them, so mistakes show up at once, not at the next sync.
- **Errors for people.** "The customer "Harbor Supply" doesn't exist in this company file. Create it first, or pass its id." instead of `statusCode="3140"`. The Web Connector's own errors (QuickBooks not open, the wrong company file, access not allowed) get the same treatment.
- **A status for every customer.** When the Web Connector last called, what each run did, which changes QuickBooks refused and why.
- **Signed webhooks.** Each change QuickBooks accepts or refuses is posted to your app.

[Try the demo](https://amancollective.github.io/linkspan/app/). It runs in your browser with a made-up company file and a pretend QuickBooks. Send API requests, run the pretend Web Connector, and see the qbXML Linkspan writes for you.

**What it doesn't do.** Linkspan works with QuickBooks **Desktop** (Pro, Premier and Enterprise), not QuickBooks Online, which has its own REST API. Changes reach QuickBooks only when the Web Connector runs on your customer's computer, so they wait for the next sync (5 minutes by default) instead of happening at once. It doesn't delete or void records, change invoice lines, or create items, vendors or accounts yet. It handles one currency per company file.

**Tested how.** QuickBooks Desktop only runs on Windows, so Linkspan's tests use a pretend QuickBooks ([src/sim.js](src/sim.js)) that answers qbXML the way Intuit's reference describes, including its main errors. Linkspan writes qbXML 13.0 (QuickBooks 2014 and later) in the element order Intuit's reference gives. It hasn't been run against every edition and version of QuickBooks Desktop. If QuickBooks refuses a request that Linkspan sends, please [open an issue](https://github.com/amancollective/linkspan/issues) with the request and the answer.

## Connect a company file

Each connection is one company file on one customer's computer.

1. In Linkspan's dashboard, choose **Add a connection** and give it your customer's name. Linkspan shows a password once, and offers a `.qwc` file.
2. Send both to your customer. They need QuickBooks Desktop and the free [QuickBooks Web Connector](https://developer.intuit.com/app/developer/qbdesktop/docs/get-started/get-started-with-quickbooks-web-connector) on the computer with the company file.
3. With QuickBooks open on that company file, signed in as the admin, they open the Web Connector, choose **Add an application**, pick the `.qwc` file, and allow access in QuickBooks. "Yes, always; allow access even if QuickBooks is not running" lets it sync without anyone at the desk.
4. They type the password into the Web Connector, tick **Auto-Run**, and press **Update Selected**.

The first sync reads everything. After that the Web Connector calls every 5 minutes (you can change that), sends the changes your app queued, and brings back what changed in QuickBooks. If something goes wrong, the dashboard says what and what to do.

The Web Connector only talks to `https` addresses (or `localhost`). Set `LINKSPAN_PUBLIC_URL` to your server's `https` address before you make `.qwc` files for customers.

## Install it

**To try it on your own computer:** you need [Node.js](https://nodejs.org) 22 or newer. Linkspan has no other dependencies.

```bash
git clone https://github.com/amancollective/linkspan.git
cd linkspan
npm start
```

Open [http://localhost:8080](http://localhost:8080). Without a password, the dashboard only answers on that computer. If QuickBooks and the Web Connector are on the same Windows computer, you can connect it to `http://localhost:8080` right away.

**On Render:** fork this repository, then in [Render](https://render.com) choose **New**, then **Blueprint**, and pick your fork. Set `LINKSPAN_PUBLIC_URL` to the address Render gives you (or your own domain). The data is kept on a disk, which needs one of Render's paid plans. Sign in with the `LINKSPAN_PASSWORD` that Render made for you, under **Environment**.

**With Docker:**

```bash
docker build -t linkspan .
docker run -d -p 8080:8080 -v linkspan-data:/data \
  -e LINKSPAN_PASSWORD='choose-a-long-password' \
  -e LINKSPAN_PUBLIC_URL='https://linkspan.yourcompany.com' \
  linkspan
```

Put it behind your usual HTTPS proxy, and set `LINKSPAN_TRUST_PROXY=1` if the proxy is on another machine.

## Settings

| Setting | What it does |
| --- | --- |
| `LINKSPAN_PASSWORD` | Your dashboard password. Needed on any server. Without it, the dashboard only answers on the computer Linkspan runs on. |
| `LINKSPAN_PUBLIC_URL` | The `https` address your server is reached at. It goes into each `.qwc` file. |
| `LINKSPAN_SECRET` | Optional. Signs your dashboard sign-in. Set a long random value so sign-ins survive restarts. |
| `LINKSPAN_DATA_DIR` | Where everything is kept. Default `./data`. |
| `LINKSPAN_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:8080`; use `HOST=0.0.0.0` on a server. |

**What's kept.** In the data folder: `linkspan.json` (connections, webhook address, and only fingerprints of API keys and Web Connector passwords) and one file per connection with its copy of the company file and its recent changes. Finished jobs are kept for 30 days. The copy holds your customers' customer names, contact details and amounts, so treat the data folder like their books: keep it on a server you trust, and back it up.

## Making changes

```bash
npm test        # the Web Connector service, qbXML, checks and the REST API, against a pretend QuickBooks
npm run build   # copy src/ into site/shared/engine.js after you change it; the demo uses that copy
```

See [CONTRIBUTING.md](CONTRIBUTING.md). A qbXML request that QuickBooks refused, with its answer and the names and amounts changed, is the most useful bug report.

## Want help?

Linkspan is made by **Aman Dudeja**. If you'd like it set up for your product and your customers, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Linkspan is released under the [GNU Affero General Public Licence, version 3](LICENSE). You can use it, change it and run it for your own product. If you offer a changed version to others as a service, you must share your changes under the same licence.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)). The demo's company file is made up and its QuickBooks is pretend. QuickBooks and the QuickBooks Web Connector belong to Intuit, and Linkspan isn't connected with Intuit. The Linkspan name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
