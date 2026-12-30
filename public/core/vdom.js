// A small keyed renderer. Screens are plain functions that describe the page;
// patch() changes only the nodes that differ, so focus, caret, selection and
// scroll survive live updates without any special handling.
//
// Props: onX handlers, `html` for markup built by our own escaping helpers,
// `mount(el)` / `unmount(el)` for nodes that need real DOM work, `key` for lists.

const SVG = 'http://www.w3.org/2000/svg';
const EMPTY = {};

export function h(tag, props, ...children) {
  return { tag, props: props || EMPTY, key: props ? props.key : undefined, children: flatten(children, []) };
}

// Skips building and comparing a subtree while its inputs are the same.
export function memo(key, deps, build) { return { memo: true, key, deps, build }; }

function flatten(items, out) {
  for (const item of items) {
    if (item == null || item === false || item === true) continue;
    if (Array.isArray(item)) flatten(item, out);
    else out.push(typeof item === 'object' ? item : { text: String(item) });
  }
  return out;
}

const same = (a, b) => a.key === b.key && a.tag === b.tag && !!a.memo === !!b.memo && (a.text === undefined) === (b.text === undefined);
const depsEqual = (a, b) => a.length === b.length && a.every((value, i) => Object.is(value, b[i]));

// Handlers see the state of the last paint. Someone who types and presses Enter
// within one frame must not submit what was there before, so what is pending is
// painted first. Not before input events: the field is then ahead of the state.
let settle = () => {};
export function beforeAction(fn) { settle = fn; }

function dispatch(event) {
  if (event.type === 'submit' || event.type === 'keydown' || (event.type === 'click' && !/^(INPUT|SELECT|LABEL)$/.test(event.target.tagName))) settle();
  const handler = this._handlers && this._handlers[event.type];
  if (handler) handler(event);
}

// "1." on its way to "1.5" is stored as 1, and must not be written back as that.
const typing = (el, next) => el.inputMode === 'decimal' && el === document.activeElement && el.value !== '' && next !== '' && Number(el.value) === Number(next);

function setProp(el, name, value, before) {
  if (name === 'key' || name === 'mount' || name === 'unmount') return;
  if (name.startsWith('on')) {
    const type = name.slice(2).toLowerCase();
    if (!el._handlers) el._handlers = {};
    if (value && !el._handlers[type]) el.addEventListener(type, dispatch);
    if (!value && el._handlers[type]) el.removeEventListener(type, dispatch);
    el._handlers[type] = value || null;
    return;
  }
  if (name === 'html') { if (value !== before) el.innerHTML = value == null ? '' : value; return; }
  // Compared with the live value, not the last one: the user may have typed.
  if (name === 'value') { const next = value == null ? '' : String(value); if (el.value !== next && !typing(el, next)) el.value = next; return; }
  if (name === 'checked') { el.checked = !!value; return; }
  if (value === before) return;
  if (value == null || value === false) el.removeAttribute(name);
  else el.setAttribute(name, value === true ? '' : String(value));
}

function create(node, svg) {
  if (node.text !== undefined) return (node.el = document.createTextNode(node.text));
  if (node.memo) { node.built = node.build(); return (node.el = create(node.built, svg)); }
  const inSvg = svg || node.tag === 'svg';
  const el = inSvg ? document.createElementNS(SVG, node.tag) : document.createElement(node.tag);
  node.el = el;
  for (const name of Object.keys(node.props)) if (name !== 'value') setProp(el, name, node.props[name]);
  for (const child of node.children) el.appendChild(create(child, inSvg));
  // After the children: a select has no matching option before that.
  if ('value' in node.props) setProp(el, 'value', node.props.value);
  if (node.props.mount) mounts.push(() => node.props.mount(el));
  return el;
}

function destroy(node) {
  if (node.memo) return destroy(node.built);
  if (!node.tag) return;
  for (const child of node.children) destroy(child);
  if (node.props.unmount) node.props.unmount(node.el);
}

function patchNode(old, next, svg) {
  if (next.text !== undefined) {
    next.el = old.el;
    if (old.text !== next.text) old.el.data = next.text;
    return;
  }
  if (next.memo) {
    if (depsEqual(old.deps, next.deps)) { next.built = old.built; next.el = old.el; return; }
    next.built = next.build();
    if (same(old.built, next.built)) { patchNode(old.built, next.built, svg); next.el = next.built.el; return; }
    const el = create(next.built, svg);
    old.el.replaceWith(el);
    destroy(old.built);
    next.el = el;
    return;
  }
  const el = next.el = old.el;
  const inSvg = svg || next.tag === 'svg';
  for (const name of Object.keys(old.props)) if (!(name in next.props)) setProp(el, name, null, old.props[name]);
  for (const name of Object.keys(next.props)) if (name !== 'value') setProp(el, name, next.props[name], old.props[name]);
  if (!('html' in next.props)) patchChildren(el, old.children, next.children, inSvg);
  if ('value' in next.props) setProp(el, 'value', next.props.value);
}

function patchChildren(parent, old, next, svg) {
  const byKey = new Map();
  const loose = [];
  for (const node of old) if (node.key !== undefined) byKey.set(node.key, node); else loose.push(node);
  let cursor = 0;
  const reused = new Set();
  for (const node of next) {
    let match = null;
    if (node.key !== undefined) match = byKey.get(node.key) || null;
    else if (cursor < loose.length) match = loose[cursor++];
    if (match && !reused.has(match) && same(match, node)) { reused.add(match); patchNode(match, node, svg); }
    else create(node, svg);
  }
  for (const node of old) if (!reused.has(node)) { destroy(node); node.el.remove(); }
  // Move only what is out of place: moving a node drops its focus.
  let at = parent.firstChild;
  for (const node of next) {
    if (node.el === at) at = at.nextSibling;
    else parent.insertBefore(node.el, at);
  }
}

let mounts = [];
const roots = new WeakMap();

// Building happens before anything is removed, so a screen that throws leaves
// the previous page in place for the caller to report on.
export function render(tree, container) {
  const next = flatten([tree], []);
  mounts = [];
  patchChildren(container, roots.get(container) || [], next, false);
  roots.set(container, next);
  const pending = mounts;
  mounts = [];
  for (const run of pending) run();
}
