// Line diff. Shared leading/trailing lines are trimmed first, then an LCS runs
// on what is left. Above MAX_CELLS the middle is reported as one replaced block
// (rows.coarse === true) so comparing two huge bodies can never exhaust memory.
const MAX_CELLS = 4_000_000;

export function diffLines(aStr, bStr) {
  const a = String(aStr == null ? '' : aStr).split('\n');
  const b = String(bStr == null ? '' : bStr).split('\n');
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;

  const out = [];
  let an = 1, bn = 1;
  const ctx = (text) => out.push({ type: 'ctx', text, an: an++, bn: bn++ });
  const del = (text) => out.push({ type: 'del', text, an: an++, bn: '' });
  const add = (text) => out.push({ type: 'add', text, an: '', bn: bn++ });

  for (let k = 0; k < head; k++) ctx(a[k]);
  const m = a.length - head - tail;
  const n = b.length - head - tail;
  let i = 0, j = 0;
  if ((m + 1) * (n + 1) > MAX_CELLS) {
    out.coarse = true;
  } else if (m && n) {
    const w = n + 1;
    const dp = new Uint32Array((m + 1) * w);
    for (let y = m - 1; y >= 0; y--) {
      for (let x = n - 1; x >= 0; x--) {
        dp[y * w + x] = a[head + y] === b[head + x]
          ? dp[(y + 1) * w + x + 1] + 1
          : Math.max(dp[(y + 1) * w + x], dp[y * w + x + 1]);
      }
    }
    while (i < m && j < n) {
      if (a[head + i] === b[head + j]) { ctx(a[head + i]); i++; j++; }
      else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) { del(a[head + i]); i++; }
      else { add(b[head + j]); j++; }
    }
  }
  while (i < m) { del(a[head + i]); i++; }
  while (j < n) { add(b[head + j]); j++; }
  for (let k = a.length - tail; k < a.length; k++) ctx(a[k]);
  return out;
}

export function diffSummary(rows) {
  let add = 0, del = 0;
  for (const r of rows) { if (r.type === 'add') add++; else if (r.type === 'del') del++; }
  return { add, del };
}
