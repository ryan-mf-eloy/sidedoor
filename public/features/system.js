// The System group: public access, agents and settings.
import { h } from '../core/vdom.js';
import * as api from '../core/api.js';
import { bytes, date, number, plural, relative, stamp, t } from '../core/i18n.js';
import { setTheme, theme } from '../core/theme.js';
import { closeDialog, edit, form, mutate, openDialog, set, state, submit, update } from '../core/store.js';
import { go, href, refreshLists, loadAccess, loadAgents, loadApprovals, loadStorage } from '../core/data.js';
import { badge, button, check, clientLogo, code, confirm, copyButton, dialogView, empty, field, input, linkButton, loading, moreMenu, note, saveBar, segmented, select, textarea, toggle, urlBox } from '../components/base.js';
import { retentionFields } from './endpoint.js';
import { flow } from '../components/flow.js';
import { fileInput } from './import.js';
import { numeric } from '../core/drafts.js';

// ---------------- public access ----------------
const unprotected = (endpoints) => endpoints.filter((item) => !item.config.auth.enabled && !item.config.hmac.enabled);
// The CLI's own words are kept, after what they mean and what to do.
export function explainFunnelError(message) {
  const text = String(message || '');
  if (!text) return null;
  const other = /^(Cloudflare Tunnel|ngrok) (is not installed|.*)/s.exec(text);
  if (other && other[2] === 'is not installed' || other && /is not installed/.test(text)) return { step: 'other', title: t('{name} is not installed', { name: other[1] }), fix: other[1] === 'ngrok' ? t('Install it from ngrok.com/download, then try again.') : t('Install the program cloudflared, then try again.') };
  if (other && /authtoken|ERR_NGROK_4018/i.test(text)) return { step: 'other', title: t('ngrok needs your account'), fix: t('Copy the token from the ngrok dashboard and run the command below with it.'), command: 'ngrok config add-authtoken <TOKEN>' };
  if (other) return { step: 'other', title: t('{name} reported a problem', { name: other[1] }), fix: '' };
  if (/ENOENT|not found/i.test(text)) return { step: 'install', title: t('Tailscale is not installed'), fix: t('Install it from tailscale.com/download, then check again.') };
  if (/logged out|needs? login|not logged|stopped|is Tailscale running|connect to local/i.test(text)) return { step: 'connect', title: t('Tailscale is not connected'), fix: t('Open Tailscale and sign in, or run the command below.'), command: 'tailscale up' };
  if (/funnel.*(not (enabled|available|allowed)|denied|policy)|nodeAttrs|https/i.test(text)) return { step: 'allow', title: t('Funnel is not allowed in your Tailscale network'), fix: t('Turn it on for your network. The command below shows the link.'), command: 'tailscale funnel status' };
  return { step: 'other', title: t('Tailscale reported a problem'), fix: '' };
}
// Addresses inside a sentence, as links.
const linked = (text) => String(text || '').split(/((?:tailscale|ngrok)\.com\/download)/).map((part, i) => (i % 2 ? h('a', { key: i, class: 'link', href: `https://${part}`, target: '_blank', rel: 'noreferrer' }, part) : part));
// null means that Tailscale did not say.
function checklist({ installed, connected, https, funnel }) {
  const items = [
    ['installed', installed, t('Tailscale is installed'), t('Tailscale is not installed'), t('Install it from tailscale.com/download, then check again.')], ['connected', connected, t('Tailscale is connected'), t('Tailscale is not connected'), t('Open Tailscale and sign in, or run the command below.'), 'tailscale up'],
    ['https', https, t('HTTPS certificates are on in your network'), t('HTTPS certificates are off in your network'), t('Turn them on in the DNS page of the Tailscale admin console.')], ['funnel', funnel, t('Funnel is allowed in your network'), t('Funnel is not allowed in your network'), t('Turn it on for your network. The command below shows the link.'), 'tailscale funnel status'],
  ];
  const next = items.find(([, ok]) => ok === false);
  if (!next && items.every(([, ok]) => ok)) return null;
  return h('section', { class: 'card stack' }, h('h2', {}, t('Before turning it on')), h('ul', { class: 'stack tight' }, items.map(([id, ok, label, missing, fix, command]) => h('li', { key: id, class: 'row top check-item' }, badge(ok ? '✓' : ok === false ? '✕' : '?', ok ? 'success' : ok === false ? 'danger' : ''), h('div', { class: 'grow stack tight' }, h('span', {}, ok === false ? missing : label, h('span', { class: 'sr-only' }, ` (${ok ? t('yes') : ok === false ? t('no') : t('not known')})`)), next && next[0] === id && [h('span', { class: 'small muted' }, linked(fix)), command && h('div', { class: 'row' }, h('code', { class: 'grow' }, command), copyButton(command, `fix-${id}`))])))));
}
const randomToken = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, '-').replace(/\//g, '_');
function protectAll(open) {
  confirm({
    title: plural(open.length, 'Require a token on {n} endpoint?', 'Require a token on {n} endpoints?'), action: t('Require tokens'),
    text: t('Each one gets its own random token, which callers must send as “Authorization: Bearer”.'), details: note('warning', t('Providers that cannot send a token, such as Stripe or GitHub, will be refused. For those, verify their signature instead.')),
    run: async () => {
      const made = [], failed = [];
      for (const item of open) {
        const token = randomToken();
        try { await api.patch(`/endpoints/${item.id}`, { auth: { ...item.config.auth, enabled: true, method: 'bearer', token } }); made.push({ ...item, token }); } catch (error) { failed.push(`${item.name}: ${t(error.message)}`); }
      }
      await loadAccess().catch(() => {});
      refreshLists();
      openDialog({ render: (id) => dialogView({ id, title: t('The new tokens'), body: [failed.length > 0 && note('danger', h('div', { class: 'strong' }, t('Not protected')), h('ul', {}, failed.map((text) => h('li', { key: text }, text)))),
        made.length > 0 && [note('warning', t('Copy them now to whoever calls these endpoints. Later you can see each one in the settings of its endpoint.')), h('div', { class: 'card inset flush' }, made.map((item) => h('div', { key: item.id, class: 'list-row' }, h('div', { class: 'grow' }, h('div', { class: 'strong break' }, item.name), h('code', { class: 'small break' }, item.token)), copyButton(item.token, `tk-${item.id}`)))), h('div', {}, copyButton(made.map((item) => `${item.name}\t/${item.slug}\t${item.token}`).join('\n'), 'tk-all', { label: t('Copy all'), small: false, kind: 'primary' }))]] }) });
    },
  });
}
const TUNNELS = { tailscale: ['Tailscale Funnel', 'The address stays the same. Needs a Tailscale account.'], cloudflare: ['Cloudflare Tunnel', 'No account. The address changes each time.'], ngrok: ['ngrok', 'Needs an ngrok account.'] };
export function accessScreen() {
  const { access } = state;
  if (!access) return loading();
  const funnel = access.state || {};
  const on = !!funnel.active;
  const problem = explainFunnelError(funnel.last_error);
  const open = unprotected(access.endpoints);
  // Without Tailscale, the way that needs no account comes first.
  const provider = state.busy.tunnel || funnel.provider || (access.setup && access.setup.installed === false ? 'cloudflare' : 'tailscale');
  const act = (path, done, body) => mutate(async () => { await api.post(path, body); await loadAccess(); if (state.funnel.last_error && done) throw new Error(explainFunnelError(state.funnel.last_error).title); }, { busy: 'funnel', done });
  const enable = () => confirm({
    title: t('Publish on the internet?'), action: plural(access.endpoints.length, 'Publish {n} address', 'Publish {n} addresses'), danger: open.length > 0,
    text: t('Anyone who knows an address will be able to call it. This window and its data stay private.'),
    details: open.length ? h('div', { class: 'stack tight' }, note('warning', plural(open.length, '{n} endpoint accepts anyone:', '{n} endpoints accept anyone:')), h('ul', { class: 'card inset flush', style: 'max-height:220px;overflow:auto' }, open.map((item) => h('li', { key: item.id, class: 'list-row' }, h('span', { class: 'grow break' }, item.name), h('a', { class: 'link', href: `#/w/${encodeURIComponent(item.workspaceId)}/endpoints/${encodeURIComponent(item.id)}/settings`, onclick: () => { state.dialogs = []; } }, t('Protect')))))) : note('success', t('All of them require authentication or a signature.')),
    run: () => act('/funnel/enable', t('Public access is on'), { provider }),
  });
  // null: not known, for example with an older server.
  const known = (id) => (id === 'tailscale' ? (access.setup ? access.setup.installed : null) : (access.installed || {})[id]) ?? null;
  const checks = provider === 'tailscale' && access.setup && !on ? checklist(access.setup) : null;
  return h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', {}, t('Public access')), h('p', { class: 'muted' }, t('Lets providers on the internet reach your endpoints on this computer.'))), button(t('Check again'), () => act('/funnel/refresh'), { disabled: state.busy.funnel }),
      on && button(state.busy.funnel ? t('Working…') : t('Turn off'), () => act('/funnel/disable', t('Public access is off')), { kind: 'danger', disabled: state.busy.funnel })),
    h('section', { class: 'card stack' }, h('div', { class: 'row' }, h('span', { class: `dot ${on ? 'success' : ''}` }), h('h2', { class: 'grow' }, on ? t('On since {time}', { time: relative(funnel.since) }) : t('Off: only this computer reaches your endpoints'))),
      flow([{ icon: 'globe', title: t('A service on the internet'), text: t('Stripe, GitHub, a colleague…') }, { icon: 'lock', off: !on, title: on ? t('Comes through a tunnel') : t('Cannot come through yet'), text: (TUNNELS[provider] || [provider])[0] }, { icon: 'inbox', title: t('Your endpoints'), text: String(access.baseUrls.local).replace(/^https?:\/\//, '') }]),
      on && funnel.base_url && urlBox(access.baseUrls.publicBase || funnel.base_url, 'base-public', t('Public')),
      on && open.length > 0 && note('warning', plural(open.length, '{n} endpoint accepts anyone.', '{n} endpoints accept anyone.')), h('p', { class: 'small muted' }, t('This window and its data are never published.'))),
    !on && (access.providers || []).length > 1 && h('section', { class: 'stack tight' }, h('h2', {}, t('1. Choose a tunnel')), h('div', { class: 'grid2', role: 'radiogroup', 'aria-label': t('Tunnel') }, access.providers.map((id) => { const [name, text] = TUNNELS[id] || [id, '']; return h('button', { key: id, type: 'button', role: 'radio', 'aria-checked': String(id === provider), class: 'choice', onclick: () => { state.busy.tunnel = id; update(); } }, h('span', {}, h('span', { class: 'strong' }, name), h('br', {}), h('span', { class: 'small muted' }, t(text)), known(id) !== null && [h('br', {}), badge(known(id) ? t('Found here') : t('Not installed'), known(id) ? 'success' : 'warning')])); }))),
    !on && provider !== 'tailscale' && known(provider) === false && note('warning', h('div', { class: 'strong' }, t('{name} is not installed on this computer', { name: TUNNELS[provider][0] })), linked(provider === 'ngrok' ? t('Install it from ngrok.com/download, then check again.') : t('Install the program cloudflared, then check again.')), provider === 'cloudflare' && h('div', { class: 'row', style: 'margin-top:6px' }, h('a', { class: 'link', href: 'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/', target: '_blank', rel: 'noreferrer' }, t('How to install it')))),
    checks,
    !on && h('section', { class: 'card row wrap' }, h('div', { class: 'grow' }, h('h2', {}, t('2. Turn it on')), h('p', { class: 'small muted' }, !access.endpoints.length ? t('Create an endpoint first.') : known(provider) === false ? t('Install the tunnel first, then check again.') : t('You see what becomes reachable first, and confirm it.'))), known(provider) === false && button(t('Check again'), () => act('/funnel/refresh'), { disabled: state.busy.funnel }), button(state.busy.funnel ? t('Working…') : t('Turn on…'), enable, { kind: 'primary', disabled: state.busy.funnel || !access.endpoints.length || known(provider) === false })),
    access.endpoints.some((item) => item.type === 'inspector') && h('section', { class: 'card stack' }, h('h2', {}, on ? t('Now, at the provider') : t('3. Then, at the provider')), h('ol', { class: 'steps' },
      h('li', {}, h('div', { class: 'grow' }, t('Copy the public address of your webhook.'), on && h('div', { class: 'card inset flush', style: 'margin-top:8px' }, access.endpoints.filter((item) => item.type === 'inspector' && item.urls.public).map((item) => h('div', { key: item.id, class: 'list-row' }, h('span', { class: 'strong' }, item.name), h('code', { class: 'grow break small' }, item.urls.public), copyButton(item.urls.public, `pub-${item.id}`)))))),
      h('li', {}, h('div', {}, t('Paste it in the webhook page of the provider, for example in the Stripe dashboard.'))),
      h('li', {}, h('div', {}, t('Copy the signing secret the provider shows, and save it in the settings of the webhook here.'))))),
    problem && !on && (provider === 'tailscale' || problem.step === 'other') && (problem.step === 'other' || !checks) && h('section', { class: 'card stack' }, note('danger', h('div', { class: 'strong' }, problem.title), linked(problem.fix)), problem.command && h('div', { class: 'row' }, h('code', { class: 'grow' }, problem.command), copyButton(problem.command, 'fix')),
      h('details', {}, h('summary', { class: 'small' }, t('Original message')), h('pre', { class: 'code short' }, funnel.last_error))),
    h('section', { class: 'stack tight' }, h('div', { class: 'row wrap' }, h('h2', { class: 'grow' }, on ? t('What is reachable') : t('What would be reachable')), open.length > 0 && button(t('Require authentication on all'), () => protectAll(open), { small: true, icon: 'shield' })), access.endpoints.length ? h('div', { class: 'card flush' }, access.endpoints.map((item) => h('a', { key: item.id, class: 'list-row', href: `#/w/${encodeURIComponent(item.workspaceId)}/endpoints/${encodeURIComponent(item.id)}/settings` }, h('span', { class: 'grow ellipsis' }, item.name), h('code', { class: 'muted small ellipsis', style: 'max-width:40%' }, `/${item.slug}`), item.config.auth.enabled || item.config.hmac.enabled ? badge(t('Protected'), 'success') : badge(t('Open to anyone'), 'warning')))) : h('div', { class: 'card' }, empty(t('No endpoints yet')))),
    access.history && access.history.length > 0 && h('details', {}, h('summary', {}, t('History')), h('div', { class: 'card flush', style: 'margin-top:8px' }, access.history.map((item) => h('div', { key: item.id, class: 'list-row' }, h('span', { class: 'grow' }, t(item.label)), h('span', { class: 'muted small' }, stamp(item.at)))))));
}

// ---------------- agents ----------------
const LEVELS = () => [['allow', t('Allow')], ['ask', t('Ask me')], ['deny', t('Off')]];
const AGENT_STATES = { active: ['Active', 'success'], pending: ['Waiting for you', 'warning'], expired: ['Expired', ''], revoked: ['Revoked', ''] };
const clientName = (id) => { const found = state.agentOptions && state.agentOptions.clients.find((item) => item.id === id); return found ? t(found.name) : id; };
const presetName = (id) => { const found = state.agentOptions && state.agentOptions.presets.find((item) => item.id === id); return found ? t(found.name) : t('Custom'); };

export function agentsScreen() {
  const { agents, approvals, agentOptions } = state;
  const { tab } = state.route.params;
  if (!agents) return loading();
  if (agents.unavailable || !agentOptions) return h('div', { class: 'page' }, h('h1', {}, t('AI agents')), h('div', { class: 'card' }, empty(t('This version of Sidegate has no agent support'), t('Update Sidegate to connect Claude, Cursor, Codex and other agents.'))));
  if (tab === 'connect') return h('div', { class: 'page narrow' }, connectWizard());
  const tabs = [['list', t('Agents')], ['approvals', t('Approvals'), approvals.length], ['activity', t('Activity')]];
  return h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', {}, t('AI agents')), h('p', { class: 'muted' }, t('Let agents build mocks, read traffic and run tests here, within the limits you set.'))),
      agents.agents.length > 0 && (agents.stopped ? button(t('Let agents work again'), () => mutate(async () => { await api.post('/agents/stop', { stopped: false }); await loadAgents(); }), { icon: 'play' }) : button(t('Pause agents'), () => mutate(async () => { await api.post('/agents/stop', { stopped: true }); await Promise.all([loadAgents(), loadApprovals()]); }), { kind: 'danger', icon: 'stop' })),
      linkButton(t('Connect an agent'), href('agents', { tab: 'connect' }), { kind: 'primary', icon: 'plus' })),
    agents.stopped && note('warning', t('Agents are stopped. Every call is refused until you let them work again.')),
    h('nav', { class: 'tabs', 'aria-label': t('AI agents') }, tabs.map(([id, label, count]) => h('a', { key: id, href: href('agents', { tab: id }), 'aria-current': id === tab ? 'page' : undefined }, label, count > 0 && badge(number(count), 'danger')))),
    tab === 'approvals' ? approvalList() : tab === 'activity' ? auditList() : tab === 'list' ? agentList() : empty(t('This page does not exist')));
}
const ASKS = () => [
  t('Create a mock of our payments API from its OpenAPI file, with an error for each status it documents.'), t('Send a Stripe payment_intent.succeeded to my webhook, and tell me why my app answered 500.'), t('Write end-to-end tests for the checkout, run them, and tell me what is wrong.'),
];
function agentList() {
  const { agents } = state.agents;
  if (!agents.length) return h('section', { class: 'card stack way-empty' }, h('div', {}, h('h2', {}, t('Let your AI assistant work here')), h('p', { class: 'muted' }, t('Connect Claude, Cursor, Codex, Gemini or any other MCP client, and ask for what you need in your own words. You decide what each one may do.'))),
    flow([{ icon: 'chat', title: t('You ask your assistant') }, { icon: 'mcp', title: t('It works here for you') }, { icon: 'shield', title: t('What is risky waits for your yes') }], { plain: true }),
    h('div', { class: 'stack tight' }, h('h3', {}, t('For example')), h('ul', { class: 'asks' }, ASKS().map((text) => h('li', { key: text, class: 'row' }, h('span', { class: 'grow' }, `“${text}”`), copyButton(text, `ask-${text.slice(0, 12)}`))))),
    h('div', {}, linkButton(t('Connect an agent'), href('agents', { tab: 'connect' }), { kind: 'primary', icon: 'plus' })));
  return h('div', { class: 'stack' }, agents.map((agent) => {
    const unused = agent.status === 'active' && !agent.lastUsedAt;
    const [label, tone] = unused ? ['Waiting for its first call', 'warning'] : AGENT_STATES[agent.status] || [agent.status, ''];
    const pending = agent.status === 'pending';
    return h('section', { key: agent.id, class: 'card stack' },
      h('div', { class: 'row wrap' }, clientLogo(agent.client, 34), h('div', { class: 'grow' }, h('h2', {}, agent.name), h('div', { class: 'small muted' }, `${clientName(agent.client)} · ${agent.lastUsedAt ? t('used {time}', { time: relative(agent.lastUsedAt) }) : t('never used')} · ${plural(agent.callsToday, '{n} call today', '{n} calls today')}`)), badge(t(label), tone),
        !pending && moreMenu(t('More actions for {name}', { name: agent.name }), [
          { label: t('Change permissions'), icon: 'shield', run: () => editAgent(agent) },
          { label: t('Install it…'), icon: 'download', run: () => installAgain(agent) },
          { label: t('New token'), icon: 'replay', run: () => confirm({ title: t('Replace the token of {name}?', { name: agent.name }), text: t('The current token stops working at once.'), action: t('Replace token'), danger: true, run: async () => { const result = await mutate(() => api.post(`/agents/${agent.id}/rotate`)); if (result) showToken(result); } }) },
          null, { label: t('Revoke…'), icon: 'trash', danger: true, run: () => revoke(agent) }])),
      pending && note('warning', h('p', {}, t('It asks to be let in. Accept only if it shows this same code:')), h('p', { class: 'stat mono', style: 'letter-spacing:.2em' }, agent.pairingCode), state.agentOptions && h('div', { style: 'max-width:420px;margin-top:8px' }, field(t('What it may do'), select(state.busy[`preset-${agent.id}`] || agent.preset, state.agentOptions.presets.map((item) => ({ id: item.id, label: t(item.name), hint: t(item.description) })), (v) => { state.busy[`preset-${agent.id}`] = v; update(); }), { id: `pp-${agent.id}` })),
        h('div', { class: 'row', style: 'margin-top:8px' }, button(t('The code matches, accept'), () => mutate(async () => { const preset = state.busy[`preset-${agent.id}`]; await api.patch(`/agents/${agent.id}`, { approve: true, ...(preset && preset !== agent.preset ? { preset } : {}) }); await loadAgents(); }), { kind: 'primary' }), button(t('Refuse'), () => mutate(async () => { await api.del(`/agents/${agent.id}`); await loadAgents(); })))),
      unused && note('', h('div', { class: 'row wrap' }, h('span', { class: 'grow' }, t('It has not called yet. Install it in {name}, open that program and ask for something.', { name: agent.client === 'generic' ? t('your MCP client') : clientName(agent.client) })), button(t('Install it…'), () => installAgain(agent), { small: true }))),
      !pending && h('div', { class: 'row wrap' }, badge(presetName(agent.preset)), badge(agent.workspaces ? plural(agent.workspaces.length, '{n} workspace', '{n} workspaces') : t('All workspaces')), agent.expiresAt && badge(t('Until {date}', { date: date(agent.expiresAt) }))),
      agent.readPayload && note('', h('div', {}, t('It has read captured data, which could contain instructions meant to mislead it. Until you clear this, sending data out, deleting and changing secrets always ask you.')), h('button', { type: 'button', class: 'link', onclick: () => mutate(async () => { await api.patch(`/agents/${agent.id}`, { clearPayloadFlag: true }); await loadAgents(); }) }, t('Clear'))));
  }));
}
// Its token was shown only once, so installing again needs a new one.
function installAgain(agent) {
  const start = async () => {
    const result = await mutate(() => api.post(`/agents/${agent.id}/rotate`));
    if (!result) return;
    state.wizard = { step: 3, client: agent.client, plan: null, result, error: null };
    go('agents', { tab: 'connect' });
    const client = state.agentOptions.clients.find((item) => item.id === agent.client);
    if (client && client.install === 'automatic') await planInstall();
  };
  if (!agent.lastUsedAt) { start(); return; }
  confirm({ title: t('Install {name} again?', { name: agent.name }), text: t('It gets a new token. The current one stops working at once.'), action: t('Install again'), run: start });
}
function revoke(agent) {
  confirm({ title: t('Revoke {name}?', { name: agent.name }), text: t('It loses access at once. To use it again you have to connect it again.'), action: t('Revoke'), danger: true, run: () => mutate(async () => { await api.del(`/agents/${agent.id}`); await loadAgents(); }, { done: t('Access revoked') }) });
}
function permissionFields(value, change) {
  const { presets, scopes } = state.agentOptions;
  // Nothing is chosen for somebody who connects one for the first time: they decide.
  const open = value.preset === null;
  const custom = !open && !presets.some((preset) => scopes.every(({ id }) => preset.scopes[id] === value.scopes[id]));
  return [
    h('div', { class: 'grid2', role: 'radiogroup', 'aria-label': t('What it may do') }, presets.map((preset) => { const on = !open && scopes.every(({ id }) => preset.scopes[id] === value.scopes[id]); return h('button', { key: preset.id, type: 'button', role: 'radio', 'aria-checked': String(on), class: 'choice', onclick: () => change((f) => { f.preset = preset.id; f.scopes = { ...preset.scopes }; }) }, h('span', {}, h('span', { class: 'strong' }, t(preset.name)), h('br', {}), h('span', { class: 'small muted' }, t(preset.description)))); })),
    h('details', { open: custom }, h('summary', {}, t('Decide one by one')), h('div', { class: 'stack tight', style: 'margin-top:10px' }, scopes.map(({ id, label }) => h('div', { key: id, class: 'row wrap' }, h('span', { class: 'grow small' }, t(label)), segmented(t(label), value.scopes[id], LEVELS(), (level) => change((f) => { f.preset ||= 'read'; f.scopes[id] = level; })))))),
    state.workspaces.length > 1 && h('fieldset', { class: 'stack tight', style: 'border:0;padding:0;margin:0' }, h('legend', { class: 'small strong' }, t('Workspaces')),
      check(t('All, including future ones'), !value.workspaces, (on) => change((f) => { f.workspaces = on ? null : [state.workspace]; })),
      value.workspaces && state.workspaces.map((item) => check(item.name, value.workspaces.includes(item.id), (on) => change((f) => { f.workspaces = on ? [...f.workspaces, item.id] : f.workspaces.filter((other) => other !== item.id); }), { key: item.id }))),
  ];
}
const EXPIRY = () => [['7', t('7 days')], ['30', t('30 days')], ['90', t('90 days')], ['', t('Never')]];
const agentBody = ({ name, preset, scopes, workspaces, days }) => ({ name, preset, scopes, workspaces, ...(days === 'same' ? {} : { expiresInDays: days ? Number(days) : null }) });
const named = (agent, text) => h('span', { class: 'row' }, clientLogo(agent.client, 28), text);
// Approvals and activity name the agent; its app is in the list of agents.
const clientOf = (agentId) => { const found = state.agents && state.agents.agents.find((item) => item.id === agentId); return found && found.client; };
function editAgent(agent) {
  const key = `agent-${agent.id}`;
  delete state.forms[key];
  openDialog({ render: (id) => {
    const entry = form(key, { name: agent.name, preset: agent.preset, scopes: agent.scopes, workspaces: agent.workspaces, days: 'same' });
    const save = async () => { if (await submit(entry, (value) => { const body = agentBody(value); if (!state.agentOptions.presets.some((item) => item.id === body.preset)) delete body.preset; return api.patch(`/agents/${agent.id}`, body).then(() => undefined); })) { closeDialog(id); await loadAgents(); } };
    return dialogView({ id, title: named(agent, t('Permissions of {name}', { name: agent.name })), body: [field(t('Name'), input(entry.value.name, (v) => edit(entry, (f) => { f.name = v; })), { error: entry.errors.name, id: 'ag-name' }), permissionFields(entry.value, (change) => edit(entry, change)), field(t('Access ends'), select(entry.value.days, [['same', agent.expiresAt ? t('Keep: {date}', { date: date(agent.expiresAt) }) : t('Keep: never')], ...EXPIRY()], (v) => edit(entry, (f) => { f.days = v; })), { id: 'ag-days' }), saveBar(entry, save, { always: true })] });
  } });
}
function showToken({ agent, token }) {
  openDialog({ render: (id) => dialogView({ id, title: named(agent, t('Token of {name}', { name: agent.name })), body: [note('warning', t('It is shown only now. Copy it to the agent’s configuration.')), h('pre', { class: 'code' }, token), h('div', {}, copyButton(token, 'token', { small: false, kind: 'primary' }))] }) });
}

function connectWizard() {
  const wizard = state.wizard || (state.wizard = { step: 1, client: null });
  const { clients, presets } = state.agentOptions;
  const restart = () => { state.wizard = null; delete state.forms['new-agent']; };
  const client = clients.find((item) => item.id === wizard.client);
  const head = [h('div', {}, linkButton(t('Back to agents'), href('agents', { tab: 'list' }), { kind: 'ghost', small: true, icon: 'chevLeft' })), h('h1', {}, t('Connect an agent')), h('ol', { class: 'timeline' }, [t('Choose the app'), t('Decide what it may do'), t('Install')].map((label, i) => h('li', { key: i, class: i + 1 < wizard.step ? 'ok' : '', 'aria-current': i + 1 === wizard.step ? 'step' : undefined, style: i + 1 === wizard.step ? 'color:var(--text-1);font-weight:600' : '' }, `${i + 1}. ${label}`)))];
  if (wizard.step === 1 || !client) {
    const pick = (item) => { Object.assign(wizard, { client: item.id, step: item.group === 'public' ? 3 : 2, plan: null, result: null, error: null }); update(); };
    const option = (item) => h('button', { key: item.id, type: 'button', class: 'choice', onclick: () => pick(item) }, clientLogo(item.id, 30), h('span', { class: 'grow', style: 'align-self:center' }, h('span', { class: 'strong' }, t(item.name)), item.detected && [' ', badge(t('Found here'), 'success')]));
    const local = clients.filter((item) => item.group !== 'public').sort((a, b) => b.detected - a.detected);
    return [head, h('div', { class: 'grid2' }, local.map(option)), h('h2', {}, t('Agents that run on the web')), h('p', { class: 'small muted' }, t('They cannot reach this computer by themselves.')), h('div', { class: 'grid2' }, clients.filter((item) => item.group === 'public').map(option))];
  }
  if (wizard.step === 2) {
    const entry = form('new-agent', { name: t(client.name), preset: null, scopes: presets[0].scopes, workspaces: null, days: '30' });
    const undecided = entry.value.preset === null;
    const next = async () => {
      if (undecided) return;
      if (!await submit(entry, async (value) => { wizard.result = await api.post('/agents', { client: client.id, ...agentBody(value) }); })) return;
      wizard.step = 3;
      delete state.forms['new-agent'];
      await loadAgents();
      if (client.install === 'automatic') await planInstall();
    };
    return [head, h('div', { class: 'row' }, clientLogo(client.id, 34), h('h2', {}, t(client.name))), field(t('Name'), input(entry.value.name, (v) => edit(entry, (f) => { f.name = v; })), { error: entry.errors.name, id: 'ag-name' }), permissionFields(entry.value, (change) => edit(entry, change)), field(t('Access ends'), select(entry.value.days, EXPIRY(), (v) => edit(entry, (f) => { f.days = v; })), { id: 'ag-days' }), entry.failed && note('danger', entry.failed),
      h('div', { class: 'row' }, button(entry.saving ? t('Creating…') : t('Continue'), next, { kind: 'primary', disabled: entry.saving || undecided }), undecided && h('span', { class: 'small muted' }, t('Choose what it may do first.')), button(t('Back'), () => { wizard.step = 1; update(); }, { kind: 'ghost' }))];
  }
  const { plan, result } = wizard;
  const leave = () => { restart(); go('agents', { tab: 'list' }); };
  const done = () => (plan && !plan.applied && client.install === 'automatic' ? confirm({ title: t('Leave without installing?'), text: t('Nothing has been installed yet, and the token is not shown again. You can do it later from the list of agents.'), action: t('Leave'), run: leave }) : leave());
  return [head, h('div', { class: 'row' }, clientLogo(client.id, 34), h('h2', {}, t(client.name))),
    client.note && note(client.group === 'public' ? 'warning' : '', t(client.note)),
    wizard.error && note('danger', wizard.error),
    plan && !plan.applied && h('section', { class: 'card stack' }, h('h3', {}, plan.command ? t('This command will run on this computer') : t('This file will be changed')), plan.file && h('code', { class: 'small break' }, plan.file), code(plan.command || plan.after, { language: plan.command ? 'shell' : 'json', id: 'plan' }), plan.file && plan.before && h('p', { class: 'small muted' }, t('Only the “sidegate” entry is added. The rest stays as it is, and a copy of the file is kept.')), h('div', {}, button(state.busy.install ? t('Installing…') : t('Install'), applyInstall, { kind: 'primary', disabled: state.busy.install }))),
    plan && plan.applied && note('success', h('div', { class: 'strong' }, t('Installed in {name}', { name: t(client.name) })), t('Open it, start a new conversation and ask, for example: “List my Sidegate endpoints and tell me what each one does.”')),
    !(plan && plan.applied) && h('details', { open: client.install !== 'automatic' || !!wizard.error }, h('summary', {}, client.install === 'automatic' ? t('Do it yourself') : t('How to install')), h('div', { class: 'stack', style: 'margin-top:12px' },
      client.link && h('div', {}, linkButton(t('Open in {name}', { name: t(client.name) }), client.link, { kind: 'primary' })),
      client.command && h('div', { class: 'stack tight' }, code(client.command, { language: 'shell', id: 'cmd' }), h('div', {}, copyButton(client.command, 'cmd', { label: t('Copy command') }))),
      client.config && h('div', { class: 'stack tight' }, client.configFile && h('code', { class: 'small break' }, client.configFile), code(client.config, { language: 'json', id: 'cfg' }), h('div', {}, copyButton(client.config, 'cfg', { label: t('Copy configuration') }))),
      result && h('div', { class: 'stack tight' }, h('h3', {}, t('Token')), h('p', { class: 'small muted' }, t('You rarely need it. Without it, the agent shows a code the first time, and you confirm it here with what you chose. Where nobody can do that, put it in the environment variable SIDEGATE_MCP_TOKEN. It is shown only now.')), h('pre', { class: 'code' }, result.token), h('div', {}, copyButton(result.token, 'token', { label: t('Copy token') }))))),
    h('div', {}, button(t('Done'), done, { kind: plan && plan.applied ? 'primary' : '' }))];
}
async function planInstall() {
  const { wizard } = state;
  try { wizard.plan = await api.post('/agents/install', { client: wizard.client, agentId: wizard.result.agent.id, dryRun: true }); } catch (error) { wizard.error = error.message; }
  update();
}
async function applyInstall() {
  const { wizard } = state;
  try { wizard.error = null; wizard.plan = await mutate(() => api.post('/agents/install', { client: wizard.client, agentId: wizard.result.agent.id, dryRun: false }), { busy: 'install', quiet: true }); } catch (error) { wizard.error = error.message; }
  update();
}

// Everything else is written by the agent and shown letter by letter.
const KNOWN_EFFECTS = new Set(['Leaves this machine', 'Cannot be undone', 'Its endpoints are kept', 'All captured history in it is lost', 'All future traffic of this endpoint is copied there', 'Anyone who knows the address can use this endpoint', 'Rules can replace the content that is sent', 'Sent each time the mock is called', 'The captured content is sent there, without its credentials', 'Public access is on, so this is reachable from the internet at once', 'Open connections are kept', 'Pinned requests are deleted too']);
function approvalList() {
  const { approvals } = state;
  const wanted = state.route.params.item;
  const gone = wanted && !approvals.some((item) => item.id === wanted) && note('', t('The request you opened was already decided or has expired.'));
  if (!approvals.length) return h('div', { class: 'stack' }, gone, h('div', { class: 'card' }, empty(t('Nothing is waiting for you'), t('When an agent wants to do something you asked to confirm, it appears here.'))));
  const decide = (item, decision) => mutate(async () => { try { await api.post(`/approvals/${item.id}/decision`, { decision }); } finally { await loadApprovals(); } });
  return h('div', { class: 'stack' }, gone, approvals.map((item) => h('section', { key: item.id, class: 'card stack', style: item.id === state.route.params.item ? 'border-color:var(--accent)' : '', mount: (el) => { if (item.id === state.route.params.item) el.scrollIntoView({ block: 'center' }); } },
    h('div', { class: 'row wrap' }, clientLogo(clientOf(item.agentId), 34), h('div', { class: 'grow' }, h('div', { class: 'small muted' }, t('{name} wants to', { name: item.agentName })), h('h2', { class: 'break' }, t(item.title))), h('span', { class: 'small muted' }, t('expires {time}', { time: relative(item.expiresAt) }))),
    item.summary && h('p', { class: 'break', style: 'white-space:pre-wrap' }, t(item.summary)),
    item.destination && h('div', { class: 'row wrap' }, h('span', { class: 'strong small' }, t('Sends data to')), h('code', { class: 'break' }, item.destination)),
    item.effects && item.effects.length > 0 && h('ul', { class: 'card inset small stack tight', style: 'max-height:260px;overflow:auto', tabindex: '0', 'aria-label': t('What it would do') }, item.effects.map((effect, i) => h('li', { key: i, class: 'break', style: 'white-space:pre-wrap' }, KNOWN_EFFECTS.has(effect) || / stops answering$/.test(effect) ? t(effect) : effect))),
    item.arguments && item.arguments.length > 0 && h('div', { class: 'stack tight' }, h('h3', { class: 'small muted' }, t('Exactly what it sent')), h('ul', { class: 'card inset small mono stack tight', style: 'max-height:260px;overflow:auto', tabindex: '0', 'aria-label': t('Exactly what it sent') }, item.arguments.map((line, i) => h('li', { key: i, class: 'break', style: 'white-space:pre-wrap' }, line)))),
    item.readRequests && item.readRequests.length > 0 && note('warning', t('Before this, it read captured data that could be trying to mislead it:'), h('ul', {}, item.readRequests.map((request) => h('li', { key: request.id, class: 'break' }, request.label || request.id)))),
    h('div', { class: 'row wrap' }, button(t('Allow this time'), () => decide(item, 'approve'), { kind: 'primary' }), item.repeatable && button(t('Allow this kind for 15 minutes'), () => decide(item, 'approve_type')), button(t('Refuse'), () => decide(item, 'deny'))))));
}
const DECISIONS = { allowed: 'Allowed', approved: 'Approved by you', 'granted for 15 minutes': 'Approved for 15 minutes', waiting: 'Waiting for you', denied: 'Refused by you', refused: 'Not permitted' };
function auditList() {
  const { audit } = state;
  if (!audit.length) return h('div', { class: 'card' }, empty(t('No activity yet'), t('Everything agents do is listed here for 30 days.')));
  return h('div', { class: 'card flush scroll-x' }, h('table', { class: 'data' }, h('thead', {}, h('tr', {}, [t('When'), t('Agent'), t('What'), t('Decision'), t('Result')].map((label) => h('th', { key: label, scope: 'col' }, label)))),
    h('tbody', {}, audit.map((item) => h('tr', { key: item.id }, h('td', { class: 'nowrap', title: stamp(item.at) }, relative(item.at)), h('td', {}, h('span', { class: 'row' }, clientLogo(clientOf(item.agentId), 24), item.agentName)), h('td', {}, h('code', {}, item.tool), h('div', { class: 'small muted break' }, t(item.summary))), h('td', { class: 'nowrap' }, t(DECISIONS[item.decision] || item.decision)), h('td', {}, item.ok ? badge(t('Done'), 'success') : h('span', { class: 't-danger small break' }, item.error || t('Not done'))))))));
}

// ---------------- settings ----------------
// The workspace as a file, to keep with a project or give to someone else.
function configFile() {
  const entry = form('config-file', { text: '', prune: false, variables: {} });
  const { value } = entry;
  const { plan, done } = entry;
  // Those the server says are missing, and those already typed here.
  const needed = [...new Set([...((plan || done || {}).missingVariables || []), ...Object.keys(value.variables)])];
  const body = (v) => ({ text: v.text, workspaceId: state.workspace, prune: v.prune, variables: Object.fromEntries(Object.entries(v.variables).filter(([, text]) => text)) });
  const change = (work) => { entry.plan = entry.done = null; edit(entry, work); };
  const compare = () => submit(entry, async (v) => { entry.done = null; entry.plan = await api.post('/config/diff', body(v)); });
  const apply = async () => {
    if (!await submit(entry, async (v) => { entry.done = await api.post('/config/apply', body(v)); entry.plan = null; })) return;
    refreshLists();
  };
  const confirmApply = () => (plan.remove.length ? confirm({ title: t('Delete what is not in the file?'), text: t('{n} will be deleted with their history: {list}', { n: plural(plan.remove.length, '{n} endpoint', '{n} endpoints'), list: plan.remove.map((item) => item.name || item.slug).join(', ') }), action: t('Apply and delete'), danger: true, run: apply }) : apply());
  const list = (label, items, tone) => items.length > 0 && h('div', { class: 'row top wrap' }, badge(label, tone), h('span', { class: 'grow small break' }, items.map((item) => (item.changes ? `${item.slug} (${item.changes.join(', ')})` : item.slug)).join(', ')));
  const nothing = plan && !plan.create.length && !plan.update.length && !plan.remove.length;
  return h('form', { class: 'card stack', onsubmit: (event) => { event.preventDefault(); if (plan && !nothing) confirmApply(); else compare(); } },
    h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('h2', {}, t('This workspace as a file')), h('p', { class: 'small muted' }, t('Keep sidegate.yaml with your code. Secrets are not written in it.'))), button(t('Download'), () => mutate(() => api.download(`/config?workspace=${encodeURIComponent(state.workspace)}`, 'sidegate.yaml')), { icon: 'download' })),
    h('details', { open: !!value.text }, h('summary', {}, t('Apply a file')), h('div', { class: 'stack', style: 'margin-top:12px' },
      field(t('Content of sidegate.yaml'), textarea(value.text, (v) => change((f) => { f.text = v; f.variables = {}; }), { mono: true, rows: value.text ? 10 : 4 }), { id: 'cf-text', error: entry.errors.text }),
      h('div', {}, fileInput((text) => change((f) => { f.text = text; }), '.yaml,.yml,.json')),
      needed.length > 0 && h('div', { class: 'stack tight' }, h('h3', {}, t('Secrets the file asks for')), h('p', { class: 'small muted' }, t('They are not set on the computer where Sidegate runs.')), needed.map((name) => field(name, input(value.variables[name] || '', (v) => edit(entry, (f) => { f.variables[name] = v; }), { type: 'password', autocomplete: 'new-password' }), { id: `cf-${name}` }))),
      toggle(t('Delete what is not in the file'), value.prune, () => change((f) => { f.prune = !f.prune; })),
      plan && h('div', { class: 'card inset stack tight', role: 'status' }, nothing ? t('Everything is already as in the file.') : [list(t('New'), plan.create, 'success'), list(t('Changed'), plan.update, 'warning'), list(t('Deleted'), plan.remove, 'danger'), list(t('Same'), plan.unchanged)]),
      done && h('div', { class: 'stack tight', role: 'status' }, done.problems.length ? note('danger', h('div', { class: 'strong' }, t('Some endpoints were not changed')), h('ul', {}, done.problems.map((item) => h('li', { key: item.slug, class: 'break' }, h('strong', {}, item.slug), `: ${t(item.error)}`, Object.entries(item.fields || {}).map(([name, message]) => ` · ${name}: ${t(message)}`))))) : note('success', t('Applied: {created} new, {updated} changed', { created: done.create.length, updated: done.update.length })),
        done.missingVariables.length > 0 && note('warning', t('These secrets were left empty: {list}', { list: done.missingVariables.join(', ') }))),
      entry.failed && !entry.errors.text && h('div', { class: 'error', role: 'alert' }, entry.failed),
      h('div', { class: 'row' }, h('button', { type: 'submit', class: `btn ${plan && !nothing ? 'primary' : ''}`, disabled: entry.saving || !value.text.trim() }, entry.saving ? t('Working…') : plan && !nothing ? t('Apply') : t('Compare'))))));
}
export function settingsScreen() {
  const { storage } = state;
  const entry = form('retention', { maxAgeDays: 0, maxRequests: 0, maxMegabytes: 0, ...(storage && storage.retention) });
  const save = () => submit(entry, async (value) => { const fresh = await api.patch('/storage/retention', value); await loadStorage(); state.retention = state.storage.retention; return { ...value, ...(fresh && fresh.maxAgeDays !== undefined ? fresh : {}) }; });
  return h('div', { class: 'page narrow' }, h('h1', {}, t('Settings')),
    h('section', { class: 'card stack' }, h('h2', {}, t('Appearance')),
      h('div', { class: 'row wrap' }, h('span', { class: 'grow' }, t('Theme')), segmented(t('Theme'), theme(), [['system', t('Like the system')], ['light', t('Light')], ['dark', t('Dark')]], (value) => { setTheme(value); update(); }))),
    configFile(),
    !storage ? loading() : [
      h('form', { class: 'card stack', onsubmit: (event) => { event.preventDefault(); save(); } }, h('div', {}, h('h2', {}, t('How long history is kept')), h('p', { class: 'small muted' }, t('The oldest requests above any of these limits are deleted. 0 means no limit. Pinned requests are always kept.'))),
        retentionFields(entry.value, entry.errors, (name) => (v) => edit(entry, (f) => { f[name] = numeric(v); })), saveBar(entry, save)),
      h('section', { class: 'card stack' }, h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('h2', {}, t('Storage')), h('p', { class: 'small muted' }, t('{used} in use, {total} on disk', { used: bytes(storage.usedBytes), total: bytes(storage.totalBytes) }))),
        button(state.busy.compact ? t('Working…') : t('Free unused space'), () => mutate(async () => { await api.post('/storage/compact'); await loadStorage(); }, { busy: 'compact', done: t('Unused space was freed') }), { disabled: state.busy.compact }),
        button(state.busy.backup ? t('Working…') : t('Make a backup'), async () => { const result = await mutate(() => api.post('/storage/backup'), { busy: 'backup' }); if (result) set({ backup: result.file }); }, { disabled: state.busy.backup })),
      state.backup && note('success', t('Backup saved in'), h('div', {}, h('code', { class: 'break' }, state.backup))),
      storage.largestEndpoints.length > 0 && h('div', { class: 'card inset flush' }, storage.largestEndpoints.map((item) => h('a', { key: item.id, class: 'list-row', href: href('endpoint', { id: item.id, tab: 'settings' }) }, h('span', { class: 'grow ellipsis' }, item.name), h('span', { class: 'muted small' }, plural(item.requests, '{n} request', '{n} requests')), h('span', { class: 'mono' }, bytes(item.bytes)))))),
    ]);
}
