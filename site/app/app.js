/* Linkspan's dashboard: your QuickBooks connections, their sync status and
   errors, API keys, and a place to try the API. On GitHub Pages (or with #demo)
   it runs a demo: the same code as the server, with a pretend QuickBooks and a
   pretend Web Connector, all in this browser tab. Nothing is sent anywhere. */
(function () {
  'use strict';
  var E = window.LinkspanEngine;
  if (location.hash.indexOf('#demo') === 0) { try { sessionStorage.setItem('linkspan-demo', '1'); } catch (e) { /* private mode */ } history.replaceState(null, '', location.pathname + '#/'); }
  var DEMO = location.hostname.endsWith('github.io') || location.protocol === 'file:' || (function () { try { return sessionStorage.getItem('linkspan-demo') === '1'; } catch (e) { return false; } })();
  var S = null;
  var route = { view: 'connections', arg: null };
  var ui = { busy: '', shown: null, tryKey: '', tryResult: null, exchanges: [] };
  var $ = function (id) { return document.getElementById(id); };

  /* ------------------------------------------------------------ helpers */
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'text') n.textContent = v;
      else if (k === 'class') n.className = v;
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'selected') n[k] = Boolean(v);
      else n.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (c) { if (c !== null && c !== undefined && c !== false) n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c); });
    return n;
  }
  function toast(text) { var t = $('toast'); t.textContent = text; t.hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(function () { t.hidden = true; }, 6000); }
  function head(title, acts) { return el('div', { class: 'head' }, [el('h1', { text: title }), el('div', { class: 'acts' }, acts || [])]); }
  function field(label, input, hint) { return el('label', {}, [label, hint ? el('span', { class: 'hint', text: hint }) : null, input]); }
  function ago(iso) {
    if (!iso) return 'never';
    var s = Math.round((Date.now() - Date.parse(iso)) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }
  var STATUS = { ok: ['ok', 'Syncing'], error: ['bad', 'Last sync had a problem'], not_polling: ['bad', 'Web Connector hasn\'t called'], paused: ['', 'Paused'], waiting_for_web_connector: ['wait', 'Waiting for the Web Connector'] };
  function badge(status) { var s = STATUS[status] || ['', status]; return el('span', { class: 'badge ' + s[0], text: s[1] }); }
  function download(name, text, type) { var a = el('a', { href: URL.createObjectURL(new Blob([text], { type: type })), download: name }); document.body.appendChild(a); a.click(); a.remove(); }
  var conn = function (id) { return S.connections.filter(function (c) { return c.id === id; })[0] || null; };
  var LABELS = { customers: 'Customers', items: 'Items', invoices: 'Invoices', bills: 'Bills', payments: 'Payments' };

  /* ------------------------------------------------------------ the server, or the demo */
  async function api(method, path, body) {
    if (DEMO) return demo(method, path, body);
    var res = await fetch(path, { method: method, credentials: 'same-origin', headers: Object.assign({ 'X-Linkspan': '1' }, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
    var data = {};
    try { data = await res.json(); } catch (e) { /* not JSON */ }
    if (res.status === 401) { showLogin(data.passwordSet); throw new Error(data.error || 'Please sign in.'); }
    if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
    if (data.connections) S = data;
    return data;
  }
  async function act(method, path, body, done) { try { var r = await api(method, path, body); if (done) toast(done); render(); return r; } catch (e) { toast(e.message); render(); return null; } }

  /* ------------------------------------------------------------ the demo */
  var D = null;
  async function demoSetup() {
    var store = new E.store.Store({ now: function () { return Date.now(); } });
    var qb = new E.sim.SimQuickBooks();
    var c = store.addConnection({ name: 'Harbor Supply Co.', minutes: 5, passwordHash: 'demo-password' });
    store.addKey({ name: 'Demo app', hash: 'x', prefix: 'lsk_demo1234' });
    var wc = E.qbwc.webConnector(store, { checkPassword: function (cn, p) { return p === cn.passwordHash; } });
    D = { store: store, qb: qb, wc: wc, connId: c.id };
    await demoSync(true);
  }
  async function demoSync(quiet) {
    var steps = [];
    var r = await E.sim.runWebConnector({ send: function (x) { return D.wc.handle(x); }, qb: D.qb, username: D.connId, password: 'demo-password', onStep: function (s) { steps.push(s); } });
    ui.exchanges = steps;
    if (!quiet) toast(r.status === 'ok' ? 'The Web Connector ran: ' + D.store.data[D.connId].log[0].text : 'The Web Connector couldn\'t sign in.');
  }
  function demoState() { return JSON.parse(JSON.stringify(E.api.dashboardState(D.store, { demo: true, passwordSet: true, baseUrl: 'https://linkspan.example.com' }))); }
  var demoSecrets = {
    password: function () { var a = 'abcdefghjkmnpqrstuvwxyz23456789', s = ''; for (var i = 0; i < 16; i++) s += a[Math.floor(Math.random() * a.length)]; return s.match(/.{4}/g).join('-'); },
    hashPassword: function (p) { return p; },
    apiKey: function () { var a = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', s = 'lsk_'; for (var i = 0; i < 32; i++) s += a[Math.floor(Math.random() * a.length)]; return s; },
    hashKey: function (k) { return k; },
  };
  async function demo(method, path, body) {
    var r = path.split('?')[0];
    var m = r.match(/^\/api\/connections\/(conn_[a-z0-9_]+)\/qwc$/);
    if (m) return E.qbwc.qwcFile(D.store.connection(m[1]), { appUrl: 'https://linkspan.example.com/qbwc', supportUrl: 'https://linkspan.example.com/support' });
    if (r === '/api/state') { S = demoState(); return S; }
    if (r === '/api/settings' && body && body.webhookUrl) throw new Error('In the demo, nothing is sent, so webhooks are off. On your server, Linkspan posts each finished change to this address, signed.');
    var res = await E.api.dashboard(D.store, method, r, body, demoSecrets);
    if (!res) throw new Error('Not found.');
    S = demoState();
    return Object.assign({}, S, res.data);
  }

  /* ------------------------------------------------------------ views */
  function connectionsView() {
    var acts = [el('a', { class: 'btn primary', href: '#/new', text: 'Add a connection' })];
    var main = [head('Connections', acts)];
    if (!S.connections.length) {
      main.push(el('div', { class: 'card stack' }, [el('h2', { text: 'Connect your first QuickBooks company file' }), el('p', { text: 'Each connection is one company file on one customer\'s computer. You add it here, send them the .qwc file, and they open it in the QuickBooks Web Connector once.' }), el('a', { class: 'btn primary', href: '#/new', text: 'Add a connection' })]));
      return main;
    }
    main.push(el('div', { class: 'grid' }, S.connections.map(function (c) {
      return el('a', { class: 'card conn', href: '#/c/' + c.id }, [
        el('div', { class: 'row' }, [el('h2', { text: c.name, style: 'margin:0' }), badge(c.status)]),
        el('div', { class: 'meta', text: 'Last sync ' + ago(c.last_sync_at) + (c.queued ? ' · ' + c.queued + ' change' + (c.queued === 1 ? '' : 's') + ' waiting' : '') }),
        counts(c),
        c.last_error ? el('div', { class: 'error-box', text: c.last_error }) : null,
      ]);
    })));
    return main;
  }
  function counts(c) { return el('div', { class: 'counts' }, Object.keys(LABELS).map(function (t) { return el('div', {}, [el('b', { text: c.counts[t] }), el('span', { text: LABELS[t] })]); })); }

  function newView() {
    var name = el('input', { required: true, maxlength: 80, placeholder: 'e.g. Harbor Supply Co.' });
    var minutes = el('input', { type: 'number', min: 1, max: 1440, value: 5 });
    return [head('Add a connection'), el('form', { class: 'card stack', onsubmit: async function (e) {
      e.preventDefault();
      var r = await act('POST', '/api/connections', { name: name.value, minutes: Number(minutes.value) });
      if (r) { ui.shown = { kind: 'password', id: r.id, value: r.password }; location.hash = '#/c/' + r.id; }
    } }, [
      field('Name', name, 'Usually your customer\'s company. You can change it later.'),
      field('Sync every', minutes, 'Minutes between Web Connector runs on their computer. 5 is a good start.'),
      el('button', { class: 'btn primary', type: 'submit', text: 'Add it' }),
    ])];
  }

  function connectionView(id) {
    var c = conn(id);
    if (!c) return [head('Not found'), el('p', {}, ['That connection isn\'t here. ', el('a', { href: '#/', text: 'See all connections' })])];
    var main = [head(c.name, [badge(c.status)])];
    if (ui.shown && ui.shown.id === c.id && ui.shown.kind === 'password') {
      main.push(el('div', { class: 'secret' }, [el('h2', { text: 'The Web Connector password' }), el('p', { text: 'Your customer types this into the Web Connector once. Linkspan keeps only a fingerprint of it, so copy it now. You can always make a new one.' }), el('code', { text: ui.shown.value })]));
    }
    main.push(el('div', { class: 'card' }, [
      el('div', { class: 'row' }, [el('h2', { text: 'Set it up on their computer' }), el('button', { class: 'btn primary', type: 'button', text: 'Download the .qwc file', onclick: async function () {
        try { var t = DEMO ? await demo('GET', '/api/connections/' + c.id + '/qwc') : await (await fetch('/api/connections/' + c.id + '/qwc', { credentials: 'same-origin' })).text(); download(c.id + '.qwc', t, 'application/xml'); } catch (e) { toast(e.message); }
      } })]),
      el('ol', { class: 'steps' }, [
        el('li', {}, ['Send them the .qwc file and the password. They need QuickBooks Desktop and the free ', el('b', { text: 'QuickBooks Web Connector' }), ' on the computer with the company file.']),
        el('li', { text: 'They open QuickBooks with the company file, signed in as the admin.' }),
        el('li', { text: 'In the Web Connector, they choose Add an application, pick the .qwc file, and allow access in QuickBooks ("Yes, always; allow access even if QuickBooks is not running").' }),
        el('li', { text: 'They type the password, tick Auto-Run, and press Update Selected. The first sync reads everything; after that, only what changed.' }),
      ]),
      !S.setup.demo && !/^https:\/\//.test(S.setup.baseUrl) && !/localhost|127\.0\.0\.1/.test(S.setup.baseUrl) ? el('p', { class: 'error-box', text: 'This server is at ' + S.setup.baseUrl + '. The Web Connector only talks to https addresses (or localhost), so set LINKSPAN_PUBLIC_URL to the https address before you send .qwc files.' }) : null,
    ]));
    main.push(el('div', { class: 'card' }, [
      el('h2', { text: 'What Linkspan has' }), counts(c),
      el('p', { class: 'meta', text: 'Web Connector last called ' + ago(c.last_poll_at) + ' · last full sync ' + ago(c.last_sync_at) + (c.quickbooks ? ' · ' + c.quickbooks : '') + (c.company_file ? ' · ' + c.company_file : '') }),
      c.last_error ? el('div', { class: 'error-box', text: c.last_error }) : null,
    ]));
    if (S.setup.demo) {
      main.push(el('div', { class: 'card' }, [
        el('h2', { text: 'Play the customer\'s side' }),
        el('p', { text: 'In real life, the Web Connector on your customer\'s computer runs every few minutes. Here you press the button, and a pretend QuickBooks answers.' }),
        el('div', { class: 'acts' }, [
          el('button', { class: 'btn primary', type: 'button', text: 'Run the Web Connector now', onclick: async function () { await demoSync(false); await api('GET', '/api/state'); render(); } }),
          el('button', { class: 'btn', type: 'button', text: 'Change a phone number in QuickBooks', onclick: function () { D.qb.editCustomerInQuickBooks('Lakeview Dental', { Phone: '555-0' + String(100 + Math.floor(Math.random() * 899)) }); toast('Someone changed Lakeview Dental\'s phone in QuickBooks. Run the Web Connector to pick it up.'); } }),
          el('button', { class: 'btn', type: 'button', text: 'Delete an invoice in QuickBooks', onclick: function () { toast(D.qb.deleteInvoiceInQuickBooks('INV-1043') ? 'Invoice INV-1043 was deleted in QuickBooks. Run the Web Connector to pick it up.' : 'INV-1043 is already gone.'); } }),
        ]),
        ui.exchanges.length ? el('div', {}, [el('p', { class: 'meta', text: 'The last run sent ' + ui.exchanges.length + ' qbXML request' + (ui.exchanges.length === 1 ? '' : 's') + '. This is what Linkspan writes so you never have to:' })].concat(ui.exchanges.slice(0, 8).map(function (x, i) {
          var name = (x.request.match(/<(\w+Rq)\b/) || [])[1] || 'Request';
          return el('details', { class: 'exchange' }, [el('summary', { text: (i + 1) + '. ' + name }), el('div', { class: 'two' }, [el('pre', { text: x.request }), el('pre', { text: x.response.length > 6000 ? x.response.slice(0, 6000) + '\n…' : x.response })])]);
        }))) : null,
      ]));
    }
    main.push(el('div', { class: 'card' }, [el('h2', { text: 'Recent changes from your app' }), c.jobs.length ? el('table', {}, [
      el('thead', {}, [el('tr', {}, [el('th', { text: 'When' }), el('th', { text: 'What' }), el('th', { text: 'Status' })])]),
      el('tbody', {}, c.jobs.map(function (j) {
        return el('tr', {}, [el('td', { class: 'meta', text: ago(j.created_at) }), el('td', {}, [el('code', { text: j.op + ' ' + j.type.replace(/s$/, '') }), j.result && j.result.number ? ' ' + j.result.number : j.result && j.result.name ? ' ' + j.result.name : '']),
          el('td', {}, [el('span', { class: 'badge ' + (j.status === 'done' ? 'ok' : j.status === 'failed' ? 'bad' : 'wait'), text: j.status === 'queued' ? 'waiting for the Web Connector' : j.status }), j.error ? el('div', { class: 'meta', text: j.error }) : null, j.warning ? el('div', { class: 'meta', text: j.warning }) : null])]);
      })),
    ]) : el('p', { class: 'meta', text: 'Nothing yet. Changes your app sends through the API show here with QuickBooks\' answer.' })]));
    main.push(el('div', { class: 'card' }, [el('h2', { text: 'Sync log' }), c.log.length ? el('table', {}, [el('tbody', {}, c.log.map(function (l) { return el('tr', {}, [el('td', { class: 'meta', text: ago(l.at) }), el('td', { class: l.kind === 'error' ? 'error' : '', text: l.text })]); }))]) : el('p', { class: 'meta', text: 'Nothing yet.' })]));
    var name = el('input', { value: c.name, maxlength: 80 });
    var minutes = el('input', { type: 'number', min: 1, max: 1440, value: c.minutes });
    main.push(el('div', { class: 'card stack' }, [el('h2', { text: 'Manage' }),
      el('form', { class: 'stack', onsubmit: function (e) { e.preventDefault(); act('PATCH', '/api/connections/' + c.id, { name: name.value, minutes: Number(minutes.value) }, 'Saved. The new timing applies after they download the .qwc file again.'); } }, [field('Name', name), field('Sync every (minutes)', minutes), el('button', { class: 'btn', type: 'submit', text: 'Save' })]),
      el('div', { class: 'acts' }, [
        el('button', { class: 'btn', type: 'button', text: c.paused ? 'Resume syncing' : 'Pause syncing', onclick: function () { act('PATCH', '/api/connections/' + c.id, { paused: !c.paused }, c.paused ? 'Syncing again.' : 'Paused. The Web Connector will be told there\'s nothing to do.'); } }),
        el('button', { class: 'btn', type: 'button', text: 'Read everything again', onclick: function () { act('POST', '/api/connections/' + c.id + '/resync', {}, 'The next sync reads the whole company file again.'); } }),
        el('button', { class: 'btn', type: 'button', text: 'Make a new password', onclick: async function () { if (!confirm('Make a new password? The old one stops working, and your customer has to type the new one into the Web Connector.')) return; var r = await act('POST', '/api/connections/' + c.id + '/password', {}); if (r) { ui.shown = { kind: 'password', id: c.id, value: r.password }; render(); } } }),
        c.queued ? el('button', { class: 'btn danger', type: 'button', text: 'Cancel ' + c.queued + ' waiting change' + (c.queued === 1 ? '' : 's'), onclick: function () { if (confirm('Cancel the changes that QuickBooks hasn\'t seen yet? Your app is told they failed.')) act('POST', '/api/connections/' + c.id + '/cancel', {}, 'Cancelled.'); } }) : null,
        el('button', { class: 'btn danger', type: 'button', text: 'Remove this connection', onclick: async function () { if (!confirm('Remove ' + c.name + '? Linkspan forgets its copy of the data. Nothing changes in QuickBooks.')) return; if (await act('DELETE', '/api/connections/' + c.id)) location.hash = '#/'; } }),
      ]),
    ]));
    return main;
  }

  function keysView() {
    var main = [head('API keys')];
    if (ui.shown && ui.shown.kind === 'key') main.push(el('div', { class: 'secret' }, [el('h2', { text: 'Your new API key' }), el('p', { text: 'Copy it now: Linkspan keeps only a fingerprint, so it can\'t show it again.' }), el('code', { text: ui.shown.value })]));
    var name = el('input', { placeholder: 'e.g. Production app', maxlength: 60 });
    main.push(el('form', { class: 'card stack', onsubmit: async function (e) { e.preventDefault(); var r = await act('POST', '/api/keys', { name: name.value }); if (r) { ui.shown = { kind: 'key', value: r.key }; ui.tryKey = DEMO ? '' : r.key; render(); } } }, [field('Name', name, 'So you can tell keys apart.'), el('button', { class: 'btn primary', type: 'submit', text: 'Make a key' })]));
    main.push(el('div', { class: 'card' }, [S.keys.length ? el('table', {}, [el('thead', {}, [el('tr', {}, [el('th', { text: 'Name' }), el('th', { text: 'Starts with' }), el('th', { text: 'Last used' }), el('th', {})])]),
      el('tbody', {}, S.keys.map(function (k) { return el('tr', {}, [el('td', { text: k.name }), el('td', {}, [el('code', { text: k.prefix + '…' })]), el('td', { class: 'meta', text: ago(k.last_used_at) }), el('td', {}, [el('button', { class: 'btn danger', type: 'button', text: 'Remove', onclick: function () { if (confirm('Remove the key "' + k.name + '"? Apps using it stop working at once.')) act('DELETE', '/api/keys/' + k.id, undefined, 'Removed.'); } })])]); }))]) : el('p', { class: 'meta', text: 'No keys yet. Your app sends one in an Authorization: Bearer header.' })]));
    return main;
  }

  var EXAMPLES = [
    ['List open invoices', 'GET', '/v1/invoices?status=open', ''],
    ['Find a customer', 'GET', '/v1/customers?q=harbor', ''],
    ['Create an invoice', 'POST', '/v1/invoices', '{\n  "customer": "Harbor Supply Co.",\n  "number": "INV-1050",\n  "due_date": "2027-01-15",\n  "lines": [\n    { "item": "Consulting", "quantity": 6, "rate": 150 },\n    { "item": "Dock Cleat", "quantity": 40 }\n  ]\n}'],
    ['A customer that doesn\'t exist', 'POST', '/v1/invoices', '{\n  "customer": "Harbor Supply",\n  "lines": [{ "item": "Consulting", "quantity": 1 }]\n}'],
    ['Record a payment', 'POST', '/v1/payments', '{\n  "customer": "Birch & Pine Builders",\n  "amount": 900,\n  "method": "ACH"\n}'],
    ['Recent changes and their results', 'GET', '/v1/jobs', ''],
  ];
  function tryView() {
    var method = el('select', {}, ['GET', 'POST', 'PATCH'].map(function (x) { return el('option', { text: x, value: x }); }));
    var path = el('input', { value: '/v1/invoices?status=open', 'aria-label': 'Path' });
    var body = el('textarea', { 'aria-label': 'Request body (JSON)', placeholder: 'JSON body for POST and PATCH' });
    var key = el('input', { type: 'password', value: ui.tryKey, placeholder: 'lsk_…', autocomplete: 'off' });
    var main = [head('Try the API')];
    main.push(el('p', { text: DEMO ? 'Send requests to the demo\'s REST API. Reads come from Linkspan\'s copy of the company file. Changes wait for the Web Connector: after a POST, run it from the connection\'s page and look at the job again.' : 'Send requests to this server\'s REST API with one of your keys. Changes are queued until the Web Connector next runs on your customer\'s computer.' }));
    main.push(el('div', { class: 'acts', style: 'margin-bottom:14px' }, EXAMPLES.map(function (x) { return el('button', { class: 'btn', type: 'button', text: x[0], onclick: function () { method.value = x[1]; path.value = x[2]; body.value = x[3]; } }); })));
    var form = el('form', { class: 'card stack', style: 'max-width:none', onsubmit: async function (e) {
      e.preventDefault();
      ui.tryKey = key.value;
      var b = null;
      if (method.value !== 'GET' && body.value.trim()) { try { b = JSON.parse(body.value); } catch (er) { toast('The body isn\'t valid JSON.'); return; } }
      ui.tryResult = await sendTry(method.value, path.value.trim(), b, key.value);
      ui.tryInputs = { method: method.value, path: path.value, body: body.value };
      render();
    } }, [
      DEMO ? null : field('API key', key, 'Kept only while this page is open.'),
      el('div', { class: 'try-line' }, [method, path, el('button', { class: 'btn primary', type: 'submit', text: 'Send' })]),
      body,
    ]);
    if (ui.tryInputs) { method.value = ui.tryInputs.method; path.value = ui.tryInputs.path; body.value = ui.tryInputs.body; }
    main.push(form);
    if (ui.tryResult) main.push(el('div', { class: 'card' }, [el('div', { class: 'status-line', text: ui.tryResult.status + ' ' + (ui.tryResult.ms != null ? '· ' + ui.tryResult.ms + ' ms' : '') }), el('pre', { text: JSON.stringify(ui.tryResult.data, null, 2) })]));
    return main;
  }
  async function sendTry(method, path, body, key) {
    var t0 = performance.now();
    if (DEMO) {
      var u = new URL(path, 'https://x.example');
      try {
        var r = E.api.rest(D.store, method, u.pathname.replace(/\/+$/, ''), Object.fromEntries(u.searchParams), body, {});
        S = demoState();
        if (!r) return { status: 404, data: { error: { message: 'There\'s nothing at that address.', type: 'not_found' } } };
        return { status: r.status, data: r.data, ms: Math.round(performance.now() - t0) };
      } catch (e) { return { status: e.status || 400, data: { error: { message: e.message, type: 'invalid_request' } } }; }
    }
    try {
      var res = await fetch(path, { method: method, headers: Object.assign({ Authorization: 'Bearer ' + key }, body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, data: await res.json(), ms: Math.round(performance.now() - t0) };
    } catch (e) { return { status: 0, data: { error: { message: e.message } } }; }
  }

  function settingsView() {
    var url = el('input', { type: 'url', value: S.settings.webhookUrl, placeholder: 'https://your-app.example.com/linkspan-webhook' });
    var main = [head('Settings')];
    if (ui.shown && ui.shown.kind === 'webhook') main.push(el('div', { class: 'secret' }, [el('h2', { text: 'Webhook signing secret' }), el('p', { text: 'Use it to check the Linkspan-Signature header on each webhook. Copy it now.' }), el('code', { text: ui.shown.value })]));
    main.push(el('form', { class: 'card stack', onsubmit: async function (e) { e.preventDefault(); var r = await act('PUT', '/api/settings', { webhookUrl: url.value }, 'Saved.'); if (r && r.webhookSecret) { ui.shown = { kind: 'webhook', value: r.webhookSecret }; render(); } } }, [
      el('h2', { text: 'Webhook' }),
      field('Address', url, 'When QuickBooks accepts or refuses a change, Linkspan posts the job here. Leave it empty to turn webhooks off.'),
      el('div', { class: 'acts' }, [el('button', { class: 'btn primary', type: 'submit', text: 'Save' }), S.settings.hasWebhookSecret ? el('button', { class: 'btn', type: 'button', text: 'Make a new signing secret', onclick: async function () { var r = await act('POST', '/api/settings/webhook-secret', {}); if (r) { ui.shown = { kind: 'webhook', value: r.webhookSecret }; render(); } } }) : null]),
    ]));
    if (!S.setup.demo && S.setup.passwordSet) main.push(el('div', { class: 'card' }, [el('button', { class: 'btn', type: 'button', text: 'Sign out', onclick: async function () { await fetch('/api/logout', { method: 'POST', headers: { 'X-Linkspan': '1' } }); location.reload(); } })]));
    return main;
  }

  /* ------------------------------------------------------------ routing */
  function parse() {
    var h = location.hash.replace(/^#\/?/, '');
    var p = h.split('/');
    if (p[0] === 'c' && p[1]) return { view: 'connection', arg: p[1] };
    if (['new', 'keys', 'try', 'settings'].indexOf(p[0]) >= 0) return { view: p[0] };
    return { view: 'connections' };
  }
  function render() {
    if (!S) return;
    var views = { connections: connectionsView, new: newView, connection: function () { return connectionView(route.arg); }, keys: keysView, try: tryView, settings: settingsView };
    var main = $('main');
    var y = window.scrollY;
    main.replaceChildren.apply(main, views[route.view]());
    window.scrollTo(0, y);
    document.querySelectorAll('[data-nav]').forEach(function (a) { var n = a.getAttribute('data-nav'); a.classList.toggle('on', n === route.view || (n === 'connections' && (route.view === 'connection' || route.view === 'new'))); });
  }
  window.addEventListener('hashchange', function () {
    var before = route;
    route = parse();
    if (before.view !== route.view || before.arg !== route.arg) { if (!(ui.shown && ui.shown.id === route.arg)) ui.shown = null; window.scrollTo(0, 0); }
    render();
    $('main').focus({ preventScroll: true });
  });
  function showLogin(passwordSet) {
    $('shell').hidden = true;
    $('login').hidden = false;
    if (!passwordSet) $('login-error').textContent = 'Set LINKSPAN_PASSWORD on the server to use the dashboard from another device.';
  }
  $('login-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    var res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Linkspan': '1' }, body: JSON.stringify({ password: $('login-password').value }) });
    var d = await res.json().catch(function () { return {}; });
    if (!res.ok) { $('login-error').textContent = d.error || 'That didn\'t work.'; return; }
    start();
  });
  async function start() {
    try {
      if (DEMO) { $('demo-bar').hidden = false; if (!D) await demoSetup(); }
      await api('GET', '/api/state');
      $('login').hidden = true;
      $('shell').hidden = false;
      route = parse();
      render();
    } catch (e) { if (!$('login').hidden) return; toast(e.message); }
  }
  start();
})();
