// What an agent may do. Each scope is allowed, asks the person first, or is off.
export const SCOPES = [
  { id: 'read', label: 'See endpoints, settings and statistics' },
  { id: 'read:payload', label: 'Read captured bodies and headers' },
  { id: 'build', label: 'Create and edit mocks, rules, scripts and tests' },
  { id: 'run', label: 'Run tests against Sidegate and this computer' },
  { id: 'external', label: 'Send data to other addresses' },
  { id: 'secrets:write', label: 'Set credentials, and run tests that use them' },
  { id: 'delete', label: 'Delete endpoints and history' },
  { id: 'exposure', label: 'Publish on the internet' },
];
export const SCOPE_IDS = SCOPES.map((s) => s.id);
export const LEVELS = ['allow', 'ask', 'deny'];

const preset = (read, payload, build, run, external, secrets, remove, exposure) => Object.fromEntries(SCOPE_IDS.map((id, i) => [id, [read, payload, build, run, external, secrets, remove, exposure][i]]));
export const PRESETS = [
  { id: 'read', name: 'Read only', description: 'Looks at your setup, and cannot create or change anything. Asks before reading captured data.', scopes: preset('allow', 'ask', 'deny', 'deny', 'deny', 'deny', 'deny', 'deny') },
  { id: 'build', name: 'Build', description: 'Creates webhooks, mocks and tests, runs them, and reads what was captured. Asks before sending data out, setting secrets or deleting.', scopes: preset('allow', 'allow', 'allow', 'allow', 'ask', 'ask', 'ask', 'deny') },
  { id: 'full', name: 'Full', description: 'Everything. Still asks before publishing, deleting an endpoint or its history, and sending data to a new address.', scopes: preset('allow', 'allow', 'allow', 'allow', 'allow', 'allow', 'allow', 'ask') },
  { id: 'ask', name: 'Ask before changes', description: 'Reads everything, captured data too. Every change waits for you.', scopes: preset('allow', 'allow', 'ask', 'ask', 'ask', 'ask', 'ask', 'ask') },
];
export const PRESET_IDS = PRESETS.map((p) => p.id);
export const scopesFor = (id) => ({ ...(PRESETS.find((p) => p.id === id) || PRESETS[0]).scopes });

// Text from a webhook may try to steer the agent. Once it has read some, these
// need a person even where they are normally allowed.
const SENSITIVE_AFTER_READING = new Set(['external', 'secrets:write', 'delete']);

// → 'allow' | 'ask' | 'deny' for one call that needs several scopes.
export function decide(agent, scopes, { always = false } = {}) {
  let level = 'allow';
  for (const scope of scopes) {
    let own = agent.scopes[scope] || 'deny';
    if (own === 'allow' && agent.readPayload && SENSITIVE_AFTER_READING.has(scope)) own = 'ask';
    if (own === 'deny') return 'deny';
    if (own === 'ask') level = 'ask';
  }
  return always ? 'ask' : level;
}
