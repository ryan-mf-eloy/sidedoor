// What every admin route accepts and what it changes. Drives validation, change
// events, workspace checks, the OpenAPI document and the MCP tools, so a route
// cannot be added without describing it (test/api-contract.test.js).
import { anything, bool, headerMap, int, list, nullable, obj, oneOf, str, text } from '../lib/schema.js';
import { AUTH_METHODS } from '../lib/auth.js';
import { HMAC_ALGOS, HMAC_ENCODINGS, HMAC_PROVIDERS } from '../lib/hmac.js';
import { RULE_FIELDS, RULE_OPS } from '../lib/match.js';
import { LEVELS, PRESET_IDS } from '../mcp/policy.js';
import { TEST_ROUTES } from './testSpecs.js';
import { WORKFLOW_ROUTES } from './workflowSpecs.js';

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'QUERY'];
const PROTOCOLS = ['http', 'websocket', 'socketio', 'graphql'];
const WINDOWS = ['second', 'minute', 'hour'];
const MAX_DELAY_MS = 60_000;

const name = (extra) => str({ minLength: 1, maxLength: 120, ...extra });
const status = () => int(200, 599);
const secret = () => text({ maxLength: 16_384 });
const path = () => str({ pattern: '^/', maxLength: 2000, message: 'Must start with a slash' });
const jsonObject = (extra = {}) => ({ type: 'object', ...extra });
const direction = obj({ direction: oneOf(['up', 'down']) }, ['direction']);
const none = obj({});

export const authSchema = obj({
  enabled: bool(), method: oneOf(AUTH_METHODS), header: str(), token: secret(), apiKeyName: str(), apiKeyLoc: oneOf(['header', 'query']),
  user: secret(), pass: secret(), failStatus: status(),
});
export const hmacSchema = obj({
  enabled: bool(), provider: oneOf(HMAC_PROVIDERS), secret: secret(), previousSecret: secret(), algo: oneOf(HMAC_ALGOS), header: str(),
  encoding: oneOf(HMAC_ENCODINGS), prefix: str(), tolerance: int(0, 86_400 * 365), reject: bool(), payloadTemplate: str({ maxLength: 2000 }), timestampHeader: str(),
});
export const rateSchema = obj({
  enabled: bool(), limit: int(0, 1_000_000), window: oneOf(WINDOWS), key: oneOf(['ip', 'endpoint', 'header']), keyHeader: str(),
  burst: int(0, 1_000_000), status: status(), retryAfter: bool(),
});
export const forwardRule = obj({
  id: str(), enabled: bool(), field: oneOf(RULE_FIELDS), when: oneOf(RULE_FIELDS), key: str(), op: oneOf(RULE_OPS), value: text({ maxLength: 10_000 }),
  action: oneOf(['forward', 'drop', 'tag', 'respond', 'transform']),
  respondStatus: { anyOf: [status(), { type: 'string', enum: [''] }], message: 'Use a status from 200 to 599' }, respondBody: text(), transform: text(),
}, ['op', 'action']);
export const forwardOptions = obj({ path: bool(), query: bool(), timeoutMs: int(100, 120_000) });
export const retentionSchema = obj({ maxAgeDays: int(0, 36_500), maxRequests: int(0, 10_000_000), maxMegabytes: int(0, 1_000_000) });
const stateAction = obj({ op: oneOf(['set', 'add', 'merge', 'delete']), key: str({ minLength: 1, maxLength: 100 }), value: anything() }, ['op', 'key']);
// How a scenario acts beyond its fixed answer.
const behaviorSchema = obj({
  raw: bool(),
  delayMax: int(0, MAX_DELAY_MS), times: int(1, 1000), weight: { type: 'number', minimum: 0, maximum: 1000 },
  fault: nullable(oneOf(['close', 'reset', 'truncate', 'hang', 'slow', 'invalid-json'])), actions: list(stateAction, { maxItems: 50 }),
  stream: nullable(list(obj({ delayMs: int(0, MAX_DELAY_MS), event: str(), id: str(), data: anything() }), { maxItems: 1000 })),
});
export const selectionSchema = obj({ onEnd: oneOf(['repeat', 'stay', 'default']), key: str({ description: 'Keeps a separate position per value, for example params.id' }), random: bool() });
export const answerSchema = obj({ status: status(), headers: headerMap(), contentType: str(), body: text(), delay: int(0, MAX_DELAY_MS), handshake: nullable(oneOf(['meta', 'slack'])), verifyToken: str() });
export const validationSchema = obj({ schema: jsonObject(), reject: bool() }, ['schema']);
export const recordSchema = obj({ target: str({ maxLength: 8192 }), mode: oneOf(['off', 'record', 'fallback']) }, ['target']);
export const scenarioFields = {
  name: name(), status: status(), delay: int(0, MAX_DELAY_MS), headers: headerMap(), body: { anyOf: [text(), jsonObject(), { type: 'array' }], message: 'Must be text or JSON' },
  contentType: str(), active: bool(), routeId: str(), behavior: nullable(behaviorSchema),
};
export const matchRuleFields = { when: oneOf(RULE_FIELDS), key: str(), op: oneOf(RULE_OPS), value: text({ maxLength: 10_000 }), then: str(), enabled: bool(), routeId: str(), conditions: nullable(obj({ match: oneOf(['all', 'any']), items: list(obj({ when: oneOf(RULE_FIELDS), key: str(), op: oneOf(RULE_OPS), value: text({ maxLength: 10_000 }) }, ['when', 'op']), { maxItems: 20 }) })) };

