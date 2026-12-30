// Mocks that do not start from nothing: imported descriptions and packs.
import { h } from '../core/vdom.js';
import * as api from '../core/api.js';
import { plural, t } from '../core/i18n.js';
import { edit, form, mutate, set, state, submit, toast } from '../core/store.js';
import { go, href, loadEndpoints, loadState } from '../core/data.js';
import { button, field, icon, input, loading, method, note, textarea } from '../components/base.js';

export function mockStart(kind) {
  return h('nav', { class: 'tabs', 'aria-label': t('How to start') }, [['mock', t('From scratch')], ['import', t('Import a file')], ['pack', t('Ready-made servers')]].map(([id, label]) => h('a', { key: id, href: href('new', { kind: id }), 'aria-current': id === kind ? 'page' : undefined }, label)));
}
// A file or a pasted text ends up in the same field.
export function fileInput(onread, accept) {
  return h('label', { class: 'btn sm', style: 'position:relative' }, icon('upload', { w: 14 }), t('Choose a file'), h('input', { type: 'file', class: 'sr-only', accept, onchange: async (event) => { const [file] = event.target.files; event.target.value = ''; if (file) onread(await file.text(), file.name); } }));
}
const names = (route) => route.methods.map((name) => `${name} ${route.path}`);
const KINDS = { openapi: 'OpenAPI', postman: 'Postman', har: 'HAR', curl: 'curl' };

export function importScreen() {
  const entry = form('new-import', { text: '', name: '', slug: '', projectName: '', off: [] });
  const { value, errors } = entry;
  const { plan } = entry;
  const read = () => submit(entry, async (v) => { entry.plan = await api.post('/import/preview', { text: v.text }); entry.value.name = entry.plan.name; entry.value.slug = entry.plan.slug; entry.value.off = []; });
  const load = (text) => { entry.plan = null; edit(entry, (f) => { f.text = text; }); read(); };
  const create = async () => {
    let created;
    const routes = plan.routes.flatMap(names).filter((name) => !value.off.includes(name));
    if (!await submit(entry, async (v) => { created = await api.post('/import', { text: v.text, name: v.name, slug: v.slug || undefined, workspaceId: state.workspace, projectName: v.projectName || undefined, routes }); })) return;
    delete state.forms['new-import'];
    await Promise.all([loadEndpoints(), loadState()]);
    toast(created.skipped.length ? t('{n} created. Left out: {list}', { n: plural(created.imported, '{n} route', '{n} routes'), list: created.skipped.map((item) => item.route).join(', ') }) : plural(created.imported, '{n} route created', '{n} routes created'), { kind: 'success', ms: created.skipped.length ? 15_000 : 5000 });
    if (state.route.name === 'new') go('endpoint', { id: created.id, tab: 'behavior' });
  };
  const all = plan ? plan.routes.flatMap(names) : [];
  const flip = (name) => edit(entry, (f) => { f.off = f.off.includes(name) ? f.off.filter((other) => other !== name) : [...f.off, name]; });
  return h('div', { class: 'page narrow' }, h('h1', {}, t('New mock')), mockStart('import'),
    h('form', { class: 'stack', onsubmit: (event) => { event.preventDefault(); if (plan) create(); else read(); } },
      field(t('Paste OpenAPI, Postman, HAR or a curl command'), textarea(value.text, (v) => { entry.plan = null; edit(entry, (f) => { f.text = v; }); }, { mono: true, rows: plan ? 5 : 14, placeholder: 'openapi: 3.0.0\npaths: …' }), { id: 'im-text', error: errors.text }),
      h('div', { class: 'row wrap' }, fileInput(load, '.json,.yaml,.yml,.har,.txt'), !plan && h('button', { type: 'submit', class: 'btn primary', disabled: entry.saving || !value.text.trim() }, entry.saving ? t('Reading…') : t('Continue')), entry.failed && !errors.text && h('span', { class: 'error', role: 'alert' }, entry.failed)),
      plan && [
        plan.warnings.length > 0 && note('warning', h('ul', {}, plan.warnings.map((text, i) => h('li', { key: i }, t(text))))),
        h('div', { class: 'grid2' }, field(t('Name'), input(value.name, (v) => edit(entry, (f) => { f.name = v; }), { mount: (el) => el.focus() }), { id: 'im-name', error: errors.name }), field(t('Address'), input(value.slug, (v) => edit(entry, (f) => { f.slug = v; }), { mono: true }), { id: 'im-slug', error: errors.slug, hint: `${state.baseUrls.local}/${value.slug}` })),
        h('div', { class: 'row wrap' }, h('h2', { class: 'grow' }, t('{kind}: {n}', { kind: KINDS[plan.kind], n: plural(all.length, '{n} route', '{n} routes') })), button(value.off.length ? t('Choose all') : t('Choose none'), () => edit(entry, (f) => { f.off = f.off.length ? [] : all; }), { small: true })),
        h('div', { class: 'card flush', style: 'max-height:420px;overflow:auto' }, plan.routes.flatMap((route) => route.methods.map((verb) => { const name = `${verb} ${route.path}`; return h('label', { key: name, class: 'list-row check' }, h('input', { type: 'checkbox', checked: !value.off.includes(name), onchange: () => flip(name) }), method(verb), h('code', { class: 'grow break' }, route.path), h('span', { class: 'small muted' }, [...new Set(route.scenarios.map((item) => item.status))].join(', '))); }))),
        h('div', { class: 'row' }, h('button', { type: 'submit', class: 'btn primary', disabled: entry.saving || value.off.length === all.length }, entry.saving ? t('Creating…') : t('Create mock')))]));
}

export function packScreen() {
  if (!state.packs) { state.packs = []; api.get('/packs').then((packs) => set({ packs }), () => {}); }
  const add = async (pack) => {
    const done = await mutate(() => api.post(`/packs/${pack.id}`, { workspaceId: state.workspace }), { busy: `pack-${pack.id}` });
    if (!done) return;
    await Promise.all([loadEndpoints(), loadState()]);
    toast(t('Added: {list}', { list: done.created.map((item) => item.name).join(', ') }), { kind: 'success' });
    if (state.route.name === 'new') go('endpoint', { id: done.created.at(-1).id, tab: 'overview' });
  };
  return h('div', { class: 'page narrow' }, h('h1', {}, t('New mock')), mockStart('pack'), !state.packs.length && loading(),
    state.packs.map((pack) => h('section', { key: pack.id, class: 'card row wrap' }, h('div', { class: 'grow' }, h('h2', {}, t(pack.name)), h('p', { class: 'small muted' }, t(pack.description))), button(state.busy[`pack-${pack.id}`] ? t('Adding…') : t('Add'), () => add(pack), { icon: 'plus', disabled: state.busy[`pack-${pack.id}`], 'aria-label': t('Add {name}', { name: t(pack.name) }) }))));
}
