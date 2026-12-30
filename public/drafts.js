// Editable copies of realtime scripts, steps and GraphQL fixtures. Cards edit
// these objects in place, so a reload must not replace one the user changed.
const text = (value) => (typeof value === 'string' ? value : JSON.stringify(value == null ? {} : value, null, 2));

export function actionDraft(action = {}) {
  return { type: action.type || 'send', event: action.event || '', payloadText: text(action.payload), delayMs: action.delayMs || 0, code: action.code || 1000, reason: action.reason || '' };
}

function snapshot(item) {
  return JSON.stringify(item, (key, value) => (key === '_saved' || key === 'steps' ? undefined : value));
}
function track(item) { item._saved = snapshot(item); return item; }

export function isDirty(item) { return !!item && item._saved !== undefined && item._saved !== snapshot(item); }
// Call after the server accepted this draft, so the next load may replace it.
export function markSaved(item) { if (item) delete item._saved; }

function stepDraft(step) {
  const match = step.match || {};
  return track({ ...step, matchText: match.payload != null ? JSON.stringify(match.payload, null, 2) : match.text || '', actions: (step.actions || []).map(actionDraft) });
}
export function scriptDraft(script) {
  return track({ ...script, connectActions: (script.connectActions || []).map(actionDraft), steps: (script.steps || []).map(stepDraft) });
}
export function fixtureDraft(fixture) {
  return track({
    ...fixture,
    variablesText: fixture.variablesMatch == null ? '' : JSON.stringify(fixture.variablesMatch, null, 2),
    responseText: JSON.stringify(fixture.response || {}, null, 2),
    eventsText: JSON.stringify(fixture.subscriptionEvents || [], null, 2),
  });
}

const keep = (current, next) => next.map((item) => {
  const mine = (current || []).find((old) => old.id === item.id);
  return isDirty(mine) ? mine : item;
});

export function mergeScripts(current, loaded) {
  return (loaded || []).map((raw) => {
    const next = scriptDraft(raw);
    const mine = (current || []).find((old) => old.id === next.id);
    if (!mine) return next;
    const steps = keep(mine.steps, next.steps);
    return isDirty(mine) ? Object.assign(mine, { steps }) : { ...next, steps };
  });
}
export function mergeFixtures(current, loaded) { return keep(current, (loaded || []).map(fixtureDraft)); }
