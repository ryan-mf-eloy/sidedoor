import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { codeStatus, formatCode, highlightCode, validateCode } from '../public/code-format.js';
import { placePopup } from '../public/core/popup.js';

test('formats, validates and safely highlights JSON, XML and GraphQL', () => {
  const json = formatCode('{"b":2,"a":true}', 'json');
  assert.equal(json.valid, true);
  assert.equal(json.formatted, '{\n  "b": 2,\n  "a": true\n}');
  assert.equal(validateCode('{"a": }', 'json').valid, false);

  assert.equal(validateCode('<root><item/></root>', 'xml').valid, true);
  assert.equal(validateCode('<root><item></root>', 'xml').valid, false);
  assert.match(formatCode('query Health{health}', 'graphql').formatted, /query Health \{/);
  assert.equal(validateCode('query Health { health', 'graphql').valid, false);
  assert.equal(codeStatus('type Query { ok: Boolean }', 'graphql').text, '', 'the server has the last word on SDL');

  const highlighted = highlightCode('<root>{{request.id}}</root>', 'xml');
  assert.match(highlighted, /&lt;<\/span>/);
  assert.doesNotMatch(highlighted, /<root>/);
  assert.match(highlightCode('{"id":"{{response.body.id}}"}', 'json'), /font-weight:600/);
  const incompleteTemplate = highlightCode('{"id":"{{response.body.order"}', 'json');
  assert.match(incompleteTemplate, /text-decoration:underline wavy/);
  assert.match(incompleteTemplate, /\{\{response\.body\.order/);
  assert.equal(codeStatus('{"ok":true}', 'json').text, 'Valid JSON');
});

test('screens are made of our own controls, never of those a browser brings', () => {
  const files = readdirSync(new URL('../public/', import.meta.url), { recursive: true }).filter((name) => name.endsWith('.js'));
  const native = /h\('(?:select|datalist|option|details|summary|progress|meter)'|<(?:select|datalist|details|progress|meter)\b|type: '(?:checkbox|radio|search|range|color|date|time|datetime-local)'|\b(?:alert|prompt)\(/;
  const found = files.flatMap((name) => readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8').split('\n').flatMap((line, i) => (native.test(line) ? [`${name}:${i + 1} ${native.exec(line)[0]}`] : [])));
  assert.ok(files.length > 30);
  assert.deepEqual(found, []);
});

test('a popup stays on screen, and in its part of the page', () => {
  const screen = { width: 1200, height: 800 };
  const size = { width: 240, height: 180 };
  const at = (left, top, options, box = size) => placePopup({ left, top, right: left + 40, bottom: top + 40 }, box, screen, options);
  assert.deepEqual(at(30, 100), { direction: 'down', maxHeight: 320, top: 146, left: 30 });
  assert.deepEqual(at(30, 700), { direction: 'up', maxHeight: 320, top: 514, left: 30 });
  // Aligned with the other edge when it would leave the screen.
  assert.equal(at(1150, 100).left, 950);
  assert.equal(at(600, 100, { align: 'end' }).left, 400);
  // A menu at the left edge of the content does not open over the navigation.
  assert.equal(at(260, 100, { align: 'end', region: { left: 236, right: 1200 } }).left, 260);
  // Too big for either side, it takes the larger one and scrolls.
  assert.deepEqual(at(30, 500, { maxHeight: 900 }, { width: 240, height: 2000 }), { direction: 'up', maxHeight: 486, top: 8, left: 30 });
  assert.equal(at(1190, 100, {}, { width: 1190, height: 100 }).left, 8);
});

test('formatting moves whitespace only and never rewrites tokens', () => {
  const json = '{"id":1234567890123456789,"n":10.00,"a":1,"a":2,"2":"x","1":[]}';
  assert.equal(formatCode(json, 'json').formatted.replace(/\s/g, ''), json);
  const query = '{user{...F ...on User{id}n(x:1e5)}}fragment F on User{id}';
  const sdl = 'type A implements B&C{id:ID!}';
  for (const source of [query, sdl]) assert.equal(formatCode(source, 'graphql').formatted.replace(/\s/g, ''), source.replace(/\s/g, ''));
  assert.match(formatCode('<p>Hi <b>x</b> <i>y</i></p>', 'xml').formatted, /Hi <b>x<\/b> <i>y<\/i>/);
});

test('hostile code stays within a linear time budget', () => {
  const size = 90_000;
  const inputs = ['['.repeat(5000) + ']'.repeat(5000), `{{${' '.repeat(size)}`, '{{a}}'.repeat(size / 5), `<a${' '.repeat(size)}`, '<!--'.repeat(size / 4), '<a "'.repeat(size / 4), `curl ${'\n'.repeat(size)}`];
  const started = performance.now();
  for (const input of inputs) highlightCode(input);
  assert.ok(performance.now() - started < 2000);
  assert.doesNotMatch(highlightCode('{"a":"{{x}}"}', 'json', { templates: false }), /font-weight:600/);
});
