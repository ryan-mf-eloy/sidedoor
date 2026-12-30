// Persistent dispatcher for asynchronous scenario events. Deliveries of one run
// are strictly ordered; separate runs proceed side by side, with a limit per
// destination so that a slow one cannot hold up the others.
import { sendOutboundEvent } from './lib/outbound.js';

const MAX_ACTIVE = 8;
const MAX_PER_ORIGIN = 2;

export class EventDispatcher {
  constructor({ store, events, fetchImpl = globalThis.fetch, now = () => Date.now(), ctx = null } = {}) {
    this.store = store;
    this.events = events;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.ctx = ctx;
    this.started = false;
    this.stopped = false;
    this.timer = null;
    this.active = new Map(); // job id → { runId, origin, controller, done }
    this.failures = 0;
    this.lastError = null;
  }

  start() {
    if (this.started) return 0;
    this.started = true;
    this.stopped = false;
    const recovered = this.store.recoverEventJobs(this.now());
    this.wake();
    return recovered;
  }

  async stop() {
    this.stopped = true;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    for (const { controller } of this.active.values()) controller.abort();
    await Promise.all([...this.active.values()].map(({ done }) => done));
    this.started = false;
  }

  cancelRun(runId) {
    for (const item of this.active.values()) if (item.runId === runId) item.controller.abort();
    this.wake();
  }

  wake() {
    if (!this.started || this.stopped) return;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const now = this.now(); // one instant, so no job falls between the two queries
    let next;
    try {
      // A failed write can leave a claimed job marked as running; requeue it.
      if (this.failures && !this.active.size) this.store.recoverEventJobs(now);
      while (this.active.size < MAX_ACTIVE) {
        const full = [...Map.groupBy(this.active.values(), (item) => item.origin)].filter(([, items]) => items.length >= MAX_PER_ORIGIN).map(([origin]) => origin);
        const execution = this.store.claimDueEventJob(now, full);
        if (!execution) break;
        this.launch(execution);
      }
      next = this.store.nextEventJobAt(now);
      this.failures = 0;
      this.lastError = null;
    } catch (error) { return this.backOff(error); }
    if (next == null) return;
    this.timer = setTimeout(() => { this.timer = null; this.wake(); }, Math.min(Math.max(1, next - this.now()), 2 ** 31 - 1));
    if (this.timer.unref) this.timer.unref();
  }

  // A storage error (locked or full database) must not spin the event loop or
  // end the process: retry later, waiting longer each time.
  backOff(error) {
    this.failures++;
    this.lastError = String(error && error.message || error);
    // eslint-disable-next-line no-console
    console.error('[sidedoor] callback queue paused:', this.lastError);
    if (this.stopped || !this.started) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; this.wake(); }, Math.min(30_000, 250 * 2 ** Math.min(this.failures, 7)));
    if (this.timer.unref) this.timer.unref();
  }

  launch(execution) {
    const controller = new AbortController();
    const item = { runId: execution.run.id, origin: execution.event.request.origin, controller };
    this.active.set(execution.job.id, item);
    item.done = this.deliver(execution, controller.signal).then(() => null, (error) => error).then((error) => {
      this.active.delete(execution.job.id);
      if (this.stopped) return;
      if (error) this.backOff(error);
      else this.wake();
    });
  }

  async deliver(execution, signal) {
    const startedAt = this.now();
    let outcome;
    try {
      outcome = await sendOutboundEvent(execution.event, execution.run.context, {
        fetchImpl: this.fetchImpl, signal, now: this.now, deliveryId: execution.job.id, adminPort: this.ctx && this.ctx.adminPort,
      });
    } catch (error) {
      // sendOutboundEvent normally converts all operational failures to an
      // outcome. This guards the queue if a custom fetch stub throws.
      outcome = { ok: false, retryable: true, kind: 'network', error: String(error && error.message || error), durationMs: this.now() - startedAt };
    }
    // Leave the claimed job as "running" during shutdown. The next start
    // requeues it, which is the deliberate at-least-once boundary.
    if (this.stopped) return;
    const finishedAt = this.now();
    const run = this.store.recordEventAttempt(execution.job.id, { ...outcome, startedAt, finishedAt }, finishedAt);
    if (run && this.events) this.events.broadcast('delivery', { endpointId: execution.run.endpointId, run });
  }
}
