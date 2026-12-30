// Values that mocks and agents must not repeat: secrets of environments, and
// credentials that a person wrote into a test. A mock can be made to tell what it was
// sent, piece by piece, so they are taken out before it looks.
import { hideCredentials } from './credentials.js';
import { shortTest } from './definition.js';

const MIN = 6; // shorter values would match ordinary text
const parse = (text) => { try { return JSON.parse(text) || {}; } catch { return {}; } };
const leaves = (value) => (value && typeof value === 'object' ? Object.values(value).flatMap(leaves) : value == null || typeof value === 'boolean' ? [] : [String(value)]);
// As a value looks in an address, a form, JSON, JSON inside JSON, and Basic sign-in.
export function formsOf(text) {
  const quoted = JSON.stringify(text).slice(1, -1);
  return [text, encodeURIComponent(text), new URLSearchParams({ v: text }).toString().slice(2), quoted, JSON.stringify(quoted).slice(1, -1), Buffer.from(text).toString('base64')];
}

const cache = new WeakMap();
export function hiddenValues(db) {
  const environments = db.prepare('SELECT variables FROM test_environments').all().map((row) => row.variables);
  const { n, v, t } = db.prepare('SELECT COUNT(*) AS n, SUM(version) AS v, MAX(updated_at) AS t FROM tests').get();
  const key = `${n} ${v} ${t} ${environments.join('\n')}`;
  const old = cache.get(db);
  if (old && old.key === key) return old.values;
  const found = new Set();
  const add = (value) => { for (const text of leaves(value)) if (text.length >= MIN && !text.includes('{{')) for (const form of formsOf(text)) found.add(form); };
  for (const text of environments) for (const item of parse(text).items || []) if (item.secret) add(item.value);
  for (const { definition } of db.prepare('SELECT definition FROM tests').all()) { try { hideCredentials(shortTest({ name: '', suite: '', steps: [], cleanup: [], ...parse(definition) }), (_at, value) => { add(value); return value; }, { numbers: true }); } catch { /* from a later version */ } }
  const values = [...found].sort((a, b) => b.length - a.length);
  cache.set(db, { key, values });
  return values;
}
export const HIDDEN = '[credential]';
export function without(value, secrets) {
  if (typeof value === 'string') return secrets.reduce((text, secret) => (text.includes(secret) ? text.replaceAll(secret, HIDDEN) : text), value);
  if (Array.isArray(value)) return value.map((item) => without(item, secrets));
  return value && typeof value === 'object' && !Buffer.isBuffer(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, without(item, secrets)])) : value;
}
