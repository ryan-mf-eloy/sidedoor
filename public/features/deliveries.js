// Callback runs of a mock: what was sent, how it went, attempt by attempt.
import { h } from '../core/vdom.js';
import * as api from '../core/api.js';
import { duration, plural, relative, stamp, t } from '../core/i18n.js';
import { mutate, set, state } from '../core/store.js';
import { href, loadRuns, openRun } from '../core/data.js';
import { whyNoAnswer } from './traffic.js';
import { badge, button, code, confirm, empty, linkButton, loading, status } from '../components/base.js';

const STATES = { completed: ['Delivered', 'success'], succeeded: ['Delivered', 'success'], completed_with_failures: ['Finished with failures', 'danger'], failed: ['Failed', 'danger'], configuration: ['Wrong settings', 'danger'], cancelled: ['Cancelled', ''], running: ['Sending', 'info'], retrying: ['Trying again', 'warning'], scheduled: ['Waiting', 'info'], pending: ['Waiting', 'info'], queued: ['Waiting', 'info'] };
export const runBadge = (value) => { const [label, tone] = STATES[value] || [value, '']; return badge(t(label), tone); };

const titleOf = (run) => (run.source === 'test' ? t('Test') : run.request ? `${run.request.method} ${run.request.path} · ${run.request.status || '—'}` : t('Call to the mock'));
export function deliveries(endpoint) {
  const { runs, run } = state;
  if (!runs.length) return h('div', { class: 'card' }, empty(t('No callbacks sent yet'), t('Add a callback to a response. It is sent after each call to this mock, and every attempt appears here.'), linkButton(t('Open “Routes and answers”'), href('endpoint', { id: endpoint.id, tab: 'behavior' }, { part: 'callbacks' }))));
  return h('div', { class: 'split' },
    h('div', { class: 'card flush' }, runs.map((item) => h('button', { key: item.id, type: 'button', class: 'list-row', 'aria-current': run && run.id === item.id ? 'true' : undefined, onclick: () => mutate(() => openRun(item.id)) },
      h('span', { class: 'grow' }, h('span', { class: 'strong' }, titleOf(item)), h('br', {}), h('span', { class: 'small muted' }, `${plural(item.totalJobs, '{n} callback', '{n} callbacks')} · ${relative(item.createdAt)}`)), runBadge(item.status)))),
    !run ? h('p', { class: 'muted small' }, t('Select a run to see each attempt.')) : run.jobs ? runDetail(endpoint, run) : loading());
}
function runDetail(endpoint, run) {
  return h('div', { class: 'stack' },
    h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('h2', {}, titleOf(run)), h('div', { class: 'small muted' }, stamp(run.createdAt))), runBadge(run.status),
      !run.pendingJobs && button(t('Send again'), () => mutate(async () => { const next = await api.post(`/event-runs/${run.id}/again`); await Promise.all([openRun(next.id), loadRuns(endpoint.id)]); }), { small: true, icon: 'replay' }),
      run.pendingJobs > 0 && button(t('Cancel the rest'), () => confirm({ title: t('Cancel the rest?'), text: plural(run.pendingJobs, '{n} callback will not be sent.', '{n} callbacks will not be sent.'), action: t('Cancel the rest'), danger: true, run: () => mutate(async () => { await api.post(`/event-runs/${run.id}/cancel`); await Promise.all([openRun(run.id), loadRuns(endpoint.id)]); }) }), { small: true, kind: 'danger' })),
    run.jobs.map((job) => h('div', { key: job.id, class: 'card stack tight' },
      h('div', { class: 'row wrap' }, h('h3', { class: 'grow' }, job.eventName, job.repeatIndex > 0 && h('span', { class: 'muted' }, ` · ${t('time {n}', { n: job.repeatIndex + 1 })}`)), job.responseStatus && status(job.responseStatus), runBadge(job.status)),
      job.lastError && h('p', { class: 'small t-danger break' }, whyNoAnswer(job.lastError, ((job.attempts || [])[0] || {}).requestUrl) || job.lastError),
      (job.attempts || []).map((attempt) => h('details', { key: attempt.attemptNo }, h('summary', { class: 'small' }, t('Attempt {n}', { n: attempt.attemptNo }), ' · ', attempt.responseStatus ? status(attempt.responseStatus) : attempt.error || '', ' · ', duration(attempt.durationMs)),
        h('div', { class: 'stack tight', style: 'margin-top:8px' }, h('div', { class: 'mono break' }, `${attempt.requestMethod || ''} ${attempt.requestUrl || ''}`), attempt.error && h('div', { class: 'small t-danger break' }, attempt.error), attempt.responseBody && h('div', { class: 'small strong' }, t('Answer')), attempt.responseBody && code(attempt.responseBody, { short: true, id: `att-${job.id}-${attempt.attemptNo}` })))))),
    h('div', {}, button(t('Close'), () => set({ run: null }), { small: true, kind: 'ghost' })));
}
