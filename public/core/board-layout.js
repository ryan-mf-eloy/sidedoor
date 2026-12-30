// How large the cards of a workflow are and where they go when nobody has placed them.
// The server uses this file too: a workflow made by an agent is laid out before anyone
// has opened it. Time runs down, from one test to the next; what a test calls stands to
// the right of it.

export const SIZE = { test: 288, endpoint: 256, place: 232, note: 224, head: 56, row: 30, pad: 8, noteHeight: 120, more: 14, rows: 12, grid: 8 };
const GAP = { row: 72, column: 56, side: 136, stack: 32 };
const START = 40;

const snap = (n) => Math.round(n / SIZE.grid) * SIZE.grid;
// The lines a card shows, and how many more there are.
export function linesOf(node, content) {
  const all = !content ? [] : node.kind === 'test' ? content.steps : node.kind === 'endpoint' ? content.routes : [];
  if (node.open === false || !all.length) return { shown: [], left: 0 };
  return all.length <= SIZE.rows + 1 ? { shown: all, left: 0 } : { shown: all.slice(0, SIZE.rows), left: all.length - SIZE.rows };
}
export const widthOf = (node) => (node.kind === 'note' && node.w) || SIZE[node.kind];
export function heightOf(node, content) {
  if (node.kind === 'note') return node.h || SIZE.noteHeight;
  if (node.kind === 'place') return SIZE.head;
  const { shown, left } = linesOf(node, content);
  return SIZE.head + (shown.length ? shown.length * SIZE.row + (left ? SIZE.row : 0) + SIZE.pad : 0);
}
// Middle of a line, from the top of its card; of the head when it is not shown.
export function lineAt(node, content, id) {
  const { shown, left } = linesOf(node, content);
  const at = shown.findIndex((item) => item.id === id);
  if (at >= 0) return SIZE.head + at * SIZE.row + SIZE.row / 2;
  return left && id ? SIZE.head + shown.length * SIZE.row + SIZE.row / 2 : SIZE.head / 2;
}
const boxOf = (node, contentOf) => ({ x: node.x, y: node.y, w: widthOf(node), h: heightOf(node, contentOf(node)) });
const touch = (a, b, gap = SIZE.grid * 2) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
export function boundsOf(nodes, contentOf) {
  const boxes = nodes.map((node) => boxOf(node, contentOf));
  if (!boxes.length) return { x: 0, y: 0, w: 0, h: 0 };
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return { x, y, w: Math.max(...boxes.map((box) => box.x + box.w)) - x, h: Math.max(...boxes.map((box) => box.y + box.h)) - y };
}

