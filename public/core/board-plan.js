// In which order the tests of a workflow run, and whether one gets its turn. They run
// one after another: tests share the mocks and webhooks of the app. The server decides
// by it, and the canvas shows it.

// From top to bottom and from left to right, but never before what leads to it.
export function inOrder(nodes, links) {
  const tests = nodes.filter((node) => node.kind === 'test');
  const waits = new Map(tests.map((node) => [node.id, links.filter((link) => link.to === node.id).length]));
  const out = [];
  const ready = tests.filter((node) => !waits.get(node.id));
  const place = (node) => [node.y ?? 0, node.x ?? 0];
  while (ready.length) {
    ready.sort((a, b) => place(a)[0] - place(b)[0] || place(a)[1] - place(b)[1]);
    const node = ready.shift();
    out.push(node);
    for (const link of links) if (link.from === node.id) { const left = waits.get(link.to) - 1; waits.set(link.to, left); if (!left) ready.push(tests.find((item) => item.id === link.to)); }
  }
  return out;
}
// This card and everything that comes after it.
export function after(id, links) {
  const out = new Set([id]);
  for (const start of out) for (const link of links) if (link.from === start) out.add(link.to);
  return [...out];
}

// links: those that lead to it. done: id → 'passed' | 'failed' | 'not_run'.
// An arrow from a test that had no turn says nothing, so two branches can meet again.
export function verdict(node, links, done, nameOf) {
  if (!links.length) return { go: true };
  const said = links.map((link) => { const status = done.get(link.from); return { link, status, says: !status || status === 'not_run' ? null : link.when === 'always' || link.when === status }; });
  const yes = said.some((item) => item.says);
  const no = said.filter((item) => item.says === false);
  if (yes && (node.needs === 'any' || !no.length)) return { go: true };
  const [{ link, status } = {}] = no;
  if (!link) return { go: false, why: `Not reached: “${nameOf(links[0].from)}” did not run` };
  return { go: false, why: link.when === 'passed' ? `Only when “${nameOf(link.from)}” passes; it ${status}` : `Only when “${nameOf(link.from)}” fails; it ${status}` };
}

// Two people changed the same workflow, or a person and an agent. base: what both began
// with. → theirs with my changes put in, card by card and field by field.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fields = (base, mine, theirs) => Object.fromEntries([...new Set([...Object.keys(theirs), ...Object.keys(mine)])].map((key) => [key, same(mine[key], base[key]) ? theirs[key] : mine[key]]).filter(([, value]) => value !== undefined));
function entries(base, mine, theirs, keyOf) {
  const by = (list) => new Map(list.map((item) => [keyOf(item), item]));
  const [before, own] = [by(base), by(mine)];
  const other = new Set(theirs.map(keyOf));
  return [
    // What I took away stays away, also when it was changed there.
    ...theirs.filter((item) => own.has(keyOf(item)) || !before.has(keyOf(item))).map((item) => { const key = keyOf(item); return own.has(key) ? fields(before.get(key) || {}, own.get(key), item) : item; }),
    ...mine.filter((item) => !other.has(keyOf(item)) && !before.has(keyOf(item))),
  ];
}
export function combine(base, mine, theirs) {
  if (same(base, mine)) return theirs;
  const { nodes: _nodes, links: _links, ...rest } = theirs;
  const nodes = entries(base.nodes, mine.nodes, theirs.nodes, (node) => node.id);
  const there = new Set(nodes.map((node) => node.id));
  const links = [];
  // An arrow of theirs and one of mine may only together go in a circle: theirs stays.
  for (const link of entries(base.links, mine.links, theirs.links, (item) => `${item.from} ${item.to}`)) if (there.has(link.from) && there.has(link.to) && !after(link.to, links).includes(link.from)) links.push(link);
  return { ...Object.fromEntries(Object.keys(rest).map((key) => [key, same(mine[key], base[key]) ? theirs[key] : mine[key]])), nodes, links };
}
