// Where credentials stand in a test that is written in the short way. Used to keep
// them out of files and away from agents, and to put them back when a test returns
// without them.
import { isCredentialName } from './names.js';

// After these a value is written out. A type or a pattern is none.
const LITERAL = new Set(['equals', 'is', '==', '=', 'not', 'not_equal', '!=', '≠', 'in', 'matches']);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const REFERENCE = '\u0001{'; // see lib/configFile.js
const written = (value) => value !== '' && !String(value).includes('{{') && !String(value).includes(REFERENCE) && !/^\$\{\w+\}$/.test(value);

// Credentials inside a longer text: an address, a form, JSON or XML kept as text.
function inText(text, hide, at) {
  if (text.length < 4 || !/[=:<]/.test(text)) return text;
  const named = (all, before, name, value, after = '') => (isCredentialName(decoded(name)) && written(value) ? `${before}${hide([...at, decoded(name)], value)}${after}` : all);
  let out = text.replace(/(\b[a-z][a-z\d+.-]{1,20}:\/\/[^\s/:@?#"']{0,200}:)([^\s/@?#"']{1,500})(?=@)/gi, (all, before, value) => (written(value) ? `${before}${hide([...at, 'password'], value)}` : all));
  out = out.replace(/([?&]([\w.%[\]-]{1,80})=)([^&#\s"'<>]+)/g, (all, before, name, value) => named(all, before, name, value));
  if (/^[\w.%[\]-]{1,80}=[^\s]*$/.test(out)) out = out.replace(/^(([\w.%[\]-]{1,80})=)([^&]+)/, (all, before, name, value) => named(all, before, name, value));
  out = out.replace(/("([\w.-]{1,80})"\s*:\s*")((?:[^"\\]|\\.)+)(")/g, (all, before, name, value, after) => named(all, before, name, value, after));
  out = out.replace(/(\b([A-Za-z_]\w{1,60})\s*:\s*")((?:[^"\\]|\\.)+)(")/g, (all, before, name, value, after) => named(all, before, name, value, after)); // GraphQL
  return out.replace(/(<([\w:.-]{1,80})>)([^<>]+)(?=<\/)/g, (all, before, name, value) => named(all, before, name, value));
}
const decoded = (name) => { try { return decodeURIComponent(name); } catch { return name; } };

function walk(value, hide, at, secret, numbers) {
  if (Array.isArray(value)) return value.map((item, i) => walk(item, hide, [...at, i + 1], secret, numbers));
  // { "body.token": { equals: "…" } } is about the token as well.
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, walk(item, hide, [...at, name], isCredentialName(name) || (secret && LITERAL.has(name)), numbers)]));
  if (secret && (typeof value === 'string' || (numbers && typeof value === 'number'))) return written(value) ? hide(at, value) : value;
  return typeof value === 'string' ? inText(value, hide, at) : value;
}

// Where a step has others inside it. A list among those that run together is a group too.
const INSIDE = ['group', 'together', 'parallel'];
const insideOf = (item) => INSIDE.find((key) => item && Array.isArray(item[key]));

function step(item, hide, at, numbers) {
  if (Array.isArray(item)) return item.map((child, i) => step(child, hide, [...at, i + 1], numbers));
  if (!isObject(item)) return item;
  // What a step saves or asks for by these names is no credential itself.
  const key = insideOf(item);
  const { save, where, signature, name, ...others } = item;
  const { [key]: group, ...rest } = others;
  const out = walk(rest, hide, at, false, numbers);
  if (where !== undefined) out.where = Array.isArray(where) ? where.map((rule, i) => (isObject(rule) && rule.key !== undefined ? { ...rule, value: walk(rule.value, hide, [...at, 'where', i + 1], isCredentialName(rule.key), numbers) } : walk(rule, hide, [...at, 'where', i + 1], false, numbers))) : walk(where, hide, [...at, 'where'], false, numbers);
  if (group !== undefined) out[key] = step(group, hide, at, numbers);
  // In the order it was written, so that a file stays as it was.
  for (const [key, value] of Object.entries({ save, signature, name })) if (value !== undefined) out[key] = value;
  return Object.fromEntries(Object.keys(item).map((key) => [key, out[key]]));
}
// hide(path, value) → what is written instead. numbers: also those, for showing.
export function hideCredentials(test, hide, { numbers = false } = {}) {
  return {
    ...test, ...(test.variables ? { variables: walk(test.variables, hide, ['variables'], false, numbers) } : {}), ...(test.data ? { data: walk(test.data, hide, ['data'], false, numbers) } : {}),
    ...Object.fromEntries(['steps', 'cleanup'].filter((key) => Array.isArray(test[key])).map((key) => [key, test[key].map((item, i) => step(item, hide, [key === 'steps' ? 'step' : 'cleanup', i + 1], numbers))])),
  };
}
export const hideValues = (values, hide, at) => walk(values, hide, at, false, false);
export function hasCredentials(short) { let found = false; hideCredentials(short, (_at, value) => { found = true; return value; }); return found; }

// ---- putting them back ----
// A test that comes back with gaps where its credentials were. Steps may have been
// moved, added or taken out in the meantime, so what counts is what a step says, not
// where it stands. A gap that nothing fits is told instead of filled with a guess.
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// gap: a pattern for what stands in their place.
export const hasGap = (value, gap) => (typeof value === 'string' ? gap.test(value) : !!value && typeof value === 'object' && Object.values(value).some((item) => hasGap(item, gap)));
function fits(next, old, gap) {
  if (typeof next === 'string' && gap.test(next)) return next.replace(gap, '') === '' ? ['string', 'number'].includes(typeof old) : typeof old === 'string' && new RegExp(`^${next.split(gap).map(escaped).join('[\\s\\S]+')}$`).test(old);
  if (Array.isArray(next)) return Array.isArray(old) && next.length === old.length && next.every((item, i) => fits(item, old[i], gap));
  if (isObject(next)) { const keys = Object.keys(next); return isObject(old) && keys.length === Object.keys(old).length && keys.every((key) => Object.hasOwn(old, key) && fits(next[key], old[key], gap)); }
  return Object.is(next, old);
}
const WHOSE = /user|login|mail|account|client|tenant|^name$|^id$|[_-]id$|Id$/i;
// Only the gaps, place by place. undefined when one has no counterpart.
export function patched(next, old, gap) {
  if (typeof next === 'string' && gap.test(next)) return fits(next, old, gap) ? old : undefined;
  if (Array.isArray(next)) { const out = next.map((item, i) => (hasGap(item, gap) ? patched(item, Array.isArray(old) ? old[i] : undefined, gap) : item)); return out.includes(undefined) ? undefined : out; }
  // The password of one person is not that of another.
  if (isObject(next) && Object.values(next).some((item) => typeof item === 'string' && gap.test(item)) && Object.keys(next).some((key) => WHOSE.test(key) && !hasGap(next[key], gap) && !Object.is(next[key], (old || {})[key]))) return undefined;
  if (isObject(next)) { const out = {}; for (const [key, item] of Object.entries(next)) { out[key] = hasGap(item, gap) ? patched(item, isObject(old) && Object.hasOwn(old, key) ? old[key] : undefined, gap) : item; if (out[key] === undefined) return undefined; } return out; }
  return next;
}
const HEADS = ['request', 'event', 'expect', 'mock', 'websocket', 'test', 'set', 'check', 'wait'];
const headOf = (item) => JSON.stringify([HEADS.map((key) => (['set', 'check'].includes(key) ? key in item : item[key])), item.to]);
function* flat(items) { for (const item of items || []) { if (Array.isArray(item)) { yield* flat(item); continue; } yield item; const key = insideOf(item); if (key) yield* flat(item[key]); } }
const alone = (item) => { const { [insideOf(item)]: _inside, ...rest } = item; return rest; };

export function fillGaps(next, old, gap) {
  const lost = [];
  const before = [...flat(old.steps), ...flat(old.cleanup)].map(alone);
  const after = [...flat(next.steps), ...flat(next.cleanup)].map(alone);
  const one = (list) => (new Set(list.map((item) => JSON.stringify(item))).size === 1 ? list[0] : undefined);
  const choose = (item) => {
    const same = before.filter((other) => fits(item, other, gap));
    if (same.length) {
      if (one(same)) return one(same);
      // Alike but for the credential: only their order tells them apart.
      const plain = (other) => JSON.stringify(other).replace(new RegExp(gap, 'g'), '');
      const alike = after.filter((other) => hasGap(other, gap) && plain(other) === plain(item));
      return alike.length === same.length ? same[alike.indexOf(item)] : undefined;
    }
    // Changed otherwise. It still goes to the same place, or its credential does not.
    const near = before.filter((other) => headOf(other) === headOf(item) || fits(headOf(item), headOf(other), gap)).map((other) => patched(item, other, gap)).filter(Boolean);
    return one(near);
  };
  let count = 0;
  const fill = (items, label) => items && items.map((item, i) => {
    if (Array.isArray(item)) return fill(item, `${label} ${i + 1}.`);
    const key = insideOf(item);
    const at = after[count++];
    const found = hasGap(at, gap) ? choose(at) : at;
    if (!found) lost.push({ where: `${label} ${i + 1}`, value: at });
    return { ...(found || at), ...(key ? { [key]: fill(item[key], `${label} ${i + 1}.`) } : {}) };
  });
  const out = { ...next, steps: fill(next.steps || [], 'step') };
  if (next.cleanup) out.cleanup = fill(next.cleanup, 'clean-up step');
  if (hasGap(next.variables, gap)) out.variables = Object.fromEntries(Object.entries(next.variables).map(([name, value]) => { if (!hasGap(value, gap)) return [name, value]; const found = patched(value, (old.variables || {})[name], gap); if (found === undefined) lost.push({ where: `variable ${name}`, value }); return [name, found ?? value]; }));
  if (hasGap(next.data, gap)) out.data = next.data.map((row, i) => { if (!hasGap(row, gap)) return row; const found = one((old.data || []).filter((other) => fits(row, other, gap))) || (fits(row, (old.data || [])[i], gap) && next.data.length === old.data.length ? old.data[i] : undefined); if (!found) lost.push({ where: `row ${i + 1} of the data`, value: row }); return found || row; });
  return { value: out, lost };
}
