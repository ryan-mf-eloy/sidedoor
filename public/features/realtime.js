// WebSocket, Socket.IO and GraphQL: sessions, scripts, schema and fixtures.
import { h } from '../core/vdom.js';
import * as api from '../core/api.js';
import { bytes, clock, number, plural, relative, stamp, t } from '../core/i18n.js';
import { edit, form, isDirty, mutate, openDialog, removeWithUndo, set, state, submit, update, visible } from '../core/store.js';
import { go, loadRealtime, openSession } from '../core/data.js';
import { actionDraft, fixtureDraft, fixtureForApi, numeric, scriptDraft, scriptForApi, stepDraft, stepForApi } from '../core/drafts.js';
import { badge, button, code, codeEditor, confirm, dialogView, empty, field, input, miniToggle, note, saveBar, select, textarea, toggle } from '../components/base.js';
import { moveButtons } from './mock.js';

// ---------------- sessions ----------------
const SESSION = { connected: ['Connected', 'success'], closed: ['Closed', ''], rejected: ['Refused', 'danger'] };
export function sessions(endpoint) {
  const list = state.sessions;
  const chosen = state.session;
  const live = list.filter((item) => item.state === 'connected').length;
  if (!list.length) return empty(t('Waiting for the first connection'), endpoint.type === 'mock' ? t('Connect a client to the address in Overview, or press Try it.') : t('Connect a client to the address in Overview.'));
  const ended = list.length - live;
  const clear = (disconnect) => confirm({
    title: disconnect ? t('Disconnect everyone and clear?') : t('Clear the ended sessions?'), danger: true, action: disconnect ? t('Disconnect and clear') : t('Clear {n}', { n: number(ended) }),
    text: disconnect ? plural(live, '{n} client is connected now and will be disconnected. All transcripts are deleted.', '{n} clients are connected now and will be disconnected. All transcripts are deleted.') : t('Their transcripts are deleted. Connected clients stay connected. This cannot be undone.'),
    run: () => mutate(async () => { await api.del(`/endpoints/${endpoint.id}/realtime-sessions${disconnect ? '?disconnect=1' : ''}`); set({ session: null }); await loadRealtime(endpoint); }, { done: t('Sessions cleared') }),
  });
  return [
    h('div', { class: 'row wrap' }, h('h2', { class: 'grow' }, t('Sessions')), live > 0 && badge(plural(live, '{n} connected', '{n} connected'), 'success'), ended > 0 && button(t('Clear ended…'), () => clear(false), { small: true, icon: 'trash' }), live > 0 && button(t('Disconnect all and clear…'), () => clear(true), { small: true, kind: 'danger' })),
    h('div', { class: 'split' },
      h('div', { class: 'card flush' }, list.map((item) => { const [label, tone] = SESSION[item.state] || [item.state, '']; return h('button', { key: item.id, type: 'button', class: 'list-row', 'aria-current': chosen && chosen.id === item.id ? 'true' : undefined, onclick: () => mutate(() => openSession(item.id)) },
        h('span', { class: 'grow' }, h('span', { class: 'mono' }, item.remoteIp || t('Test')), h('br', {}), h('span', { class: 'small muted' }, `${plural(item.messageCount, '{n} message', '{n} messages')} · ${relative(item.connectedAt)}`)), badge(t(label), tone)); })),
      chosen ? transcript(chosen, endpoint) : h('p', { class: 'muted small' }, t('Select a session to read its messages.'))),
  ];
}
export const sessionBadge = (session) => { const [label, tone] = SESSION[session.state] || [session.state, '']; return badge(t(label), tone); };
export function transcript(session, endpoint) {
  const messages = session.messages || [];
  const shown = messages.slice(-300);
  return h('div', { class: 'stack tight' },
    h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('h3', {}, t('Messages')), h('div', { class: 'small muted' }, `${session.transport} · ${stamp(session.connectedAt)}`)), session.state === 'connected' && button(t('Disconnect'), () => mutate(async () => { await api.post(`/realtime-sessions/${session.id}/disconnect`); await loadRealtime(endpoint); await openSession(session.id); }), { small: true })),
    session.closeReason && note('', `${session.closeCode || ''} ${session.closeReason}`.trim()),
    messages.length > shown.length && h('p', { class: 'small muted' }, t('Showing the last {n} of {total}.', { n: shown.length, total: number(messages.length) })),
    shown.length ? shown.map((item) => h('div', { key: item.id || item.seq, class: `message ${item.direction}` },
      h('div', { class: 'row' }, h('span', { class: 'strong' }, item.direction === 'in' ? t('Received') : item.direction === 'out' ? t('Sent') : t('System')), h('span', { class: 'grow muted ellipsis' }, item.eventName || item.kind), h('span', { class: 'mono muted' }, clock(item.at))),
      item.payload && h('pre', {}, String(item.payload).slice(0, 20_000)), item.truncated && h('div', { class: 't-warning' }, t('Cut. The original has {size}.', { size: bytes(item.payloadSize) })))) : h('p', { class: 'muted small' }, t('No messages.')));
}

