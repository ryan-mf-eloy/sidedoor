// JSON as a tree that folds. A click on a name copies its path, or offers more.
import { h } from '../core/vdom.js';
import { number, t } from '../core/i18n.js';
import { copyText, toast, update } from '../core/store.js';
import { parseTree, pathOf } from '../core/json-tree.js';
import { reader } from './code.js';
import { icon } from './icons.js';

// Large bodies are read once and shown folded; nodes open as they are needed.
const TREE_LIMIT = 4_000_000;
const seen = new Map(); // by id, so that two trees on one page keep what is open
function viewOf(text, id) {
  if (!text || text.length > TREE_LIMIT || !/^\s*[[{]/.test(text)) return null;
  let view = seen.get(id);
  if (!view || view.text !== text) { view = { text, tree: parseTree(text), open: new Map(), more: new Map() }; seen.delete(id); seen.set(id, view); if (seen.size > 6) seen.delete(seen.keys().next().value); }
  return view.tree ? view : null;
}
export const hasTree = (text, id) => !!viewOf(text, id);
const TOKEN_KIND = (text) => (text[0] === '"' ? 'string' : /^[-\d]/.test(text) ? 'number' : 'word');
// onpick(path, event) decides what a click on a name does; copying it otherwise.
export function treeView(text, id, { onpick, hint = t('Copy path'), left = null, short = false } = {}) {
  const { tree: root, open, more } = viewOf(text, id);
  const copy = (path) => copyText(path, 'path').then(() => toast(t('Copied: {text}', { text: path })));
  const branch = (node, steps, depth) => {
    const limit = more.get(node) || 100;
    return h('ul', {}, node.items.slice(0, limit).map((item, i) => line(item, i, [...steps, item.key === null ? i : item.key], depth, node.kind)),
      node.items.length > limit && h('li', {}, h('button', { type: 'button', class: 'link', onclick: () => { more.set(node, limit + 500); update(); } }, t('Show more ({n} left)', { n: number(node.items.length - limit) }))));
  };
  const line = ({ key, node }, i, steps, depth) => {
    const name = h('button', { type: 'button', class: 'key', title: hint, onclick: (event) => (onpick || copy)(pathOf(steps), event) }, key === null ? String(i) : key);
    if (!node.items) return h('li', { key: i }, h('span', { class: 'fold' }), name, h('span', { class: TOKEN_KIND(node.text) }, node.text.length > 2000 ? `${node.text.slice(0, 2000)}…` : node.text));
    const isOpen = open.has(node) ? open.get(node) : depth < 2 && node.items.length <= 100;
    const [left, right] = node.kind === '{' ? ['{', '}'] : ['[', ']'];
    return h('li', { key: i }, node.items.length ? h('button', { type: 'button', class: 'fold', 'aria-expanded': String(isOpen), 'aria-label': isOpen ? t('Fold {name}', { name: key || i }) : t('Unfold {name}', { name: key || i }), onclick: () => { open.set(node, !isOpen); update(); } }, icon(isOpen ? 'down' : 'chevRight', { w: 12 })) : h('span', { class: 'fold' }), name,
      h('span', { class: 'muted' }, node.items.length ? `${left}${isOpen ? '' : `…${right}`} ${number(node.items.length)}` : `${left}${right}`), isOpen && node.items.length > 0 && branch(node, steps, depth + 1));
  };
  return reader(h('div', { class: `tree ${short ? 'short' : ''}`, tabindex: '0', role: 'group', 'aria-label': t('Tree') }, branch(root, [], 0)), { id: `tree-${id}`, left, copy: text, long: text.length > 900 });
}
