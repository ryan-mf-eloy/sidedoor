// Where credentials may stand in a test that is written in the short way. Used to
// keep them out of files and away from agents.
import { SENSITIVE_NAME } from './variables.js';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const written = (value) => (typeof value === 'string' || typeof value === 'number') && value !== '' && !String(value).includes('{{') && !String(value).includes('\u0001{') && !/^\$\{\w+\}$/.test(value);
const byName = (object, hide, at) => (isObject(object) ? Object.fromEntries(Object.entries(object).map(([name, value]) => [name, (SENSITIVE_NAME.test(name) || /[-_]key$/i.test(name)) && written(value) ? hide([...at, name], value) : isObject(value) ? byName(value, hide, [...at, name]) : value])) : object);

// hide(path, value) → what is written instead
function step(item, hide, at) {
  if (!isObject(item)) return item;
  const out = { ...item };
  if (isObject(out.auth)) out.auth = { ...out.auth, ...Object.fromEntries(['token', 'pass'].filter((key) => written(out.auth[key])).map((key) => [key, hide([...at, 'auth', key], out.auth[key])])) };
  if (written(out.secret)) out.secret = hide([...at, 'secret'], out.secret);
  for (const key of ['headers', 'query', 'values', 'set', 'remember', 'form', 'multipart']) if (out[key]) out[key] = byName(out[key], hide, [...at, key]);
  if (isObject(out.body)) out.body = byName(out.body, hide, [...at, 'body']);
  if (Array.isArray(out.group)) out.group = out.group.map((child, i) => step(child, hide, [...at, i + 1]));
  return out;
}
export function hideCredentials(test, hide, { data = false } = {}) {
  return {
    ...test, ...(test.variables ? { variables: byName(test.variables, hide, ['variables']) } : {}), ...(data && test.data ? { data: test.data.map((row, i) => byName(row, hide, ['data', i + 1])) } : {}),
    ...Object.fromEntries(['steps', 'cleanup'].filter((key) => test[key]).map((key) => [key, test[key].map((item, i) => step(item, hide, [key === 'steps' ? 'step' : 'cleanup', i + 1]))])),
  };
}