// ---------------- scripts ----------------
const reload = (endpoint) => loadRealtime(endpoint);
const actionTypes = (protocol) => [['send', t('Send message')], ...(protocol === 'socketio' ? [['emit', t('Emit event')], ['ack', t('Acknowledge')]] : []), ['close', t('Close connection')], ['terminate', t('Drop connection abruptly')]];
function actionList(entry, actions, protocol, prefix) {
  const change = (action, name, map = (v) => v) => (v) => edit(entry, () => { action[name] = map(v); });
  return h('div', { class: 'stack tight' },
    actions.map((action, i) => h('div', { key: i, class: 'card stack tight' },
      h('div', { class: 'row wrap top' },
        h('div', { style: 'flex:1 1 170px' }, field(t('Do'), select(action.type, actionTypes(protocol), change(action, 'type')), { id: `${prefix}-${i}-type` })),
        action.type === 'emit' && h('div', { style: 'flex:1 1 150px' }, field(t('Event'), input(action.event, change(action, 'event'), { mono: true, placeholder: 'accepted' }), { id: `${prefix}-${i}-event` })),
        action.type === 'close' && [h('div', { style: 'width:100px' }, field(t('Code'), input(action.code, change(action, 'code', numeric), { type: 'number' }), { id: `${prefix}-${i}-code` })), h('div', { style: 'flex:1 1 150px' }, field(t('Reason'), input(action.reason, change(action, 'reason')), { id: `${prefix}-${i}-reason` }))],
        h('div', { style: 'width:110px' }, field(t('Delay (ms)'), input(action.delayMs, change(action, 'delayMs', numeric), { type: 'number', min: 0 }), { id: `${prefix}-${i}-delay` })),
        button('', () => edit(entry, () => { actions.splice(i, 1); }), { small: true, kind: 'ghost', icon: 'trash', label: t('Remove action {n}', { n: i + 1 }) })),
      !['close', 'terminate'].includes(action.type) && codeEditor(action.payloadText, change(action, 'payloadText'), { language: 'auto', rows: 3, label: t('Content') }))),
    h('div', {}, button(t('Add action'), () => edit(entry, () => { actions.push(actionDraft({ type: protocol === 'socketio' ? 'emit' : 'send', payload: { ok: true }, event: protocol === 'socketio' ? 'message' : '' })); }), { small: true, icon: 'plus' })));
}
export function conversations(endpoint) {
  const scripts = visible(state.scripts);
  const add = () => mutate(async () => { await api.post(`/endpoints/${endpoint.id}/realtime-scripts`, { name: t('Conversation {n}', { n: scripts.length + 1 }), enabled: true, connectActions: [] }); await reload(endpoint); });
  return [
    h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('h2', {}, t('Conversations')), h('p', { class: 'small muted' }, t('A client follows the steps in order. An unexpected message ends the conversation.'))), button(t('Add conversation'), add, { icon: 'plus' })),
    !scripts.length && h('div', { class: 'card' }, empty(t('No conversations'), t('Without one, the mock accepts connections and records what it receives.'))),
    scripts.map((script, i) => scriptCard(endpoint, script, i, scripts.length)),
  ];
}
function scriptCard(endpoint, script, index, total) {
  const entry = form(`ep-${endpoint.id}-script-${script.id}`, scriptDraft(script));
  const save = () => submit(entry, async (draft) => { const fresh = await api.patch(`/realtime-scripts/${script.id}`, scriptForApi(draft)); await reload(endpoint); return scriptDraft(fresh); });
  const steps = visible(script.steps);
  const addStep = () => mutate(async () => { const io = endpoint.protocol === 'socketio'; await api.post(`/realtime-scripts/${script.id}/steps`, { match: io ? { kind: 'event', event: 'message' } : { kind: 'message', text: 'hello' }, actions: [{ type: io ? 'emit' : 'send', payload: { ok: true }, ...(io ? { event: 'message' } : {}) }] }); await reload(endpoint); });
  return h('section', { key: script.id, class: 'card stack' },
    h('form', { class: 'stack', onsubmit: (event) => { event.preventDefault(); save(); } },
      h('div', { class: 'row wrap' }, h('div', { style: 'flex:1 1 220px' }, input(entry.value.name, (v) => edit(entry, (f) => { f.name = v; }), { 'aria-label': t('Name of the conversation') })()), miniToggle(t('{name} is on', { name: script.name }), entry.value.enabled, () => edit(entry, (f) => { f.enabled = !f.enabled; })), moveButtons(`/realtime-scripts/${script.id}`, index, total, () => reload(endpoint)),
        button('', () => removeWithUndo(script.id, `/realtime-scripts/${script.id}`, t('Conversation “{name}” deleted', { name: script.name }), () => reload(endpoint)), { small: true, kind: 'ghost', icon: 'trash', label: t('Delete {name}', { name: script.name }) })),
      h('div', { class: 'stack tight' }, h('h3', {}, t('When a client connects')), actionList(entry, entry.value.connectActions, endpoint.protocol, `sc-${script.id}`)),
      saveBar(entry, save)),
    steps.map((step, i) => stepCard(endpoint, script, step, i, steps.length)),
    !script.steps.length && h('p', { class: 'small muted' }, t('A step is a message you expect from the client and what the mock answers to it.')),
    h('div', {}, button(t('Add step'), addStep, { icon: 'plus' })));
}
function stepCard(endpoint, script, step, index, total) {
  const entry = form(`ep-${endpoint.id}-step-${step.id}`, stepDraft(step));
  const io = endpoint.protocol === 'socketio';
  const save = () => submit(entry, async (draft) => { const fresh = await api.patch(`/realtime-steps/${step.id}`, stepForApi(draft, endpoint.protocol)); await reload(endpoint); return stepDraft(fresh); });
  return h('form', { key: step.id, class: 'card inset stack', onsubmit: (event) => { event.preventDefault(); save(); } },
    h('div', { class: 'row' }, h('h3', { class: 'grow' }, t('Step {n}', { n: index + 1 })), moveButtons(`/realtime-steps/${step.id}`, index, total, () => reload(endpoint)), button('', () => removeWithUndo(step.id, `/realtime-steps/${step.id}`, t('Step deleted'), () => reload(endpoint)), { small: true, kind: 'ghost', icon: 'trash', label: t('Delete step {n}', { n: index + 1 }) })),
    io && field(t('When it receives the event'), input(entry.value.event, (v) => edit(entry, (f) => { f.event = v; }), { mono: true }), { id: `st-${step.id}` }),
    h('div', { class: 'field' }, h('span', { class: 'label' }, io ? t('With this content (optional)') : t('When it receives')), codeEditor(entry.value.matchText, (v) => edit(entry, (f) => { f.matchText = v; }), { language: 'auto', rows: 3, label: t('Expected message') })),
    actionList(entry, entry.value.actions, endpoint.protocol, `st-${step.id}`), saveBar(entry, save));
}

