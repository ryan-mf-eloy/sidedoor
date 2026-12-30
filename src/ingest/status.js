// Final response statuses only: a 1xx answer leaves the client waiting.
export function clampStatus(value, fallback) {
  const n = parseInt(value, 10);
  return Number.isInteger(n) && n >= 200 && n <= 599 ? n : fallback;
}
