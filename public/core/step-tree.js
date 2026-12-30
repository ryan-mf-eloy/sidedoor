// How the steps of a test hang together: one after another, side by side, or in a loop.
// Steps side by side are the lanes of a group; a lane is one step, or a plain group with
// several. Everything here changes a draft (see test-drafts.js) and keeps it tidy, so
// that no empty lane and no group of one is left behind.
import { at, findStep, stepDraft, walkSteps } from './test-drafts.js';

export const isTogether = (step) => step.type === 'group' && step.parallel && step.repeat === 'once';
const bare = (step) => !step.name.trim() && step.enabled && !step.delayMs && !step.continueOnFailure && !step.when && !step.retry && !step.checks.length && !step.save.length;
// Several steps that only stand below each other: shown as a lane, without a frame.
export const isLane = (step) => step.type === 'group' && !step.parallel && step.repeat === 'once' && bare(step);
const laneOf = (steps) => Object.assign(stepDraft({ type: 'group', steps: [] }), { steps });
export const togetherOf = (lanes) => Object.assign(stepDraft({ type: 'group', parallel: true, steps: [] }), { steps: lanes });

// The groups around a step, from the outside in: [{ step, path, … }].
export const around = (draft, path) => [...walkSteps(draft)].filter((item) => path.startsWith(`${item.path}.steps.`));
const holderOf = (draft, found) => around(draft, found.path).at(-1) || null;
const lanesOf = (step) => (isTogether(step) ? step.steps : [step]);

// side: before or after the target, or left or right of it: then they run together.
export function putStep(draft, step, target, side) {
  const found = findStep(draft, target);
  if (!found) return false;
  const list = at(draft, found.list);
  const holder = holderOf(draft, found);
  const inLane = !!holder && isTogether(holder.step);
  const later = side === 'after' || side === 'right' ? 1 : 0;
  if (side === 'left' || side === 'right') {
    if (isTogether(found.step)) found.step.steps.splice(later ? found.step.steps.length : 0, 0, ...lanesOf(step));
    else if (inLane) list.splice(found.index + later, 0, ...lanesOf(step));
    else list[found.index] = togetherOf(later ? [found.step, ...lanesOf(step)] : [...lanesOf(step), found.step]);
  } else if (inLane && !isLane(found.step)) list[found.index] = laneOf(later ? [found.step, step] : [step, found.step]);
  else list.splice(found.index + later, 0, step);
  return true;
}
export function placeStep(draft, id, target, side) {
  const from = findStep(draft, id);
  const to = findStep(draft, target);
  if (!from || !to || id === target || to.path.startsWith(`${from.path}.`)) return false;
  at(draft, from.list).splice(from.index, 1);
  putStep(draft, from.step, target, side);
  tidy(draft);
  return true;
}
// At the end of a list, given by its path, or as another lane of a group.
export function appendStep(draft, step, list) { at(draft, list).push(step); }
export function sendTo(draft, id, list, index = Infinity) {
  const from = findStep(draft, id);
  if (!from || `${list}.`.startsWith(`${from.path}.`)) return false;
  // Its place may move when the step goes, so the list is held on to, not its path.
  const target = at(draft, list);
  at(draft, from.list).splice(from.index, 1);
  target.splice(index, 0, from.step);
  tidy(draft);
  return true;
}
export function removeStep(draft, id) {
  const found = findStep(draft, id);
  if (!found) return false;
  at(draft, found.list).splice(found.index, 1);
  tidy(draft);
  return true;
}
// Takes a group away and leaves what is in it, one after another.
export function ungroup(draft, id) {
  const { step, list, index } = findStep(draft, id);
  at(draft, list).splice(index, 1, ...step.steps.flatMap((child) => (isLane(child) ? child.steps : [child])));
  tidy(draft);
}

// With the keyboard. Up and down: along the list, and out of a group at its end. Left and
// right: among the lanes; to the right also into one with the step above.
export function nudge(draft, id, key) {
  const found = findStep(draft, id);
  if (!found) return false;
  const list = at(draft, found.list);
  const holder = holderOf(draft, found);
  const inLane = !!holder && isTogether(holder.step);
  const by = { up: -1, down: 1, left: -1, right: 1 }[key];
  const next = list[found.index + by];
  if (key === 'left' || key === 'right') {
    // The lane it belongs to, when there is more than this step in it.
    const [lane, block] = inLane ? [found, holder] : holder && isLane(holder.step) ? [holder, holderOf(draft, holder)] : [];
    if (block && isTogether(block.step)) { const lanes = block.step.steps; if (!lanes[lane.index + by]) return false; lanes.splice(lane.index + by, 0, ...lanes.splice(lane.index, 1)); return true; }
    return key === 'right' && found.index > 0 && placeStep(draft, id, list[found.index - 1].id, 'right');
  }
  if (!inLane && next) { list.splice(found.index + by, 0, ...list.splice(found.index, 1)); return true; }
  if (!holder) return false;
  const outer = !inLane && isLane(holder.step) && holderOf(draft, holder);
  return placeStep(draft, id, (outer || holder).step.id, by < 0 ? 'before' : 'after');
}

// From the inside out: a lane with one step is that step, a block with one lane is no
// block. What has a name or a condition of its own is kept, whatever is in it.
export function tidy(draft) {
  const clean = (steps, inBlock) => steps.flatMap((step) => {
    if (step.type !== 'group') return [step];
    step.steps = clean(step.steps, isTogether(step));
    if (isLane(step) && inBlock) return step.steps.length > 1 ? [step] : step.steps;
    if (isTogether(step) && bare(step) && step.steps.length < 2) return step.steps.flatMap((lane) => (isLane(lane) ? lane.steps : [lane]));
    return [step];
  });
  for (const key of ['steps', 'cleanup']) draft[key] = clean(draft[key], false);
}

// Steps that use what another one saves at the same time: it may not be there yet.
// known: names that have a value before. → Map(id → { name, by })
export function clashes(draft, known = []) {
  const out = new Map();
  const saves = (step) => [...step.save.map((item) => item.name.trim()), ...(step.type === 'set' ? step.values.map((item) => item.name.trim()) : []), ...(step.steps || []).flatMap(saves)].filter(Boolean);
  const uses = (step) => { const { steps: _steps, ...own } = step; return new Set([...JSON.stringify(own).matchAll(/\{\{\s*([A-Za-z_][\w-]*)/g)].map((found) => found[1])); };
  const flat = (step) => [step, ...(step.steps || []).flatMap(flat)];
  const visit = (steps, before) => {
    const names = new Set(before);
    for (const step of steps) {
      if (isTogether(step)) {
        for (const lane of step.steps) {
          const own = new Set(saves(lane));
          for (const other of step.steps) if (other !== lane) for (const name of saves(other)) if (!names.has(name) && !own.has(name)) for (const item of flat(lane)) if (!out.has(item.id) && uses(item).has(name)) out.set(item.id, { name, by: flat(other).find((one) => saves({ ...one, steps: [] }).includes(name)) });
          visit([lane], names);
        }
      } else if (step.steps) visit(step.steps, names);
      for (const name of saves(step)) names.add(name);
    }
  };
  visit(draft.steps, known);
  return out;
}