// ---------------- GraphQL ----------------
let sdlTimer;
export function sdlCheck(sdl, editor) {
  clearTimeout(sdlTimer);
  editor.externalValidation = { source: sdl, pending: true, valid: true };
  sdlTimer = setTimeout(async () => {
    const result = await api.post('/graphql/validate', { sdl }).then((value) => ({ ...value, valid: value.valid !== false }), (error) => ({ valid: false, message: error.message }));
    if (editor.isConnected && editor.value === sdl) editor.externalValidation = { source: sdl, ...result };
  }, 250);
}
export function schemaAndFixtures(endpoint) {
  const entry = form(`ep-${endpoint.id}-schema`, { sdl: (state.schema && state.schema.sdl) || '' });
  const save = () => submit(entry, async (value) => { const fresh = await api.put(`/endpoints/${endpoint.id}/graphql/schema`, value); state.schema = fresh; return { sdl: fresh.sdl }; });
  const list = visible(state.fixtures);
  const add = (operationType) => mutate(async () => { const created = await api.post(`/endpoints/${endpoint.id}/graphql/fixtures`, { name: t('Answer {n}', { n: list.length + 1 }), operationType, enabled: true, ...(operationType === 'subscription' ? { subscriptionEvents: [{ data: {} }] } : { response: { data: {} } }) }); state.busy.fixture = created.id; await reload(endpoint); });
  const chosen = list.find((item) => item.id === state.busy.fixture) || list[0];
  return [
    h('section', { class: 'card stack' }, h('h2', {}, t('Schema')), codeEditor(entry.value.sdl, (v, editor) => { edit(entry, (f) => { f.sdl = v; }); sdlCheck(v, editor); }, { language: 'graphql', rows: 12, label: t('Schema'), onready: (editor) => sdlCheck(editor.value, editor) }), saveBar(entry, save)),
    h('section', { class: 'stack' },
      h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('h2', {}, t('Example answers')), h('p', { class: 'small muted' }, t('The first one that matches the operation is used.'))), button(t('Add for a query'), () => add('query'), { small: true, icon: 'plus' }), button(t('Add for a subscription'), () => add('subscription'), { small: true, icon: 'plus' })),
      list.length ? h('div', { class: 'split' }, h('div', { class: 'card flush' }, list.map((item) => h('button', { key: item.id, type: 'button', class: 'list-row', 'aria-current': item === chosen ? 'true' : undefined, onclick: () => { state.busy.fixture = item.id; update(); } }, h('span', { class: 'grow ellipsis' }, item.name), badge(item.operationType), !item.enabled && badge(t('Off')), isDirty(state.forms[`ep-${endpoint.id}-fixture-${item.id}`]) && badge(t('Unsaved'), 'warning')))), fixtureEditor(endpoint, chosen, list)) : h('div', { class: 'card' }, empty(t('No example answers'), t('Until you add one, every operation is answered with an error.')))),
  ];
}
function fixtureEditor(endpoint, fixture, list) {
  const entry = form(`ep-${endpoint.id}-fixture-${fixture.id}`, fixtureDraft(fixture));
  const { value, errors } = entry;
  const change = (name, map = (v) => v) => (v) => edit(entry, (f) => { f[name] = map(v); });
  const save = () => submit(entry, async (draft) => { const fresh = await api.patch(`/graphql-fixtures/${fixture.id}`, fixtureForApi(draft)); await reload(endpoint); return fixtureDraft(fresh); });
  const block = (label, name, rows) => h('div', { class: 'field' }, h('span', { class: 'label' }, label), codeEditor(value[name], change(name), { rows, label, key: name }));
  return h('form', { key: fixture.id, class: 'card stack', onsubmit: (event) => { event.preventDefault(); save(); } },
    h('div', { class: 'row' }, h('h3', { class: 'grow' }, fixture.name), miniToggle(t('{name} is on', { name: fixture.name }), value.enabled, () => change('enabled')(!value.enabled)), moveButtons(`/graphql-fixtures/${fixture.id}`, list.indexOf(fixture), list.length, () => reload(endpoint)), button('', () => removeWithUndo(fixture.id, `/graphql-fixtures/${fixture.id}`, t('“{name}” deleted', { name: fixture.name }), () => reload(endpoint)), { small: true, kind: 'ghost', icon: 'trash', label: t('Delete {name}', { name: fixture.name }) })),
    h('div', { class: 'grid2' }, field(t('Name'), input(value.name, change('name')), { id: 'fx-name', error: errors.name }), field(t('Operation'), select(value.operationType, [['query', 'query'], ['mutation', 'mutation'], ['subscription', 'subscription']], change('operationType')), { id: 'fx-type' }), field(t('Operation name'), input(value.operationName, change('operationName'), { mono: true }), { id: 'fx-op', hint: t('Empty matches any') }), field(t('Delay (ms)'), input(value.delayMs, change('delayMs', numeric), { type: 'number', min: 0 }), { id: 'fx-delay', error: errors.delayMs })),
    block(t('Only with these variables (optional)'), 'variablesText', 3),
    value.operationType === 'subscription' ? block(t('Events, in order'), 'eventsText', 8) : block(t('Answer'), 'responseText', 8),
    saveBar(entry, save));
}

