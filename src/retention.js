// Keeps stored history within its limits, in small batches so traffic is never
// held up by a clean-up.
const INTERVAL_MS = 60_000;

export function startRetention(store) {
  let stopped = false;
  let timer = null;
  const round = () => {
    if (stopped) return;
    let removed = 0;
    try { removed = store.purgeExpired(); }
    catch (error) {
      // eslint-disable-next-line no-console
      console.error('[sidedoor] clean-up failed:', error && error.message || error);
    }
    timer = setTimeout(round, removed ? 25 : INTERVAL_MS);
    timer.unref();
  };
  timer = setTimeout(round, 1_000);
  timer.unref();
  return () => { stopped = true; clearTimeout(timer); };
}
