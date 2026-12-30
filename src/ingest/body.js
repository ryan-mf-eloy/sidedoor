// Reads an ingest body with a per-request cap and a process-wide budget, so
// many half-finished uploads cannot exhaust memory.
export class BodyBudget {
  constructor(limit) { this.limit = limit; this.used = 0; }
}

export function readBody(req, cap, budget) {
  return new Promise((resolve) => {
    let size = 0;
    let held = 0;
    let chunks = [];
    let state = 'ok'; // ok | too_large | overloaded | aborted
    let done = false;
    const drop = (next) => { state = next; chunks = []; budget.used -= held; held = 0; };
    const finish = () => {
      if (done) return;
      done = true;
      const bytes = Buffer.concat(chunks);
      budget.used -= held;
      held = 0;
      resolve({ bytes, size, state });
    };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (state !== 'ok') return;
      if (size > cap) return drop('too_large');
      if (budget.used + chunk.length > budget.limit) return drop('overloaded');
      chunks.push(chunk);
      held += chunk.length;
      budget.used += chunk.length;
    });
    req.on('end', finish);
    const abort = () => { if (!done && !req.complete) { if (state === 'ok') drop('aborted'); finish(); } };
    req.on('error', abort);
    req.on('close', abort);
  });
}