const endpointCommon = {
  name: name(), slug: str(), method: oneOf(HTTP_METHODS), path: path(), pathMode: oneOf(['exact', 'prefix']),
  allowedMethods: nullable(list(oneOf(HTTP_METHODS), { maxItems: 10 })), mode: oneOf(['single', 'sequence']), selection: selectionSchema, answer: nullable(answerSchema), record: nullable(recordSchema), validation: nullable(validationSchema), failNext: int(0, 1000),
  projectId: nullable(str()), projectName: str({ maxLength: 120 }), protocol: oneOf(PROTOCOLS), realtime: jsonObject(), sdl: text({ maxLength: 500_000 }),
  forwardTarget: nullable(str({ maxLength: 8192 })), forwardOptions, retention: nullable(retentionSchema),
  hmac: hmacSchema, rate: rateSchema, rules: list(forwardRule, { maxItems: 100 }), ruleMatch: oneOf(['all', 'any']),
};
const createEndpoint = obj({
  ...endpointCommon, type: oneOf(['inspector', 'mock']), workspaceId: str(),
  auth: { anyOf: [oneOf(AUTH_METHODS), authSchema], message: `Use one of: ${AUTH_METHODS.join(', ')}` },
  authToken: secret(), authApiKeyName: str(), authApiKeyLoc: oneOf(['header', 'query']), authUser: secret(), authPass: secret(),
  validate: bool(), provider: oneOf(HMAC_PROVIDERS), hmacSecret: secret(),
  status: status(), delay: int(0, MAX_DELAY_MS), contentType: str(), body: scenarioFields.body, headers: headerMap(),
  scenarios: list(obj(scenarioFields, ['name']), { maxItems: 100 }),
}, ['type', 'name']);
const updateEndpoint = obj({ ...endpointCommon, auth: authSchema });

export const routeFields = { name: str({ maxLength: 120 }), methods: list(oneOf(HTTP_METHODS), { maxItems: 8 }), path: path(), pathMode: oneOf(['exact', 'prefix']), mode: oneOf(['single', 'sequence']), selection: selectionSchema, enabled: bool(), validation: nullable(validationSchema) };

export const workspaceFields = { name: name(), icon: str({ pattern: '^[a-zA-Z][a-zA-Z0-9-]{0,31}$', message: 'Unknown icon' }), color: str({ pattern: '^#[0-9a-fA-F]{6}$', message: 'Use a #rrggbb color' }) };
// These bodies are checked in depth by their own normalizers (lib/eventConfig.js
// and lib/realtime.js), which also report the failing field.
const asyncEvent = obj({ id: str(), name: str(), enabled: bool(), position: anything(), scenarioId: str(), createdAt: anything(), updatedAt: anything(), request: jsonObject(), schedule: jsonObject() });
const script = obj({ name: str(), enabled: bool(), connectActions: { type: 'array' } });
const step = obj({ match: jsonObject(), actions: { type: 'array' } });
export const fixtureFields = {
  name: str(), operationName: nullable(str()), documentHash: nullable(str()), operationType: oneOf(['query', 'mutation', 'subscription']),
  variablesMatch: anything(), response: anything(), subscriptionEvents: { type: 'array' }, delayMs: anything(), enabled: bool(),
};
const fixture = obj(fixtureFields);

