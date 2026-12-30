// Conversions between what the API stores and what the forms edit: JSON as text,
// headers as lines, numbers as typed.
import { t } from './i18n.js';

const pretty = (value) => (typeof value === 'string' ? value : JSON.stringify(value == null ? {} : value, null, 2));
// A text that reads as JSON, such as "12", keeps its quotes, to come back as text.
const readsAsJson = (text) => { try { JSON.parse(text); return true; } catch { return false; } };
const editable = (value) => (typeof value === 'string' && !readsAsJson(value) ? value : JSON.stringify(value, null, 2));
const jsonOrText = (value) => { try { return JSON.parse(value); } catch { return value; } };

// Reported like a server-side validation error, next to the field.
export class DraftError extends Error { constructor(field, message) { super(message); this.fields = { [field]: message }; } }
function json(text, field) {
  try { return JSON.parse(text); } catch (error) { throw new DraftError(field, `${t('Invalid JSON')}: ${error.message}`); }
}
// "" stays "", so that the server can say the field is required.
export const numeric = (text) => (String(text).trim() === '' || !Number.isFinite(Number(text)) ? text : Number(text));

export const headersToText = (headers) => Object.entries(headers || {}).map(([name, value]) => `${name}: ${value}`).join('\n');
export function headersFromText(text, field = 'headers') {
  const headers = {};
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    const at = line.indexOf(':');
    if (at < 1) throw new DraftError(field, t('Write each header as "Name: value".'));
    headers[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return headers;
}

// ---------------- realtime scripts ----------------
export function actionDraft(action = {}) {
  return { type: action.type || 'send', event: action.event || '', payloadText: action.payload === undefined || action.payload === '' ? '' : editable(action.payload), delayMs: action.delayMs || 0, code: action.code || 1000, reason: action.reason || '' };
}
export function actionForApi({ type, event, payloadText, delayMs, code, reason }) {
  if (type === 'terminate') return { type, delayMs };
  if (type === 'close') return { type, delayMs, code, reason };
  return { type, delayMs, payload: jsonOrText(payloadText), ...(type === 'emit' ? { event } : {}) };
}
export const scriptDraft = (script) => ({ name: script.name, enabled: !!script.enabled, connectActions: (script.connectActions || []).map(actionDraft) });
export const scriptForApi = (draft) => ({ ...draft, connectActions: draft.connectActions.map(actionForApi) });

export function stepDraft(step) {
  const match = step.match || {};
  return { event: match.event || '', matchText: match.payload != null ? JSON.stringify(match.payload, null, 2) : match.text || '', actions: (step.actions || []).map(actionDraft) };
}
export function stepForApi(draft, protocol) {
  const socketio = protocol === 'socketio';
  const match = { kind: socketio ? 'event' : 'message', event: socketio ? draft.event : '', text: '', payload: null };
  // A bare "null" cannot be told from "no payload", so it is matched as text.
  try { match.payload = JSON.parse(draft.matchText); if (match.payload === null) match.text = draft.matchText; } catch { match.text = draft.matchText; }
  return { match, actions: draft.actions.map(actionForApi) };
}

// ---------------- how a response behaves ----------------
export function behaviorDraft(behavior) {
  const b = behavior || {};
  return {
    delayMax: b.delayMax ?? '', times: b.times ?? '', weight: b.weight ?? '', fault: b.fault || '', raw: !!b.raw, stream: !!b.stream,
    streamText: JSON.stringify(b.stream || [{ data: 'one' }, { data: 'two', delayMs: 200 }], null, 2), actions: (b.actions || []).map((action) => ({ op: action.op, key: action.key, valueText: action.value === undefined ? '' : editable(action.value) })),
  };
}
export function behaviorForApi(draft) {
  const behavior = {};
  for (const name of ['delayMax', 'times', 'weight']) if (draft[name] !== '') behavior[name] = draft[name];
  if (draft.fault) behavior.fault = draft.fault;
  if (draft.raw) behavior.raw = true;
  if (draft.stream) behavior.stream = json(draft.streamText, 'behavior.stream');
  if (draft.actions.length) behavior.actions = draft.actions.map(({ op, key, valueText }) => ({ op, key, ...(op === 'delete' || valueText === '' ? {} : { value: jsonOrText(valueText) }) }));
  return Object.keys(behavior).length ? behavior : null;
}

// ---------------- GraphQL fixtures ----------------
export function fixtureDraft(fixture) {
  return {
    name: fixture.name || '', operationName: fixture.operationName || '', documentHash: fixture.documentHash || '', operationType: fixture.operationType || 'query',
    variablesText: fixture.variablesMatch == null ? '' : JSON.stringify(fixture.variablesMatch, null, 2), responseText: pretty(fixture.response),
    eventsText: JSON.stringify(fixture.subscriptionEvents || [], null, 2), delayMs: fixture.delayMs || 0, enabled: fixture.enabled !== false,
  };
}
export function fixtureForApi({ variablesText, responseText, eventsText, ...rest }) {
  return { ...rest, variablesMatch: variablesText.trim() ? json(variablesText, 'variablesMatch') : null, response: json(responseText || '{}', 'response'), subscriptionEvents: json(eventsText || '[]', 'subscriptionEvents') };
}

// ---------------- callbacks ----------------
export function eventDraft(event = {}) {
  const { request = {}, schedule = {} } = event;
  return {
    name: event.name || '', enabled: event.enabled !== false,
    request: {
      url: request.url || '', method: request.method || 'POST', headersText: headersToText(request.headers), contentType: request.contentType ?? 'application/json', payload: request.payload ?? '{\n  "type": "example",\n  "id": "{{randomUuid}}"\n}', timeoutMs: request.timeoutMs ?? 10_000,
      auth: { enabled: false, method: 'bearer', header: 'Authorization', token: '', apiKeyName: 'X-Api-Key', apiKeyLoc: 'header', user: '', pass: '', ...request.auth },
      hmac: { enabled: false, provider: 'custom', secret: '', algo: 'sha256', header: 'X-Signature', encoding: 'hex', ...request.hmac },
    },
    schedule: { delayMs: 0, repeatCount: 1, repeatIntervalMs: 0, retryCount: 0, retryBaseDelayMs: 250, ...schedule },
  };
}
export function eventForApi(draft) {
  const { headersText, ...request } = draft.request;
  return { ...draft, request: { ...request, headers: headersFromText(headersText, 'request.headers') } };
}
// real: the answer that is there already, { status, body }.
export function previewTemplate(value, { response } = {}) {
  const own = {};
  const visit = (item, at) => { if (item && typeof item === 'object') for (const [key, inner] of Object.entries(item)) visit(inner, `${at}.${key}`); else own[at] = String(item); };
  if (response) { own['response.status'] = String(response.status); own['response.body'] = response.body; try { visit(JSON.parse(response.body), 'response.body'); } catch { /* not JSON */ } }
  const samples = {
    'request.method': 'POST', 'request.path': '/orders/ord_1', 'request.subpath': '/orders/ord_1', 'request.query.ref': 'ref_1', 'request.headers.x-request-id': 'req_1',
    'request.body.order.id': 'ord_1', 'request.body.id': 'ord_1', 'response.status': '202', 'response.body.id': 'res_1', 'response.body.state': 'accepted', randomUuid: '3f1c9a52-0000-4000-8000-000000000000', ...own,
  };
  return String(value || '').replace(/\{\{([^{}]+)\}\}/g, (_all, key) => (Object.hasOwn(samples, key.trim()) ? samples[key.trim()] : `<${key.trim()}>`));
}
