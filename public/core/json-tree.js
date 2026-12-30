// Reads JSON into a tree that keeps every token as it was written: long numbers,
// repeated keys and their order. Not recursive, because captured content can be
// nested thousands of levels deep. Returns null when the text is not JSON.
const SPACE = /[\t\n\r ]*/y;
const TOKEN = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;

export function parseTree(text) {
  let at = 0;
  const skip = () => { SPACE.lastIndex = at; SPACE.test(text); at = SPACE.lastIndex; };
  const token = () => { TOKEN.lastIndex = at; const match = TOKEN.exec(text); if (!match) return null; at = TOKEN.lastIndex; return match[0]; };
  const stack = [];
  let root = null;
  let key = null;
  for (;;) {
    skip();
    const open = text[at];
    let node;
    if (open === '{' || open === '[') { at++; node = { kind: open, items: [], text: '' }; }
    else { const value = token(); if (value === null) return null; node = { kind: 'value', items: null, text: value }; }
    const parent = stack.at(-1);
    if (parent) parent.items.push({ key, node }); else root = node;
    let descended = false;
    if (node.items) {
      skip();
      if (text[at] === (node.kind === '{' ? '}' : ']')) at++;
      else { stack.push(node); descended = true; }
    }
    // After a value: close what ends here, or go on to the next item.
    while (!descended) {
      const current = stack.at(-1);
      skip();
      if (!current) return at === text.length ? root : null;
      if (text[at] === ',') { at++; break; }
      if (text[at] !== (current.kind === '{' ? '}' : ']')) return null;
      at++;
      stack.pop();
    }
    key = null;
    if (stack.at(-1).kind === '{') {
      skip();
      key = text[at] === '"' ? token() : null;
      skip();
      if (key === null || text[at] !== ':') return null;
      at++;
    }
  }
}

// data.items[0]["odd key"]
export function pathOf(steps) {
  return steps.map((step) => {
    if (typeof step === 'number') return `[${step}]`;
    const name = JSON.parse(step);
    return /^[A-Za-z_$][\w$]*$/.test(name) ? `.${name}` : `[${step}]`;
  }).join('').replace(/^\./, '');
}