const criteriaSchema = obj({
  method: oneOf(HTTP_METHODS), path: str({ maxLength: 2000 }), status: int(100, 599), outcome: str(), signature: oneOf(['valid', 'invalid', 'skipped']), scenarioId: str(),
  where: list(obj({ field: oneOf(RULE_FIELDS), key: str(), op: oneOf(RULE_OPS), value: text({ maxLength: 10_000 }) }, ['field']), { maxItems: 20 }),
});
const agentFields = { name: name(), preset: oneOf(PRESET_IDS), scopes: { type: 'object', additionalProperties: oneOf(LEVELS) }, workspaces: nullable(list(str(), { maxItems: 200 })), expiresInDays: nullable(int(1, 3650)) };

const read = (summary, extra = {}) => ({ summary, ...extra });
const write = (entity, action, summary, body = none, extra = {}) => ({ summary, entity, action, body, ...extra });

// owner: how the change is tied to an endpoint and workspace (see owner.js).
export const ROUTES = {
  'GET /state': read('Workspaces, counts and URLs for the UI'),
  'GET /version': read('Running version and instance'),
  'GET /openapi.json': read('This API as an OpenAPI document'),
  'POST /prefs/sidebar': { summary: 'Remember the sidebar state', body: obj({ collapsed: bool() }) },
  'GET /storage': read('Database size, limits and largest endpoints'),
  'PATCH /storage/retention': write('storage', 'updated', 'Change how long history is kept', retentionSchema),
  'POST /storage/compact': write('storage', 'updated', 'Return freed space to the disk'),
  'POST /storage/backup': write('storage', 'updated', 'Copy the database next to itself'),

  'GET /workspaces': read('List workspaces'),
  'POST /workspaces': write('workspace', 'created', 'Create a workspace', obj({ ...workspaceFields, activate: bool() }, ['name'])),
  'PATCH /workspaces/:id': write('workspace', 'updated', 'Rename or restyle a workspace', obj(workspaceFields), { owner: 'workspace' }),
  'DELETE /workspaces/:id': write('workspace', 'deleted', 'Delete a workspace and everything in it', none, { owner: 'workspace' }),
  'POST /workspaces/:id/activate': write('workspace', 'activated', 'Make a workspace the default one', none, { owner: 'workspace' }),
  'GET /workspaces/:id/projects': read('List projects', { owner: 'workspace' }),
  'POST /projects': write('project', 'created', 'Create a project', obj({ workspaceId: str(), name: name() }, ['name'])),
  'PATCH /projects/:id': write('project', 'updated', 'Rename a project', obj({ name: name() }, ['name']), { owner: 'project' }),
  'DELETE /projects/:id': write('project', 'deleted', 'Delete a project, keeping its endpoints', none, { owner: 'project' }),

  'GET /endpoints': read('List endpoints'),
  'POST /endpoints': write('endpoint', 'created', 'Create a webhook or mock', createEndpoint),
  'GET /endpoints/:id': read('One endpoint with its configuration', { owner: 'endpoint' }),
  'GET /endpoints/:id/secrets': read('Credentials of an endpoint in clear', { owner: 'endpoint' }),
  'PATCH /endpoints/:id': write('endpoint', 'updated', 'Change an endpoint', updateEndpoint, { owner: 'endpoint' }),
  'DELETE /endpoints/:id': write('endpoint', 'deleted', 'Delete an endpoint and its history', none, { owner: 'endpoint' }),

  'GET /endpoints/:id/realtime-sessions': read('List realtime sessions', { owner: 'endpoint' }),
  'GET /realtime-sessions/:id': read('One session with its transcript', { owner: 'session' }),
  'POST /realtime-sessions/:id/disconnect': write('session', 'updated', 'Close a live session', none, { owner: 'session' }),
  'DELETE /endpoints/:id/realtime-sessions': write('session', 'cleared', 'Clear ended sessions; with ?disconnect=1 also open ones, disconnecting their clients', none, { owner: 'endpoint' }),
  'POST /endpoints/:id/realtime-test': write('session', 'created', 'Run a scripted conversation', obj({ messages: { type: 'array', maxItems: 1000 }, query: text(), variables: anything(), operationName: nullable(str()), skipDelays: bool() }), { owner: 'endpoint' }),
  'GET /endpoints/:id/realtime-scripts': read('List conversation scripts', { owner: 'endpoint' }),
  'POST /endpoints/:id/realtime-scripts': write('script', 'created', 'Add a conversation script', script, { owner: 'endpoint' }),
  'PATCH /realtime-scripts/:id': write('script', 'updated', 'Change a script', script, { owner: 'script' }),
  'DELETE /realtime-scripts/:id': write('script', 'deleted', 'Delete a script', none, { owner: 'script' }),
  'POST /realtime-scripts/:id/move': write('script', 'updated', 'Reorder a script', direction, { owner: 'script' }),
  'POST /realtime-scripts/:id/steps': write('step', 'created', 'Add a script step', step, { owner: 'script' }),
  'PATCH /realtime-steps/:id': write('step', 'updated', 'Change a step', step, { owner: 'step' }),
  'DELETE /realtime-steps/:id': write('step', 'deleted', 'Delete a step', none, { owner: 'step' }),
  'POST /realtime-steps/:id/move': write('step', 'updated', 'Reorder a step', direction, { owner: 'step' }),

  'POST /graphql/validate': { summary: 'Check an SDL document', body: obj({ sdl: text({ maxLength: 500_000 }) }) },
  'GET /endpoints/:id/graphql/schema': read('The SDL of a GraphQL endpoint', { owner: 'endpoint' }),
  'PUT /endpoints/:id/graphql/schema': write('schema', 'updated', 'Replace the SDL', obj({ sdl: text({ maxLength: 500_000 }) }, ['sdl']), { owner: 'endpoint' }),
  'GET /endpoints/:id/graphql/fixtures': read('List GraphQL fixtures', { owner: 'endpoint' }),
  'POST /endpoints/:id/graphql/fixtures': write('fixture', 'created', 'Add a fixture', fixture, { owner: 'endpoint' }),
  'PATCH /graphql-fixtures/:id': write('fixture', 'updated', 'Change a fixture', fixture, { owner: 'fixture' }),
  'DELETE /graphql-fixtures/:id': write('fixture', 'deleted', 'Delete a fixture', none, { owner: 'fixture' }),
  'POST /graphql-fixtures/:id/move': write('fixture', 'updated', 'Reorder a fixture', direction, { owner: 'fixture' }),

  'POST /endpoints/:id/routes': write('route', 'created', 'Add a route to a mock server', obj({ ...routeFields, scenarios: list(obj(scenarioFields, ['name']), { maxItems: 100 }) }, ['methods', 'path']), { owner: 'endpoint' }),
  'PATCH /routes/:id': write('route', 'updated', 'Change a route', obj(routeFields), { owner: 'route' }),
  'DELETE /routes/:id': write('route', 'deleted', 'Delete a route with its scenarios', none, { owner: 'route' }),
  'GET /endpoints/:id/state': read('Values a mock remembers', { owner: 'endpoint' }),
  'PUT /endpoints/:id/state': write('state', 'updated', 'Replace the remembered values', obj({ values: jsonObject() }, ['values']), { owner: 'endpoint' }),
  'POST /endpoints/:id/reset': write('state', 'updated', 'Forget values, positions in sequences and, if asked, history', obj({ history: bool() }), { owner: 'endpoint' }),
  'POST /import/preview': { summary: 'Read an OpenAPI, Postman, HAR or curl document without creating anything', body: obj({ text: text({ maxLength: 20_000_000 }), name: name() }, ['text']) },
  'POST /import': write('endpoint', 'created', 'Create a mock server from a document', obj({ text: text({ maxLength: 20_000_000 }), name: name(), slug: str(), workspaceId: str(), projectName: str({ maxLength: 120 }), routes: list(str(), { maxItems: 500, description: 'Only these, written as "GET /path"' }) }, ['text'])),
  'GET /config': read('Endpoints of a workspace as a configuration file'),
  'POST /config/diff': { summary: 'What applying a configuration file would change', body: obj({ text: text({ maxLength: 20_000_000 }), workspaceId: str(), prune: bool(), variables: headerMap() }, ['text']) },
  'POST /config/apply': write('workspace', 'updated', 'Apply a configuration file', obj({ text: text({ maxLength: 20_000_000 }), workspaceId: str(), prune: bool(), variables: headerMap() }, ['text'])),
  'GET /packs': read('Ready-made servers'),
  'POST /packs/:id': write('workspace', 'updated', 'Add a ready-made server', obj({ workspaceId: str() })),
  'GET /search': read('Endpoints and requests that mention a text'),
  'GET /saved-filters': read('Saved searches'),
  'PUT /saved-filters': write('saved-filter', 'updated', 'Replace the saved searches', obj({ filters: list(obj({ name: name(), endpointId: str(), query: jsonObject() }, ['name', 'query']), { maxItems: 100 }) }, ['filters'])),
  'POST /events/simulate': { summary: 'Deliver an event repeatedly, out of order, with retries and bad signatures', body: obj({
    provider: str(), type: str(), endpointId: str(), target: str({ maxLength: 8192 }), body: text(), headers: headerMap(), secret: secret(),
    copies: int(1, 200), duplicates: int(0, 10), shuffle: bool(), concurrency: int(1, 20), retries: int(0, 10), retryDelayMs: int(0, 30_000), badSignatures: int(0, 20),
  }) },
  'GET /events/catalog': read('Sample events by provider'),
  'POST /events/send': write('event', 'created', 'Send a provider event to an endpoint or address', obj({
    provider: str(), type: str(), endpointId: str(), target: str({ maxLength: 8192 }), body: text(), headers: headerMap(), query: jsonObject(), secret: secret(), sign: bool(), method: oneOf(HTTP_METHODS), path: str({ maxLength: 2000 }), authenticate: bool(),
  })),

  'POST /endpoints/:id/scenarios': write('scenario', 'created', 'Add a response scenario', obj(scenarioFields, ['name']), { owner: 'endpoint' }),
  'PATCH /scenarios/:id': write('scenario', 'updated', 'Change a scenario', obj(scenarioFields), { owner: 'scenario' }),
  'DELETE /scenarios/:id': write('scenario', 'deleted', 'Delete a scenario', none, { owner: 'scenario' }),
  'POST /scenarios/:id/activate': write('scenario', 'updated', 'Make a scenario the active one', none, { owner: 'scenario' }),
  'GET /scenarios/:id/events': read('List async callbacks', { owner: 'scenario' }),
  'POST /scenarios/:id/events': write('async-event', 'created', 'Add an async callback', asyncEvent, { owner: 'scenario' }),
  'PATCH /scenario-events/:id': write('async-event', 'updated', 'Change an async callback', asyncEvent, { owner: 'scenario-event' }),
  'DELETE /scenario-events/:id': write('async-event', 'deleted', 'Delete an async callback', none, { owner: 'scenario-event' }),
  'POST /scenario-events/:id/move': write('async-event', 'updated', 'Reorder an async callback', direction, { owner: 'scenario-event' }),
  'POST /scenarios/:id/event-runs/test': write('run', 'created', 'Send the callbacks of a scenario now', obj({ request: jsonObject(), response: jsonObject() }), { owner: 'scenario' }),
  'GET /endpoints/:id/event-runs': read('List callback runs', { owner: 'endpoint' }),
  'GET /event-runs/:id': read('One callback run with its attempts', { owner: 'run' }),
  'POST /event-runs/:id/again': write('run', 'created', 'Send the callbacks of a run once more', none, { owner: 'run' }),
  'POST /event-runs/:id/cancel': write('run', 'updated', 'Cancel what is left of a run', none, { owner: 'run' }),

  'POST /endpoints/:id/match-rules': write('match-rule', 'created', 'Add a matching rule', obj(matchRuleFields, ['then']), { owner: 'endpoint' }),
  'PATCH /match-rules/:id': write('match-rule', 'updated', 'Change a matching rule', obj(matchRuleFields), { owner: 'match-rule' }),
  'DELETE /match-rules/:id': write('match-rule', 'deleted', 'Delete a matching rule', none, { owner: 'match-rule' }),
  'POST /match-rules/:id/move': write('match-rule', 'updated', 'Reorder a matching rule', direction, { owner: 'match-rule' }),

  'GET /endpoints/:id/requests': read('Captured requests, oldest first, with bodies', { owner: 'endpoint' }),
  'GET /endpoints/:id/requests/page': read('Captured requests, newest first, without bodies', { owner: 'endpoint' }),
  'DELETE /endpoints/:id/requests': write('request', 'cleared', 'Clear the history of an endpoint', none, { owner: 'endpoint' }),
  'POST /endpoints/:id/requests/verify': { summary: 'Check how many requests match', owner: 'endpoint', body: obj({ criteria: criteriaSchema, afterSeq: int(0, 1e12), exactly: int(0, 1e6), atLeast: int(0, 1e6), atMost: int(0, 1e6) }) },
  'POST /endpoints/:id/requests/wait': { summary: 'Wait for a matching request', owner: 'endpoint', body: obj({ criteria: criteriaSchema, afterSeq: int(0, 1e12), timeoutMs: int(0, 120_000) }) },
  'GET /requests/diff': read('Compare two requests'),
  'GET /requests/overview': read('Traffic over time'),
  'GET /requests/:id': read('One captured request', { owner: 'request' }),
  'PATCH /requests/:id': write('request', 'updated', 'Pin a request so that it is never cleaned up, or write a note on it', obj({ pinned: bool(), annotation: text({ maxLength: 10_000 }) }), { owner: 'request' }),
  'POST /endpoints/:id/requests/delete': write('request', 'deleted', 'Delete several requests', obj({ ids: list(str(), { maxItems: 1000 }) }, ['ids']), { owner: 'endpoint' }),
  'DELETE /requests/:id': write('request', 'deleted', 'Delete one request', none, { owner: 'request' }),
  'GET /requests/:id/body': read('The original bytes of a request body', { owner: 'request' }),
  'GET /requests/:id/replays': read('Earlier replays of a request', { owner: 'request' }),
  'POST /requests/:id/replay': write('replay', 'created', 'Send a request again', obj({
    target: str({ maxLength: 8192 }), method: oneOf(HTTP_METHODS), headers: headerMap(), body: text(), includeCredentials: bool(), resign: bool(),
  }), { owner: 'request' }),
  'GET /requests/:id/export': read('Download one request', { owner: 'request' }),
  'GET /endpoints/:id/requests/export': read('Download the history of an endpoint', { owner: 'endpoint' }),
  'GET /activity': read('Latest requests across endpoints'),

  ...TEST_ROUTES,
  ...WORKFLOW_ROUTES,

  'GET /agents': read('Connected agents'),
  'GET /agents/options': read('Permission presets and supported clients'),
  'GET /agents/audit': read('What agents did'),
  'POST /agents': { summary: 'Give an agent access', body: obj({ ...agentFields, client: str() }, ['name']) },
  'PATCH /agents/:id': { summary: 'Change or approve an agent', body: obj({ ...agentFields, approve: bool(), clearPayloadFlag: bool() }) },
  'POST /agents/:id/rotate': { summary: 'Replace the token of an agent', body: none },
  'DELETE /agents/:id': { summary: 'Revoke an agent', body: none },
  'POST /agents/stop': { summary: 'Pause or resume all agents', body: obj({ stopped: bool() }, ['stopped']) },
  'POST /agents/install': { summary: 'Add Sidegate to the configuration of a client', body: obj({ client: str(), agentId: str(), dryRun: bool() }, ['client']) },
  'GET /approvals': read('Requests waiting for a decision'),
  'POST /approvals/:id/decision': { summary: 'Approve or deny a request', body: obj({ decision: oneOf(['approve', 'approve_type', 'deny']) }, ['decision']) },
  'POST /pairing': { summary: 'Ask for access on behalf of a new agent', body: obj({ name: name(), client: str() }, ['name']) },

  'GET /funnel': read('Public exposure state'),
  'POST /funnel/refresh': { summary: 'Read the exposure state again', body: none },
  'POST /funnel/enable': write('funnel', 'updated', 'Expose the ingest port to the internet', obj({ provider: oneOf(['tailscale', 'cloudflare', 'ngrok']) })),
  'POST /funnel/disable': write('funnel', 'updated', 'Stop exposing the ingest port'),
  'GET /funnel/history': read('Exposure history'),
};
