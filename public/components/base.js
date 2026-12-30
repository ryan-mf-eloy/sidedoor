// The building blocks of all screens, in one place to import from.
import { h } from '../core/vdom.js';
import { t } from '../core/i18n.js';
import { badge } from './feedback.js';

export { clientLogo, icon } from './icons.js';
export * from './controls.js';
export { select, suggest } from './select.js';
export { menu, moreMenu, openMenu } from './menu.js';
export * from './code.js';
export * from './feedback.js';
export * from './dialog.js';

// ---------------- vocabulary ----------------
export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'QUERY'];
export const methodTone = (method) => ({ GET: 't-info', POST: 't-success', DELETE: 't-danger', PUT: 't-warning', PATCH: 't-warning' }[method] || 't-purple');
export const statusTone = (status) => (!status ? 'muted' : status < 300 ? 't-success' : status < 400 ? 't-info' : status < 500 ? 't-warning' : 't-danger');
export const method = (value) => h('span', { class: `mono strong ${methodTone(value)}` }, value);
export const status = (value) => h('span', { class: `mono strong ${statusTone(value)}` }, value || '—');
export const protocolName = (endpoint) => (endpoint.type === 'inspector' && endpoint.protocol === 'http' ? t('Webhook') : { http: 'HTTP', websocket: 'WebSocket', socketio: 'Socket.IO', graphql: 'GraphQL' }[endpoint.protocol]);

// Why nothing answered, in a few words, with the technical name for who looks it up.
const REASONS = [[/ECONNREFUSED/, 'Nothing is running there'], [/ENOTFOUND|EAI_AGAIN/, 'There is no such host'], [/^no response in|TimeoutError|ETIMEDOUT|timed? ?out/i, 'It took too long'], [/^bad port$/, 'This port cannot be used'], [/ECONNRESET|UND_ERR_SOCKET|socket hang up/, 'The connection was closed']];
export function reasonOf(error) {
  const text = String(error || '');
  const [, words] = REASONS.find(([pattern]) => pattern.test(text)) || [];
  return words ? [t(words), h('code', { class: 'small muted', style: 'margin-left:7px' }, text.length < 40 ? text : '')] : text || t('No answer');
}

const OUTCOMES = {
  pending: ['In progress', 'info'], captured: ['Captured', ''], forwarded: ['Forwarded', 'success'], forward_failed: ['Forward failed', 'danger'], responded: ['Answered by rule', ''], dropped: ['Dropped', ''],
  mock: ['Mocked', ''], graphql: ['GraphQL', ''], unauthorized: ['Refused', 'danger'], rate_limited: ['Rate limited', 'warning'], unmatched: ['No match', 'warning'], invalid: ['Does not fit', 'danger'], too_large: ['Too large', 'danger'], error: ['Internal error', 'danger'], interrupted: ['Interrupted', 'danger'],
};
export const OUTCOME_LIST = Object.entries(OUTCOMES).map(([id, [label]]) => [id, label]);
// A call to a mock goes by its path, an event by its name.
export const isCall = (request) => ['mock', 'unmatched'].includes(request.outcome) || !!request.scenarioId;
export const callName = (request, call = isCall(request)) => (call ? request.path : request.event || request.path);
// Sent from here, by hand or by a test, and not by somebody else.
export const originBadge = (request) => (request.origin ? h('span', { title: request.origin === 'test' ? t('Sent from Sidegate') : t('An earlier request, sent again from Sidegate') }, badge(request.origin === 'test' ? t('From here') : t('Sent again'), 'info')) : null);
// One that failed at first and arrived when it was sent once more.
export const resentBadge = ({ status: first, resentStatus }) => (first >= 400 && resentStatus && resentStatus < 400 ? badge(t('Later {status}', { status: resentStatus }), 'success') : null);
export function outcomeInfo(request) {
  if (request.note === 'no-secret-configured') return ['No signing secret', 'danger'];
  if (request.outcome === 'unauthorized' && request.signature === 'invalid') return ['Invalid signature', 'danger'];
  if (/^fault: (close|reset|hang)/.test(request.note || '')) return ['Failed on purpose', 'warning'];
  return OUTCOMES[request.outcome] || [request.outcome, ''];
}
export function outcome(request) { const [label, tone] = outcomeInfo(request); return badge(t(label), tone); }
