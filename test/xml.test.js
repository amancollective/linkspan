import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseXml, xml, textOf, kid, escapeXml, XmlError } from '../src/xml.js';

test('reads elements, attributes, entities and CDATA', () => {
  const d = parseXml('<?xml version="1.0"?><!-- hi --><a x="1 &amp; 2"><b>Birch &amp; Pine</b><c/><d><![CDATA[<raw>]]></d><e>&#233;&#x41;</e></a>');
  assert.equal(d.attrs.x, '1 & 2');
  assert.equal(textOf(d, 'b'), 'Birch & Pine');
  assert.equal(textOf(d, 'd'), '<raw>');
  assert.equal(textOf(d, 'e'), 'éA');
  assert.ok(kid(d, 'c'));
});

test('refuses broken documents and entity declarations', () => {
  assert.throws(() => parseXml('<a><b></a>'), XmlError);
  assert.throws(() => parseXml('<a>'), XmlError);
  assert.throws(() => parseXml('<!DOCTYPE x [<!ENTITY y "z">]><a>&y;</a>'), XmlError);
  assert.throws(() => parseXml('<a/><b/>'), XmlError);
});

test('writes nested elements, lists and escapes text', () => {
  const s = xml(['Q', { v: '1' }, ['A', 'x<y & "z"'], undefined, [['L', '1'], ['L', '2']]]);
  assert.match(s, /<A>x&lt;y &amp; &quot;z&quot;<\/A>/);
  assert.equal((s.match(/<L>/g) ?? []).length, 2);
  assert.equal(escapeXml('a\u0001b'), 'ab');
  assert.equal(textOf(parseXml(s), 'A'), 'x<y & "z"');
});
