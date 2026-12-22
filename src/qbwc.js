// The QuickBooks Web Connector side: the SOAP service the Web Connector calls
// every few minutes on your customer's computer, and the .qwc file they open
// once to set it up. Intuit's Web Connector programmer's guide describes the
// methods; this file answers each one.
import { parseXml, kid, kids, textOf, local, escapeXml, xml } from './xml.js';
import { beginSession, nextRequest, takeResponse, versionFor } from './sync.js';
import { explainHresult } from './qbxml.js';

const NS = 'http://developer.intuit.com/';
export const SERVER_VERSION = 'Linkspan 1.0.0';
const SESSION_MS = 30 * 60e3;

export class SoapError extends Error {}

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
export function soapFault(message) {
  return `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><soap:Fault><faultcode>soap:Client</faultcode><faultstring>${escapeXml(message)}</faultstring></soap:Fault></soap:Body></soap:Envelope>`;
}

/** Reads a SOAP call into its method name and parameters. */
export function readCall(text) {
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
export function webConnector(store, { checkPassword, onFinished = () => {}, onJob = () => {} } = {}) {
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
export function qwcFile(conn, { appUrl, supportUrl }) {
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
export function wsdl(location) {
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
export function soapCall(method, params = {}) {
  const inner = Object.entries(params).map(([k, v]) => `<${k}>${escapeXml(v)}</${k}>`).join('');
  return `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${method} xmlns="${NS}">${inner}</${method}></soap:Body></soap:Envelope>`;
}
/** Reads a SOAP response's result: a string, or a list of strings. */
export function soapResult(text) {
  const doc = parseXml(text);
  const body = kid(doc, 'Body');
  const resp = kids(body)[0];
  if (local(resp.name) === 'Fault') throw new SoapError(textOf(resp, 'faultstring'));
  const r = kids(resp)[0];
  const strings = kids(r, 'string');
  return strings.length ? strings.map((x) => x.text) : (r?.text ?? '');
}