// ---------------- limits ----------------
export function realtimeLimits(endpoint, part) {
  const { entry, value, errors, save, change } = part(endpoint, 'realtime', (e) => ({ ...e.config.realtime, allowedOrigins: e.config.realtime.allowedOrigins.join('\n') }), (v) => ({ realtime: { ...v, allowedOrigins: v.allowedOrigins.split('\n').map((line) => line.trim()).filter(Boolean) } }));
  const count = (label, name) => field(label, input(value[name], change(name, numeric), { type: 'number', min: 0 }), { id: `rt-${name}`, error: errors[`realtime.${name}`] });
  const rate = (name, map = (v) => v) => (v) => edit(entry, (f) => { f.messageRate[name] = map(v); });
  return h('form', { class: 'card stack', onsubmit: (event) => { event.preventDefault(); save(); } }, h('h2', {}, t('Connections')),
    h('div', { class: 'grid3' }, count(t('Most clients at once'), 'maxConnections'), count(t('Largest message (bytes)'), 'maxMessageBytes'), count(t('Close when idle (ms)'), 'idleTimeoutMs'), count(t('Messages kept per session'), 'maxMessagesPerSession'), count(t('Bytes kept per message'), 'maxPayloadCaptureBytes')),
    field(t('Allowed origins'), textarea(value.allowedOrigins, change('allowedOrigins'), { mono: true, rows: 3 }), { id: 'rt-origins', hint: t('One per line. * allows any.'), error: errors['realtime.allowedOrigins'] }),
    endpoint.protocol !== 'websocket' && h('div', { class: 'grid2' }, field(t('Credentials are read from'), select(value.authSource, [['handshake', t('The connection request')], ['protocol_init', t('The first protocol message')], ['both', t('Both')]], change('authSource')), { id: 'rt-source' }), field(t('Field in the first message'), input(value.protocolAuthPath, change('protocolAuthPath'), { mono: true }), { id: 'rt-path' })),
    toggle(t('Limit messages'), value.messageRate.enabled, () => rate('enabled')(!value.messageRate.enabled)),
    value.messageRate.enabled && h('div', { class: 'grid2' }, field(t('Messages'), input(value.messageRate.limit, rate('limit', numeric), { type: 'number', min: 1 }), { id: 'rt-limit', error: errors['realtime.messageRate.limit'] }), field(t('Per'), select(value.messageRate.window, [['second', t('second')], ['minute', t('minute')], ['hour', t('hour')]], rate('window')), { id: 'rt-window' })),
    saveBar(entry, save));
}

