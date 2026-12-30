// Variables of a running test, and texts filled in with them. The layers, from the
// first that is asked to the last: what the run was given, the current loop, saved
// values, the row, the environment, the test. A reused test adds layers of its own.
import { evaluate, render } from '../lib/template.js';
import { byPath } from './checks.js';
import { StepError } from './errors.js';
import { isCredentialName } from './names.js';
import { redactBody, redactHeaders } from '../lib/eventConfig.js';

const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
export const MASK = '••••••';
// JSON, and not a text that begins with a variable.
export const looksJson = (text) => /^\s*(\[|\{(?!\{))/.test(text);
const parsed = (text) => { try { return JSON.parse(text); } catch { return text; } };

// A written value that uses others. Worked out when it is first needed, so the order
// in which variables are written does not matter, and again when what it uses changed.
const MAX_LENGTH = 5_000_000;
class Written { constructor(input) { this.input = input; } }
const isTemplate = (input) => (typeof input === 'string' ? input.includes('{{') : !!input && typeof input === 'object' && JSON.stringify(input).includes('{{'));
// A secret that may not be used here, and why.
class Withheld { constructor(why) { this.why = why; } }
const alike = (a, b) => Object.is(a, b) || (!!a && !!b && typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b));

export class Variables {
  constructor(parent = null, { secrets = parent ? parent.secrets : null, given = parent ? parent.given : null, denied = parent ? parent.denied : null, keeps = false, echo = null } = {}) {
    Object.assign(this, { echo, values: Object.create(null), marked: new Set(), parent, secrets, given, denied, keeps, numbers: parent ? parent.numbers : new Set(), clock: parent ? parent.clock : { n: 0, doubtful: false }, meta: Object.create(null) });
  }
  // Values as they are written by a person: they may use other variables.
  write(values, { secret = false } = {}) {
    for (const [name, input] of Object.entries(values || {})) { if (secret) this.marked.add(name); this.put(name, isTemplate(input) ? new Written(input) : input); if (secret && this.secrets && !isTemplate(input)) this.secrets.add(input); }
    return this;
  }
  // Values that came from outside. They are never read as templates.
  put(name, value) {
    this.clock.n++;
    delete this.meta[name];
    this.values[name] = value;
    if (this.secrets && !(value instanceof Written) && !(value instanceof Withheld)) this.secrets.notice(name, value);
  }
  withhold(name, why = `This run may not use the secret "${name}"`) { this.values[name] = new Withheld(why); }
  knows(name) { if (this.given && has(this.given.values, name)) return true; for (let layer = this; layer; layer = layer.parent) if (has(layer.values, name)) return true; return false; }

  own(name) {
    const value = this.values[name];
    if (value instanceof Withheld) throw new StepError(value.why);
    if (!(value instanceof Written)) return value;
    if (value.busy) throw new StepError(`Variable "${name}" uses itself`);
    const { clock } = this;
    const settle = (result) => { value.at = clock.n; if (value.doubtful) clock.doubtful = true; return result; };
    // Nothing at all has changed since it was looked at.
    if (value.uses && value.at === clock.n) return settle(value.result);
    value.busy = true;
    const before = clock.doubtful;
    clock.doubtful = false;
    try {
      // Its own name means the one of the layer below: baseUrl: "{{baseUrl}}/v1".
      const outer = this.parent;
      // Everything else is looked for from the top: a row may replace what is used here.
      const from = this.home || this;
      const look = (other) => (other === name ? (outer ? outer.find(other, this === this.given) : undefined) : from.find(other));
      if (value.uses && [...value.uses].every(([other, was]) => alike(look(other), was))) { value.doubtful = clock.doubtful; return settle(value.result); }
      clock.doubtful = false;
      const uses = new Map();
      const view = Object.assign(Object.create(Variables.prototype), { find: (other) => { const found = look(other); uses.set(other, found); return found; } });
      const result = view.value(value.input);
      if (typeof result === 'string' && result.length > MAX_LENGTH) throw new StepError(`Variable "${name}" is too long`);
      Object.assign(value, { uses, result, doubtful: clock.doubtful });
      if (this.secrets) { if (this.marked.has(name)) this.secrets.add(result); this.secrets.notice(name, result); }
      return settle(result);
    } catch (error) {
      if (error instanceof StepError) throw error;
      throw new StepError(`Variable "${name}": ${error.message}`);
    } finally { value.busy = false; clock.doubtful ||= before; }
  }
  exact(name, below = false) {
    const found = this.search(name, below);
    if (found && this.denied && this.denied.within(found.value)) throw new StepError(this.denied.why(name));
    return found;
  }
  search(name, below) {
    if (!below && this.given && this !== this.given && has(this.given.values, name)) return { value: this.given.own(name) };
    for (let layer = this; layer; layer = layer.parent) if (has(layer.values, name)) { if (layer.meta[name] && layer.meta[name].doubtful) this.clock.doubtful = true; return { value: layer.own(name) }; }
    return null;
  }
  // below: without what the run was given, for a value of its own that builds on it.
  find(name, below = false) {
    const whole = this.exact(name, below);
    if (whole) return whole.value;
    const root = /^[^.[\]]+/.exec(name);
    if (!root || root[0].length === name.length) return undefined;
    const found = this.exact(root[0], below);
    return found && found.value !== undefined ? byPath(typeof found.value === 'string' && looksJson(found.value) ? parsed(found.value) : found.value, name.slice(root[0].length)) : undefined;
  }
  // A known name that looks like this one: a letter off, or with the same last word.
  near(name) {
    const names = new Set();
    for (const top of [this, this.given]) for (let layer = top; layer; layer = layer.parent) for (const key of Object.keys(layer.values)) names.add(key);
    names.delete('sidegate');
    const last = (text) => (/([A-Z][a-z\d]*|[a-z\d]+)$/.exec(text) || [''])[0].toLowerCase();
    const apart = (a, b) => { let row = Array.from({ length: b.length + 1 }, (_, i) => i); for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); row = next; } return row[b.length]; };
    const ranked = [...names].filter((key) => key.length < 60).map((key) => [key, apart(key.toLowerCase(), name.slice(0, 60).toLowerCase())]).sort((a, b) => a[1] - b[1]);
    const [best] = ranked.filter(([key, distance]) => distance <= 2 || (last(key) === last(name) && last(key) !== name.toLowerCase()));
    return best ? best[0] : null;
  }
  // Kept by the nearest layer that keeps values: the test, or a round of its own.
  // doubtful: it came from where an agent can change things. by: a reused test left it.
  set(name, value, { doubtful = false, by = null } = {}) {
    let layer = this;
    while (!layer.keeps && layer.parent && !has(layer.values, name)) layer = layer.parent;
    layer.put(name, value);
    if (doubtful || by) layer.meta[name] = { doubtful, by };
    // Steps that run at the same time tell each other what they save.
    if (layer.echo) layer.echo.set(name, value, { doubtful, by });
  }
  leftBy(name) { for (let layer = this; layer; layer = layer.parent) if (has(layer.values, name)) return layer.meta[name] ? layer.meta[name].by : null; return null; }
  // → [result, whether a doubtful value was part of it]
  trace(work) {
    const { clock } = this;
    const before = clock.doubtful;
    clock.doubtful = false;
    try { return [work(), clock.doubtful]; } finally { clock.doubtful = before; }
  }

  get context() { return { find: (name) => this.find(name), isNumber: (text) => !!this.numbers && this.numbers.has(text) }; }
  // For an address, a header or a key, where a brace without its end is a mistake.
  line(value) {
    if (/\{\{/.test(String(value).replace(/\{\{[^{}]+\}\}/g, ''))) throw new StepError(`"${String(value).slice(0, 100)}" has a {{ without its end`);
    return this.text(value);
  }
  text(value, options = {}) { return render(value, this.context, { strict: true, open: true, ...options }); }
  // Keeps the type when a text is one variable and nothing else.
  value(input) {
    if (typeof input === 'string') {
      const whole = /^\s*\{\{([^{}]+)\}\}\s*$/.exec(input);
      if (!whole) return this.text(input, { json: looksJson(input) });
      const value = evaluate(whole[1], this.context);
      if (value === undefined) this.text(input); // says which one is missing
      return value;
    }
    if (Array.isArray(input)) return input.map((item) => this.value(item));
    if (input && typeof input === 'object') return Object.fromEntries(Object.entries(input).map(([key, item]) => [this.text(key), this.value(item)]));
    return input;
  }
  map(object) { return Object.fromEntries(Object.entries(object || {}).map(([key, value]) => [this.line(key), this.line(String(value))])); }
}

// Credentials in an address, by the name of the parameter.
const IN_ADDRESS = /([?&][\w.-]{0,40}(?:token|api[-_]?key|secret|signature|password|passwd)[\w.-]{0,40}=)[^&#\s"'<>]+/gi;
// Values that may never be written into a result, wherever they show up.
export class Secrets {
  constructor() { this.values = new Set(); }
  add(value) {
    if (value && typeof value === 'object') { for (const item of Object.values(value)) this.add(item); return; }
    const text = value == null ? '' : String(value);
    if (text.length < 4 || (typeof value !== 'string' && text.length < 6)) return;
    // Also as it looks inside JSON, and inside JSON that is a text in other JSON.
    const quoted = (level) => { let out = text; for (let i = 0; i < level; i++) out = JSON.stringify(out).slice(1, -1); return out; };
    for (const form of [text, encodeURIComponent(text), new URLSearchParams({ v: text }).toString().slice(2), quoted(1), quoted(2), quoted(3), Buffer.from(text).toString('base64')]) this.values.add(form);
    this.ordered = null;
  }
  // A value whose name says what it is, or an answer that holds such values.
  notice(name, value, depth = 0) {
    if (isCredentialName(name)) this.add(value);
    else if (value && typeof value === 'object' && depth < 8) for (const [key, item] of Object.entries(value)) this.notice(key, item, depth + 1);
  }
  holds(text) { return this.clean(String(text)) !== String(text); }
  // Is one of them, or a part of the value made of one?
  within(value) { if (value == null) return false; const text = typeof value === 'object' ? JSON.stringify(value) : String(value); for (const secret of this.values) if (secret.length < 8 ? text === secret : text.includes(secret)) return true; return false; }
  clean = (value) => {
    if (typeof value === 'string') {
      this.ordered ||= [...this.values].sort((a, b) => b.length - a.length);
      let out = value;
      for (const secret of this.ordered) if (out.includes(secret)) out = out.replaceAll(secret, MASK);
      return out.includes('=') ? out.replace(IN_ADDRESS, `$1${MASK}`) : out;
    }
    if (typeof value === 'number' && this.values.has(String(value))) return MASK;
    if (Array.isArray(value)) return value.map(this.clean);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [this.clean(key), this.clean(item)]));
    return value;
  };
}

const MAX_BODY = 64 * 1024;
export const shownHeaders = (headers) => redactHeaders(headers || {});
// Cleaned before it is cut: half a secret is still too much.
export function shownBody(text, clean = (value) => value) {
  if (text == null) return { body: null };
  const body = clean(redactBody(text.length > 512 * 1024 ? text.slice(0, 2 * MAX_BODY) : text));
  return body.length > MAX_BODY ? { body: body.slice(0, MAX_BODY), truncated: true } : { body };
}
// A value as it may be shown: fields that hold credentials are masked by name.
export function shownValue(value, name = '') {
  if (value === undefined || value === null || typeof value === 'boolean') return value;
  if (isCredentialName(name)) return MASK;
  if (typeof value === 'object') { try { return JSON.parse(redactBody(JSON.stringify(value))); } catch { return MASK; } }
  if (typeof value !== 'string' || value.length < 12) return value;
  const safe = redactBody(value);
  // Left as it was written when nothing had to be hidden: checks compare that text.
  if (safe !== value && looksJson(value)) { try { if (JSON.stringify(JSON.parse(value)) === safe) return value; } catch { /* not JSON after all */ } }
  return safe;
}
