// Delivers an event the way providers really do: more than once, out of order,
// several at a time, again after an error, and now and then with a bad signature.
import { randomInt } from 'node:crypto';
import { renderEvent, sendProviderEvent } from './sendEvent.js';

const DEADLINE_MS = 55_000;
const MAX_SENDS = 1000;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export async function simulateDeliveries(ctx, { copies = 1, duplicates = 0, shuffle = false, concurrency = 1, retries = 0, retryDelayMs = 500, badSignatures = 0, signal, keep = false, ...event }) {
  const until = Date.now() + DEADLINE_MS;
  const attempts = [];
  let signed = false;
  // Each event has its own content, the same in every copy, known beforehand so
  // that copies can really arrive at the same moment.
  const bodies = Array.from({ length: copies + 1 }, () => renderEvent(event).payload);
  let queue = [];
  for (let n = 1; n <= copies; n++) for (let copy = 0; copy <= duplicates; copy++) queue.push({ event: n, copy });
  for (let i = 0; i < badSignatures; i++) queue.push({ event: 0, copy: i, tamper: true });
  if (shuffle) for (let i = queue.length - 1; i > 0; i--) { const j = randomInt(i + 1); [queue[i], queue[j]] = [queue[j], queue[i]]; }
  const dropped = Math.max(0, queue.length - MAX_SENDS);
  queue = queue.slice(0, MAX_SENDS);
  const unsent = [];
  const deliver = async (item) => {
    for (let attempt = 1; attempt <= retries + 1; attempt++) {
      if (signal && signal.aborted) return;
      if (Date.now() >= until) { if (attempt === 1) unsent.push(item); return; }
      const sent = await sendProviderEvent(ctx, { ...event, tamper: item.tamper, body: bodies[item.event], literal: true });
      const accepted = sent.ok && sent.status >= 200 && sent.status < 300;
      signed ||= sent.signed;
      attempts.push({ order: attempts.length + 1, event: item.event, duplicate: item.copy > 0 && !item.tamper, badSignature: !!item.tamper, attempt, status: sent.status, error: sent.error, durationMs: sent.durationMs, requestId: sent.requestId, outcome: sent.outcome });
      if (accepted || item.tamper || attempt > retries) return;
      await sleep(Math.min(retryDelayMs * 2 ** (attempt - 1), Math.max(0, until - Date.now())));
    }
  };
  const worker = async () => { for (let item = queue.shift(); item; item = queue.shift()) await deliver(item); };
  await Promise.all(Array.from({ length: concurrency }, worker));

  const good = attempts.filter((a) => !a.badSignature);
  const times = attempts.map((a) => a.durationMs).sort((a, b) => a - b);
  const delivered = new Set(good.filter((a) => a.status >= 200 && a.status < 300).map((a) => a.event));
  return {
    events: copies, delivered: delivered.size, sends: attempts.length, retried: attempts.filter((a) => a.attempt > 1).length, signed,
    badSignaturesAccepted: attempts.filter((a) => a.badSignature && a.status >= 200 && a.status < 300).length,
    ...(keep ? { sent: bodies.slice(1, 21) } : {}), medianMs: times[Math.floor(times.length / 2)] ?? null, slowestMs: times.at(-1) ?? null, notSent: dropped + unsent.length, attempts: attempts.slice(0, 500),
  };
}
