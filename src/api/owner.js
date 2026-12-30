// Finds the endpoint and workspace an id belongs to. Used to announce changes
// and to keep an agent inside the workspaces it was given.
const byColumn = {
  scenario: 'SELECT endpoint_id AS id FROM scenarios WHERE id=?',
  'scenario-event': 'SELECT s.endpoint_id AS id FROM scenario_events e JOIN scenarios s ON s.id=e.scenario_id WHERE e.id=?',
  'match-rule': 'SELECT endpoint_id AS id FROM match_rules WHERE id=?',
  route: 'SELECT endpoint_id AS id FROM mock_routes WHERE id=?',
  script: 'SELECT endpoint_id AS id FROM realtime_scripts WHERE id=?',
  step: 'SELECT s.endpoint_id AS id FROM realtime_script_steps t JOIN realtime_scripts s ON s.id=t.script_id WHERE t.id=?',
  fixture: 'SELECT endpoint_id AS id FROM graphql_fixtures WHERE id=?',
  session: 'SELECT endpoint_id AS id FROM realtime_sessions WHERE id=?',
  run: 'SELECT endpoint_id AS id FROM event_runs WHERE id=?',
  request: 'SELECT endpoint_id AS id FROM requests WHERE id=?',
};

const byWorkspace = {
  test: 'SELECT workspace_id AS id FROM tests WHERE id=?',
  workflow: 'SELECT workspace_id AS id FROM workflows WHERE id=?',
  'test-environment': 'SELECT workspace_id AS id FROM test_environments WHERE id=?',
  'test-run': 'SELECT workspace_id AS id FROM test_runs WHERE id=?',
  'test-result': 'SELECT r.workspace_id AS id FROM test_results t JOIN test_runs r ON r.id=t.run_id WHERE t.id=?',
};

export function ownerOf(store, kind, id) {
  if (byWorkspace[kind]) { const row = store.db.prepare(byWorkspace[kind]).get(id); return { endpointId: null, workspaceId: row ? row.id : null }; }
  if (kind === 'workspace') return { endpointId: null, workspaceId: store.getWorkspace(id) ? id : null };
  if (kind === 'project') { const project = store.getProject(id); return { endpointId: null, workspaceId: project ? project.workspace_id : null }; }
  let endpointId = id;
  if (kind !== 'endpoint') { const row = store.db.prepare(byColumn[kind]).get(id); endpointId = row && row.id; }
  const endpoint = endpointId ? store.getRawEndpoint(endpointId) : null;
  return { endpointId: endpoint ? endpoint.id : null, workspaceId: endpoint ? endpoint.workspace_id : null };
}
