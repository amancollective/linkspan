// A small XML reader and writer: enough for SOAP and qbXML, with no dependencies.
// Elements become { name, attrs, children, text }. Text inside an element is
// joined; mixed content isn't needed for either format.

export class XmlError extends Error {}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function unescapeXml(s) {
  return String(s).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (all, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    return ENT[e] ?? all;
  });
}
export const escapeXml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c])
  // Characters XML 1.0 can't carry at all.
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');

/** Parses a whole document and returns its root element. */
export function parseXml(src) {
  const s = String(src ?? '');
  if (s.length > 50e6) throw new XmlError('That XML is too big.');
  let i = 0;
  const root = { name: '#doc', attrs: {}, children: [], text: '' };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) { top().text += unescapeXml(s.slice(i)); break; }
    if (lt > i) top().text += unescapeXml(s.slice(i, lt));
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); if (e < 0) throw new XmlError('A comment never ends.'); i = e + 3; continue; }
    if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt + 9); if (e < 0) throw new XmlError('A CDATA section never ends.'); top().text += s.slice(lt + 9, e); i = e + 3; continue; }
    if (s.startsWith('<?', lt)) { const e = s.indexOf('?>', lt + 2); if (e < 0) throw new XmlError('A processing instruction never ends.'); i = e + 2; continue; }
    if (s.startsWith('<!', lt)) {
      // A DOCTYPE. Internal subsets (entity declarations) are refused, so no entity tricks.
      const e = s.indexOf('>', lt + 2);
      if (e < 0 || s.slice(lt, e).includes('[')) throw new XmlError('Document type declarations aren\'t accepted.');
      i = e + 1; continue;
    }
    if (s[lt + 1] === '/') {
      const e = s.indexOf('>', lt + 2);
      if (e < 0) throw new XmlError('A closing tag never ends.');
      const name = s.slice(lt + 2, e).trim();
      const el = stack.pop();
      if (!el || el === root || el.name !== name) throw new XmlError(`Expected </${el?.name}> but found </${name}>.`);
      i = e + 1; continue;
    }
    // An opening tag: read up to the '>' that isn't inside quotes.
    let j = lt + 1, q = null;
    for (; j < s.length; j++) { const c = s[j]; if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') break; }
    if (j >= s.length) throw new XmlError('A tag never ends.');
    let body = s.slice(lt + 1, j);
    const selfClose = body.endsWith('/');
    if (selfClose) body = body.slice(0, -1);
    const m = body.match(/^([^\s/>]+)/);
    if (!m) throw new XmlError('A tag has no name.');
    const el = { name: m[1], attrs: {}, children: [], text: '' };
    for (const a of body.slice(m[1].length).matchAll(/([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) el.attrs[a[1]] = unescapeXml(a[3] ?? a[4]);
    top().children.push(el);
    if (!selfClose) stack.push(el);
    if (stack.length > 200) throw new XmlError('That XML is nested too deeply.');
    i = j + 1;
  }
  if (stack.length !== 1) throw new XmlError(`<${top().name}> is never closed.`);
  const els = root.children;
  if (els.length !== 1) throw new XmlError('An XML document needs exactly one root element.');
  return els[0];
}

/** The name without any namespace prefix. */
export const local = (name) => String(name).replace(/^.*:/, '');
export const kids = (el, name) => (el?.children ?? []).filter((c) => !name || local(c.name) === name);
export const kid = (el, name) => kids(el, name)[0];
export const textOf = (el, name) => { const k = name ? kid(el, name) : el; return k ? k.text.trim() : undefined; };

/**
 * Writes XML from a plain description: [name, attrs?, ...children], where a
 * child is a string (text) or another description. Undefined children are skipped,
 * so optional fields can be written inline.
 */
export function xml(node, indent = '') {
  if (node == null || node === false) return '';
  if (typeof node === 'string' || typeof node === 'number') return escapeXml(node);
  const [name, ...rest] = node;
  let attrs = {};
  if (rest.length && rest[0] && typeof rest[0] === 'object' && !Array.isArray(rest[0])) attrs = rest.shift();
  const a = Object.entries(attrs).filter(([, v]) => v != null).map(([k, v]) => ` ${k}="${escapeXml(v)}"`).join('');
  // A child that's an array of descriptions (a list) is spread in place.
  const isList = (c) => Array.isArray(c) && (c.length === 0 || typeof c[0] !== 'string');
  const children = [];
  const add = (c) => { if (isList(c)) c.forEach(add); else if (c != null && c !== false && c !== '') children.push(c); };
  rest.forEach(add);
  if (!children.length) return `${indent}<${name}${a}/>`;
  if (children.every((c) => typeof c === 'string' || typeof c === 'number')) return `${indent}<${name}${a}>${children.map(escapeXml).join('')}</${name}>`;
  const inner = children.map((c) => (Array.isArray(c) ? xml(c, indent + '  ') : indent + '  ' + escapeXml(c))).filter(Boolean).join('\n');
  return `${indent}<${name}${a}>\n${inner}\n${indent}</${name}>`;
}
