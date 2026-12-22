# Contributing to Linkspan

Thanks for helping. Linkspan is for developers whose product has to sync with QuickBooks Desktop. Changes that keep the API predictable and the errors readable are the easiest to accept. If QuickBooks itself behaves differently from the pretend QuickBooks in src/sim.js, a test that shows it is the most useful thing you can send.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. There's nothing to install from npm: Linkspan uses only what comes with Node.

```bash
npm run dev     # the dashboard at http://localhost:8080
npm test        # run the tests (with a pretend QuickBooks and a pretend Web Connector)
npm run build   # after changing src/, copy it into the demo's engine
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: the Web Connector service, the REST API and the dashboard. |
| `src/qbwc.js` | The SOAP service the Web Connector calls, and the .qwc file. |
| `src/sync.js` | One Web Connector session: changes first, then what changed in QuickBooks, then what was deleted. |
| `src/qbxml.js` | Writes qbXML requests in the order QuickBooks requires, reads its answers, and explains its errors. |
| `src/validate.js` | Checks what your app sends against QuickBooks' rules before it's queued. |
| `src/api.js` | The REST API and the dashboard's API, shared by the server and the demo. |
| `src/store.js` | Connections, the copy of each company file, waiting changes and keys. |
| `src/xml.js` | A small XML reader and writer. |
| `src/sim.js` | A pretend QuickBooks company file and Web Connector, for the tests and the demo. |
| `site/app/` | The dashboard. Also the demo. |
| `docs/api.md` | The REST API reference. |
| `test/` | Tests using Node's built-in test runner. |

## Guidelines

- **JSON in, JSON out.** Nobody using the API should see qbXML.
- **Errors for people.** Every QuickBooks error becomes a sentence that says what to do.
- **Order matters.** qbXML elements go in the order Intuit's reference gives. Add a test for any new field.
- **No dependencies.** The server uses only Node; the dashboard uses only the browser.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [GNU Affero General Public Licence, version 3](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
