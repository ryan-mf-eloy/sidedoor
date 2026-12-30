// Which rows of a long list are on screen. Rows have fixed heights, so nothing
// is measured, and only what can be seen is in the page.

// items → [{ day, height } | { item, height }] with the offset of each.
export function layout(items, { row, header }) {
  const lines = [];
  let from = Infinity, to = -Infinity, offset = 0;
  const add = (line, height) => { lines.push({ ...line, offset, height }); offset += height; };
  for (const item of items) {
    if (item.receivedAt < from || item.receivedAt >= to) {
      const start = new Date(item.receivedAt);
      from = start.setHours(0, 0, 0, 0);
      to = start.setDate(start.getDate() + 1);
      add({ day: from }, header);
    }
    add({ item }, row);
  }
  return { lines, height: offset };
}

// First and last line to draw, with some spare ones for smooth scrolling.
export function visibleLines({ lines, height }, top, viewport, spare = 400) {
  let low = 0, high = lines.length;
  while (low < high) { const middle = (low + high) >> 1; if (lines[middle].offset + lines[middle].height <= top - spare) low = middle + 1; else high = middle; }
  let end = low;
  while (end < lines.length && lines[end].offset < top + viewport + spare) end++;
  const shown = lines.slice(low, end);
  return { shown, before: shown.length ? shown[0].offset : 0, after: shown.length ? height - shown.at(-1).offset - shown.at(-1).height : height };
}
