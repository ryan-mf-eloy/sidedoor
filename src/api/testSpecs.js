// What the test routes accept. The steps themselves are checked by
// tests/definition.js, which also reads the short way of writing them.
import { anything, bool, int, list, nullable, obj, str, text } from '../lib/schema.js';

const none = obj({});
const definition = { type: 'object' };
const variable = obj({ name: str({ minLength: 1, maxLength: 100 }), value: anything(), secret: bool() }, ['name']);
const environment = { name: str({ minLength: 1, maxLength: 120 }), variables: list(variable, { maxItems: 500 }) };
export const testFields = {
  name: str({ minLength: 1, maxLength: 200 }), suite: str({ maxLength: 120 }), description: text({ maxLength: 5000 }), tags: anything(), enabled: bool(), variables: { type: 'object' }, data: nullable({ type: 'array' }),
  timeoutMs: anything(), timeout: anything(), retries: int(0, 10), everyMinutes: nullable(int(1, 43_200)), every: anything(), steps: { type: 'array' }, cleanup: { type: 'array' },
};
const names = (description) => list(str({ maxLength: 200 }), { maxItems: 1000, description });
export const selection = { testIds: names('Ids of tests'), names: names('Names of tests'), suites: names('Every test of these suites'), tags: names('Every test with one of these tags') };
export const runOptions = { ...selection, environment: str({ description: 'Name of the environment; the active one when left out' }), environmentId: nullable(str()), variables: { type: 'object', description: 'Values that win over all others' }, bail: bool({ description: 'Stop after the first test that fails' }), destinations: list(str({ maxLength: 500 }), { maxItems: 100, description: 'Origins outside this computer that the run may send to, such as https://api.example.com. No limit when left out' }), secrets: list(str({ maxLength: 100 }), { maxItems: 500, description: 'Secrets of the environment that the run may use, by name. All of them when left out' }) };
const source = { text: text({ maxLength: 30_000_000 }), workspaceId: str(), suite: str({ maxLength: 120 }), split: { type: 'string', enum: ['folder', 'request', 'collection'] } };

const test = (action, summary, body = none, extra = {}) => ({ summary, entity: 'test', action, body, ...extra });
const env = (action, summary, body = none, extra = {}) => ({ summary, entity: 'test-environment', action, body, ...extra });
export const TEST_ROUTES = {
  'GET /tests': { summary: 'Tests of a workspace with their last result, and its environments' },
  'GET /tests/:id': { summary: 'One test with its steps', owner: 'test' },
  'GET /tests/:id/source': { summary: 'One test as text, the way it is written in a file', owner: 'test' },
  'GET /tests/examples': { summary: 'Tests to start from' },
  'POST /tests/check': { summary: 'Check a test, or read one written as text, without saving it', body: obj({ definition, text: text() }) },
  'POST /tests': test('created', 'Create a test', obj({ ...testFields, workspaceId: str() }, ['name'])),
  'PATCH /tests/:id': test('updated', 'Change a test', obj({ ...testFields, baseVersion: int(1, Number.MAX_SAFE_INTEGER) }), { owner: 'test' }),
  'DELETE /tests/:id': test('deleted', 'Delete a test', none, { owner: 'test' }),
  'POST /tests/:id/allow': test('updated', 'Let a test that an agent wrote do everything it says', none, { owner: 'test' }),
  'POST /tests/:id/duplicate': test('created', 'Copy a test', none, { owner: 'test' }),
  'POST /tests/order': test('updated', 'Set the order of tests', obj({ ids: list(str(), { maxItems: 5000 }) }, ['ids'])),
  'POST /tests/examples/:id': test('created', 'Create a test from an example', obj({ workspaceId: str() })),
  'POST /tests/from-requests': test('created', 'Create a test from captured requests', obj({ requestIds: list(str(), { maxItems: 100, description: 'At least one' }), name: str({ maxLength: 200 }) }, ['requestIds'])),
  'POST /tests/import/preview': { summary: 'Read tests of another tool without creating anything', body: obj(source, ['text']) },
  'POST /tests/import': test('created', 'Create tests from a file of another tool', obj({ ...source, names: names('Only these'), unscheduled: bool({ description: 'Leave out when they would run by themselves' }) }, ['text'])),
  'POST /test-environments': env('created', 'Create an environment', obj({ ...environment, workspaceId: str() }, ['name'])),
  'PATCH /test-environments/:id': env('updated', 'Change an environment', obj(environment), { owner: 'test-environment' }),
  'POST /test-environments/:id/allow': env('updated', 'Let tests do everything in an environment that an agent wrote', none, { owner: 'test-environment' }),
  'DELETE /test-environments/:id': env('deleted', 'Delete an environment', none, { owner: 'test-environment' }),
  'PUT /test-environments/active': env('updated', 'Choose the environment that runs use', obj({ id: nullable(str()), workspaceId: str() }, [])),
  'POST /test-runs': { summary: 'Run tests, or a workflow', body: obj({ ...runOptions, workspaceId: str(), workflowId: str({ description: 'Run this workflow' }), workflow: str({ description: 'The same, by its name' }), nodeIds: names('Only these cards of the workflow'), definition: { type: 'object', description: 'A test to run without saving it' }, label: str({ maxLength: 200 }), trigger: { type: 'string', enum: ['manual', 'api', 'cli'] }, wait: bool({ description: 'Answer when the run is over, with its results' }) }) },
  'GET /test-runs': { summary: 'Runs, newest first' },
  'GET /test-runs/:id': { summary: 'One run and the result of each test', owner: 'test-run' },
  'GET /test-results/:id': { summary: 'Everything one test did in a run', owner: 'test-result' },
  'POST /test-runs/:id/cancel': { summary: 'Stop a run', body: none, owner: 'test-run' },
  'DELETE /test-runs/:id': { summary: 'Delete a run', entity: 'test-run', action: 'deleted', body: none, owner: 'test-run' },
  'GET /test-runs/:id/report': { summary: 'Download a run as HTML, JUnit or JSON', owner: 'test-run' },
};
