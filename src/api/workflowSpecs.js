// What the workflow routes accept. The cards themselves are read by
// workflows/definition.js, which also knows the short way of writing them.
import { bool, int, list, obj, str } from '../lib/schema.js';
import { workflowFields } from '../workflows/definition.js';

const none = obj({});
const ids = (description) => list(str({ maxLength: 200 }), { maxItems: 1000, description });
const show = ids('Cards to complete: whatever their tests and endpoints use gets a card as well');
const arrange = bool({ description: 'Put all cards in order' });
const workflow = (action, summary, body = none, extra = {}) => ({ summary, entity: 'workflow', action, body, ...extra });
export const WORKFLOW_ROUTES = {
  'GET /workflows': { summary: 'Workflows of a workspace with their last run' },
  'GET /workflows/:id': { summary: 'One workflow: its cards, what each of them does, how they are connected, and the last run', owner: 'workflow' },
  'GET /workflows/:id/source': { summary: 'One workflow as text, the way it is written in a file', owner: 'workflow' },
  'POST /workflows': workflow('created', 'Create a workflow', obj({ ...workflowFields, workspaceId: str(), testIds: ids('Begin with these tests and everything they use'), everything: bool({ description: 'Begin with all tests and endpoints of the workspace' }), show, arrange }, ['name'])),
  'POST /workflows/example': workflow('created', 'Create a workflow to try, with the tests and endpoints it needs', obj({ workspaceId: str() })),
  'PATCH /workflows/:id': workflow('updated', 'Change a workflow', obj({ ...workflowFields, show, arrange, baseVersion: int(1, Number.MAX_SAFE_INTEGER) }), { owner: 'workflow' }),
  'POST /workflows/:id/allow': workflow('updated', 'Let the values that an agent put into a workflow lead anywhere', none, { owner: 'workflow' }),
  'POST /workflows/:id/duplicate': workflow('created', 'Copy a workflow', none, { owner: 'workflow' }),
  'DELETE /workflows/:id': workflow('deleted', 'Delete a workflow. Its tests and endpoints stay', none, { owner: 'workflow' }),
  'GET /connections': { summary: 'What uses what in a workspace: tests, endpoints and workflows' },
};
