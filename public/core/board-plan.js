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