// ---------------- test ----------------
export function openConversationTest(endpoint) {
  const graph = endpoint.protocol === 'graphql';
  const key = `test-${endpoint.id}`;
  openDialog({ render: (id) => {
    const entry = form(key, graph ? { text: '{ __typename }', variables: '{}', skipDelays: true } : { text: endpoint.protocol === 'socketio' ? '[\n  { "event": "message", "payload": {} }\n]' : '[\n  "hello"\n]', variables: '', skipDelays: true });
    const { value } = entry;
    const run = async () => {
      if (!await submit(entry, async (draft) => {
        const parse = (text, fallback) => { try { return JSON.parse(text || fallback); } catch (error) { throw Object.assign(new Error(`${t('Invalid JSON')}: ${error.message}`), { fields: {} }); } };
        const body = graph ? { query: draft.text, variables: parse(draft.variables, '{}'), skipDelays: draft.skipDelays } : { messages: parse(draft.text, '[]'), skipDelays: draft.skipDelays };
        const session = await api.post(`/endpoints/${endpoint.id}/realtime-test`, body);
        entry.result = session;
        if (session.id) await openSession(session.id);
      })) entry.result = null;
      await reload(endpoint);
    };
    return dialogView({ id, size: 'wide', title: t('Test {name}', { name: endpoint.name }), body: [
      h('div', { class: 'field' }, h('span', { class: 'label' }, graph ? t('Operation') : t('Messages the client sends, as a JSON list')), codeEditor(value.text, (v) => edit(entry, (f) => { f.text = v; }), { language: graph ? 'graphql' : 'json', rows: 6, label: graph ? t('Operation') : t('Messages') })),
      graph && h('div', { class: 'field' }, h('span', { class: 'label' }, t('Variables')), codeEditor(value.variables, (v) => edit(entry, (f) => { f.variables = v; }), { rows: 3, label: t('Variables') })),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: value.skipDelays, onchange: (event) => edit(entry, (f) => { f.skipDelays = event.target.checked; }) }), h('span', {}, t('Do not wait for the configured delays'))),
      entry.failed && h('div', { class: 'error', role: 'alert' }, entry.failed),
      entry.result && (entry.result.messages ? h('div', { role: 'status' }, transcript(entry.result, endpoint)) : code(JSON.stringify(entry.result, null, 2), { id: 'test-result' }))],
    footer: (close) => [entry.result && button(t('Open in Traffic'), () => { close(); state.busy.transport = 'sessions'; go('endpoint', { id: endpoint.id, tab: 'traffic' }); }), button(t('Close'), close), button(entry.saving ? t('Running…') : t('Run'), run, { kind: 'primary', icon: 'play', disabled: entry.saving })] });
  } });
}
