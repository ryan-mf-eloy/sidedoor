// Menus of actions.
import { h, render } from '../core/vdom.js';
import { closePopup, isPopupOf, openPopup } from '../core/popup.js';
import { icon } from './icons.js';
import { button } from './controls.js';
import { forgetTyped, isTyping, typeahead } from './select.js';

// Also for things that are not buttons of a menu, such as a value in a tree.
// tiles: as a grid of signs with a word each; what they explain is shown when asked for,
// and below the word where nothing can be pointed at.
export function openMenu(anchor, items, { tiles = false } = {}) {
  forgetTyped();
  const panel = document.createElement('div');
  panel.setAttribute('role', 'menu');
  panel.setAttribute('aria-label', anchor.getAttribute('aria-label') || anchor.textContent);
  const entries = () => [...panel.querySelectorAll('[role^=menuitem]')];
  panel.addEventListener('keydown', (event) => {
    const all = entries();
    const at = all.indexOf(document.activeElement);
    const across = tiles ? getComputedStyle(panel).gridTemplateColumns.split(' ').length : 1;
    const to = { ArrowDown: at + across, ArrowUp: at - across, Home: 0, End: -1, ...(tiles ? { ArrowRight: at + 1, ArrowLeft: at - 1 } : {}) }[event.key];
    if (to !== undefined) all.at(to % all.length).focus();
    else if (isTyping(event)) { const next = typeahead(event.key, all.map((el) => el.textContent.trim()), at); if (next >= 0) all[next].focus(); }
    else { if (event.key === 'Tab') closePopup(true); return; }
    event.preventDefault();
    event.stopPropagation();
  });
  render(items.map((item, i) => (!item ? h('hr', { key: `hr${i}` }) : h(item.href ? 'a' : 'button', {
    key: item.label, type: item.href ? undefined : 'button', href: item.href, class: `popup-item ${item.danger ? 'danger' : ''}`, title: tiles ? item.hint : undefined,
    role: item.checked === undefined ? 'menuitem' : 'menuitemradio', 'aria-checked': item.checked === undefined ? undefined : String(item.checked),
    // Closed first: a dialog that opens now gives the focus back to the button.
    onclick: () => { closePopup(true); if (item.run) item.run(); },
  }, item.icon && icon(item.icon), item.node, h('span', { class: 'grow' }, item.label, item.hint && h('span', { class: 'hint' }, item.hint)), item.checked && icon('check')))), panel);
  // Items that explain themselves take two lines each.
  if (tiles) panel.classList.add('tiles');
  openPopup(anchor, panel, { align: tiles ? 'start' : 'end', maxHeight: items.some((item) => item && item.hint) ? 580 : 420 });
  entries()[0].focus();
}

// items: { label, hint, icon, run | href, danger, checked } or null for a separator.
// trigger(props) builds the button.
export function menu(trigger, items) {
  return trigger({
    'aria-haspopup': 'menu', 'aria-expanded': 'false',
    onclick: (event) => { if (isPopupOf(event.currentTarget)) closePopup(); else openMenu(event.currentTarget, items); },
  });
}
export const moreMenu = (label, items, { small = false } = {}) => menu(({ onclick, ...props }) => button('', onclick, { ...props, small, icon: 'kebab', label }), items);