// → Map of id → { x, y }. edges: what the cards are connected by besides the links.
export function arrange(nodes, links, edges, contentOf) {
  const out = new Map();
  const tests = nodes.filter((node) => node.kind === 'test');
  const height = (node) => heightOf(node, contentOf(node));
  const into = (id) => links.filter((link) => link.to === id).map((link) => link.from);
  const next = (id) => links.filter((link) => link.from === id).map((link) => link.to);

  // Tests that are linked stand together; each group below the one before.
  const rank = new Map();
  const rankOf = (id, seen = []) => { if (!rank.has(id)) rank.set(id, seen.includes(id) ? 0 : Math.max(-1, ...into(id).map((from) => rankOf(from, [...seen, id]))) + 1); return rank.get(id); };
  for (const node of tests) rankOf(node.id);
  const groups = [];
  const seen = new Set();
  for (const node of tests) {
    if (seen.has(node.id)) continue;
    const group = [];
    const queue = [node.id];
    seen.add(node.id);
    while (queue.length) { const id = queue.shift(); group.push(tests.find((item) => item.id === id)); for (const other of [...into(id), ...next(id)]) if (!seen.has(other) && tests.some((item) => item.id === other)) { seen.add(other); queue.push(other); } }
    groups.push(group);
  }
  let top = START;
  let columns = 1;
  const column = new Map();
  for (const group of groups) {
    const last = Math.max(...group.map((node) => rank.get(node.id)));
    for (let level = 0; level <= last; level++) {
      const row = group.filter((node) => rank.get(node.id) === level);
      // Below the first test that leads to it, or as near as there is room.
      const wish = (node) => { const from = into(node.id).filter((id) => column.has(id)); return from.length ? Math.min(...from.map((id) => column.get(id))) : 0; };
      const taken = new Set();
      for (const node of row.sort((a, b) => wish(a) - wish(b))) { let at = wish(node); while (taken.has(at)) at++; taken.add(at); column.set(node.id, at); columns = Math.max(columns, at + 1); out.set(node.id, { x: START + at * (SIZE.test + GAP.column), y: snap(top) }); }
      if (row.length) top += Math.max(...row.map(height)) + GAP.row;
    }
  }

  // What they call, beside the lines that call it.
  const line = (id, row) => { const at = out.get(id); return at ? at.y + lineAt(nodes.find((node) => node.id === id), contentOf(nodes.find((node) => node.id === id)), row) : null; };
  let x = START + (tests.length ? columns * (SIZE.test + GAP.column) - GAP.column + GAP.side : 0);
  for (const kind of ['place', 'endpoint']) {
    const list = nodes.filter((node) => node.kind === kind);
    if (!list.length) continue;
    const middle = (node) => { const lines = edges.flatMap((edge) => (edge.to === node.id ? [line(edge.from, edge.row)] : edge.from === node.id ? [line(edge.to, edge.toRow)] : [])).filter((n) => n !== null); return lines.length ? lines.reduce((a, b) => a + b, 0) / lines.length : Infinity; };
    const wanted = new Map(list.map((node) => [node, middle(node)]));
    let y = START;
    for (const node of list.sort((a, b) => wanted.get(a) - wanted.get(b) || 0)) {
      const at = wanted.get(node) === Infinity ? y : Math.max(y, wanted.get(node) - height(node) / 2);
      out.set(node.id, { x, y: snap(at) });
      y = at + height(node) + GAP.stack;
    }
    x += SIZE[kind] + GAP.side;
  }
  // Notes in a column of their own, in the order they had.
  let y = START;
  for (const node of nodes.filter((item) => item.kind === 'note').sort((a, b) => (a.y ?? 0) - (b.y ?? 0))) { out.set(node.id, { x: out.size && (tests.length || x > START) ? x : START, y: snap(y) }); y += height(node) + GAP.stack; }
  return out;
}

// Gives a place to the cards that have none and leaves the others where they are.
export function placeNew(nodes, links, edges, contentOf) {
  const placed = nodes.filter((node) => Number.isFinite(node.x) && Number.isFinite(node.y));
  if (placed.length === nodes.length) return nodes;
  if (!placed.length) { const at = arrange(nodes, links, edges, contentOf); return nodes.map((node) => ({ ...node, ...at.get(node.id) })); }
  const fresh = nodes.filter((node) => !placed.includes(node));
  const order = { test: 0, place: 1, endpoint: 2, note: 3 };
  for (const node of [...fresh].sort((a, b) => order[a.kind] - order[b.kind])) {
    const same = placed.filter((item) => item.kind === node.kind);
    const all = boundsOf(placed, contentOf);
    const beside = edges.flatMap((edge) => (edge.to === node.id ? [placed.find((item) => item.id === edge.from)] : edge.from === node.id ? [placed.find((item) => item.id === edge.to)] : [])).filter(Boolean);
    let at;
    if (node.kind === 'test') {
      const from = links.filter((link) => link.to === node.id).map((link) => placed.find((item) => item.id === link.from)).find(Boolean);
      const tests = boundsOf(same.length ? same : placed, contentOf);
      at = from ? { x: from.x, y: from.y + heightOf(from, contentOf(from)) + GAP.row } : { x: tests.x, y: tests.y + tests.h + GAP.row };
    } else if (node.kind === 'note') at = { x: all.x + all.w + GAP.column, y: all.y };
    else {
      const source = beside.find((item) => item.kind === 'test') || beside[0];
      at = { x: same.length ? Math.max(...same.map((item) => item.x)) : Math.max(all.x + all.w + GAP.side, source ? source.x + widthOf(source) + GAP.side : 0), y: source ? source.y : all.y };
    }
    const next = { ...node, x: snap(at.x), y: snap(at.y) };
    // A test beside a taken place goes to its right, everything else below.
    for (let tries = 0; tries < 500; tries++) {
      const hit = placed.find((item) => touch(boxOf(next, contentOf), boxOf(item, contentOf)));
      if (!hit) break;
      if (node.kind === 'test' && links.some((link) => link.to === node.id)) next.x = snap(hit.x + widthOf(hit) + GAP.column); else next.y = snap(hit.y + heightOf(hit, contentOf(hit)) + GAP.stack);
    }
    placed.push(next);
  }
  return nodes.map((node) => placed.find((item) => item.id === node.id));
}
