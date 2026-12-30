// Autocomplete for template variables in plain inputs and code editors. It works
// on the field itself, because it follows its caret.
import { h } from '../core/vdom.js';
import { activeTemplateAt, contextualTemplateSuggestions, insertTemplateSuggestion } from '../template-assist.js';
import { locale, t } from '../core/i18n.js';
import { caretRect } from '../core/caret.js';
import { closePopup } from '../core/popup.js';
import { listKeys, listOf, openList } from './select.js';

const variable = ({ suggestion }) => [h('code', { class: 'template-token' }, suggestion.token), h('span', { class: 'template-about' }, t(suggestion.description || suggestion.label || ''))];
// Each group once, in the order in which its first variable comes.
function grouped(suggestions) {
  const groups = new Map();
  for (const suggestion of suggestions) {
    const group = t(suggestion.group || 'Variables');
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push({ id: suggestion.token, label: suggestion.token, group, suggestion });
  }
  return [...groups.values()].flat();
}

function dynamicHint(suggestions) {
  const kinds = [...new Set(suggestions.map((suggestion) => suggestion.dynamicKind).filter(Boolean))];
  if (!kinds.length) return null;
  const names = new Intl.ListFormat(locale, { type: 'disjunction' }).format(kinds);
  return h('div', { class: 'popup-foot' }, h('strong', {}, `${t('Tip')} · `), t('Type after the final dot to use any {names} that is not listed.', { names }));
}

// `suggestions` come from the server, so nothing is offered that it does not know.
// `inline` opens at the caret; `trigger` is a button that opens it too.
export function attachTemplateAssist(control, suggestions, { anchor = control, inline = false, trigger = null } = {}) {
  if (!suggestions || !suggestions.length) return;
  let typing = false; // opened by what was typed, so it closes when that is gone
  let query = '';

  const apply = (_id, { suggestion }) => {
    const next = insertTemplateSuggestion(control.value, control.selectionStart, control.selectionEnd, suggestion);
    control.value = next.value;
    control.setSelectionRange(next.selectionStart, next.selectionEnd);
    control.dispatchEvent(new Event('input', { bubbles: true }));
    closePopup();
    control.focus({ preventScroll: true });
  };
  const help = () => (!typing ? t('Choose a value to insert') : inline ? t('Enter to use it, arrows to choose, Esc to close') : `{{${query}`);
  const show = (byTyping, text = '') => {
    typing = byTyping;
    query = text;
    const matches = grouped(contextualTemplateSuggestions(suggestions, query));
    const list = listOf(control) || openList(control, {
      label: t('Variables'), className: 'template-list', body: variable, onpick: apply, maxHeight: inline ? 260 : 330, owners: [anchor, trigger].filter(Boolean),
      ...(inline ? { width: 360, rect: () => caretRect(control) } : { width: anchor.getBoundingClientRect().width, rect: () => anchor.getBoundingClientRect() }),
      head: () => h('div', { class: 'popup-head' }, h('div', { class: 'grow' }, h('strong', {}, t('Variables')), h('div', {}, help())), !inline && h('kbd', {}, 'Ctrl Space')),
      foot: () => [!listOf(control) || listOf(control).options.length ? null : h('div', { class: 'popup-foot' }, t('No matching variable')), dynamicHint(suggestions)],
    });
    list.show(matches, matches.length ? 0 : -1);
  };
  const follow = () => {
    const active = activeTemplateAt(control.value, control.selectionStart);
    if (active) show(true, active.query); else if (typing && listOf(control)) closePopup();
  };

  control.addEventListener('input', follow);
  if (inline) {
    control.addEventListener('focus', follow);
    control.addEventListener('click', follow);
    control.addEventListener('keyup', (event) => {
      const moved = /^(Arrow|Home|End|Page)/.test(event.key) && !(listOf(control) && /^Arrow(Up|Down)$/.test(event.key));
      if (moved) follow();
    });
  }
  control.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.code === 'Space') { event.preventDefault(); show(false); return; }
    const list = listOf(control);
    if (!list || !list.options.length) return;
    if (event.key === 'Tab') { event.preventDefault(); list.pick(); }
    else if (['ArrowUp', 'ArrowDown', 'Enter'].includes(event.key)) listKeys(event, list);
  });
  control.addEventListener('blur', () => { if (listOf(control)) closePopup(); });
  if (trigger) {
    trigger.addEventListener('mousedown', (event) => event.preventDefault());
    trigger.addEventListener('click', (event) => { event.stopPropagation(); if (listOf(control)) closePopup(); else { control.focus({ preventScroll: true }); show(false); } });
  }
}
