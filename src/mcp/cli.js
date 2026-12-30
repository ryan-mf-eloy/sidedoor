// `sidegate mcp …` for people. These commands can add Sidegate to an agent and
// restrict agents, but not widen what an agent may do: that is decided on screen.
import { CLIENTS, clientCatalogue, install, uninstall } from './clients.js';
import { findApp } from './bridge.js';

async function request(base, path, body) {
  const res = await fetch(`${base}/__sd/api${path}`, {
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(process.env.SIDEGATE_ADMIN_TOKEN ? { authorization: `Bearer ${process.env.SIDEGATE_ADMIN_TOKEN}` } : {}) },
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error);
  return json;
}

export async function mcpCommand(command, values, { print, fail }) {
  const needClient = () => values.client || fail(`Say which agent: --client <id>\n\n${CLIENTS.filter((c) => !c.group).map((c) => `  ${c.id.padEnd(15)} ${c.name}`).join('\n')}`);
  const app = async () => (await findApp({ autostart: false })) || fail('Sidegate is not running. Start it with: sidegate start');
  try {
    if (command === 'clients') return clientCatalogue().forEach((c) => print(`${c.id.padEnd(15)} ${c.name}${c.detected ? '  (found)' : ''}${c.group === 'public' ? '  (needs a public address)' : ''}`));
    if (command === 'install') {
      const id = needClient();
      const plan = await install(id, { dryRun: true });
      print(plan.command ? `Runs:\n  ${plan.command}` : `Changes ${plan.file}:\n${plan.after}`);
      if (values['dry-run']) return;
      await install(id, { dryRun: false });
      return print(`\nDone. Restart ${CLIENTS.find((c) => c.id === id).name} if it is open, then approve it in Sidegate under Agents.`);
    }
    if (command === 'uninstall') { const done = await uninstall(needClient()); return print(done.applied ? 'Removed.' : 'Sidegate was not configured there.'); }
    if (command === 'list') { const { stopped, agents } = await request(await app(), '/agents'); if (stopped) print('All agents are paused.'); return agents.length ? agents.forEach((a) => print(`${a.id}  ${a.name}  ${a.preset}  ${a.status}`)) : print('No agents are connected.'); }
    if (command === 'stop') { await request(await app(), '/agents/stop', { stopped: true }); return print('All agents are paused. Resume them in Sidegate under Agents.'); }
    if (command === 'doctor') {
      print(`Node.js ${process.versions.node}`);
      const base = await findApp({ autostart: false });
      print(base ? `Sidegate is running at ${base}` : 'Sidegate is not running (agents start it when needed)');
      if (base) { const { agents } = await request(base, '/agents'); print(`${agents.filter((a) => a.status === 'active').length} agents connected, ${agents.filter((a) => a.status === 'pending').length} waiting for approval`); }
      return clientCatalogue().filter((c) => c.detected).forEach((c) => print(`Found ${c.name}`));
    }
  } catch (error) { fail(error.message); }
  fail(`Unknown command: mcp ${command}. See sidegate --help`);
}
