// Variables of a running test, and texts filled in with them. A loop or a reused
// test sees everything around it, and what it saves stays available afterwards.
import { evaluate, render } from '../lib/template.js';
import { byPath } from './checks.js';
import { redactBody, redactHeaders } from '../lib/eventConfig.js';

// JSON, and not a text that begins with a variable.
export const looksJson = (text) => /^\s*(\[|\{(?!\{))/.test(text);
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
export const MASK = '••••••';
export const SENSITIVE_NAME = /(authorization|api[-_]?key|signature|secret|token|password|passwd|cookie)/i;

export class Variables {
  constructor(values = {}, parent = null) { this.values = Object.assign(Object.create(null), values); this.parent = parent; }
  child(values) { return new Variables(values, this); }
  find = (name) => {
    for (let scope = this; scope; scope = scope.parent) if (has(scope.values, name)) return scope.values[name];
    const root = /^[^.[\]]+/.exec(name);
    if (!root || root[0].length === name.length) return undefined;
    const value = this.find(root[0]);
    return value === undefined ? undefined : byPath(typeof value === 'string' && looksJson(value) ? parsed(value) : value, name.slice(root[0].length));
  };
  // Saved values belong to the whole test, except where a loop has the name.
  set(name, value) {
    let scope = this;
    while (scope.parent && !has(scope.values, name)) scope = scope.parent;
    scope.values[name] = value;
  }
  all() { return { ...(this.parent ? this.parent.all() : {}), ...this.values }; }

  get context() { return { find: this.find }; }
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
  map(object) { return Object.fromEntries(Object.entries(object || {}).map(([key, value]) => [this.text(key), this.text(String(value))])); }
}
const parsed = (text) => { try { return JSON.parse(text); } catch { return text; } };

// Values that may never be written into a result, wherever they show up.
export class Secrets {
  constructor(values = []) { this.values = new Set(); for (const value of values) this.add(value); }
  add(value) {
    const text = value == null || typeof value === 'object' ? '' : String(value);
    if (text.length < 4) return;
    // Also as it looks inside JSON, and inside JSON that is a text in other JSON.
    const quoted = (level) => { let out = text; for (let i = 0; i < level; i++) out = JSON.stringify(out).slice(1, -1); return out; };
    for (const form of [text, encodeURIComponent(text), new URLSearchParams({ v: text }).toString().slice(2), quoted(1), quoted(2), quoted(3), Buffer.from(text).toString('base64')]) this.values.add(form);
    this.ordered = null;
  }
  clean = (value) => {
    if (typeof value === 'string') {
      this.ordered ||= [...this.values].sort((a, b) => b.length - a.length);
      let out = value;
      for (const secret of this.ordered) if (out.includes(secret)) out = out.replaceAll(secret, MASK);
      return out;
    }
    if (typeof value === 'number' && this.values.has(String(value))) return MASK;
    if (Array.isArray(value)) return value.map(this.clean);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [this.clean(key), this.clean(item)]));
    return value;
  };
}

const MAX_BODY = 64 * 1024;
export const shownHeaders = (headers) => redactHeaders(headers || {});
export function shownBody(text) {
  if (text == null) return { body: null };
  const body = redactBody(text.length > 512 * 1024 ? text.slice(0, MAX_BODY) : text);
  return body.length > MAX_BODY ? { body: body.slice(0, MAX_BODY), truncated: true } : { body };
}
