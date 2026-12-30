// Commands that talk to a running Sidegate: configuration files, imports and
// events. Made for scripts and CI: plain output, and exit code 1 on a problem.
import { newOrOld } from './mcp/paths.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { findApp } from './mcp/bridge.js';

const read = (file, fail) => { try { return readFileSync(file === '-' ? 0 : file, 'utf8'); } catch (error) { return fail(`Cannot read ${file}: ${error.message}`); } };
// Only variables the file names leave this process.
export const variablesIn = (text) => Object.fromEntries([...text.matchAll(/(?<!\$)\$\{([A-Z0-9_]+)\}/g)].map((m) => m[1]).filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]));

export async function appRequest(base, method, path, body) {
  const res = await fetch(`${base}/__sd/api${path}`, {
    method, body: body && JSON.stringify(body),
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(process.env.SIDEGATE_ADMIN_TOKEN ? { authorization: `Bearer ${process.env.SIDEGATE_ADMIN_TOKEN}` } : {}) },
  });
  const text = await res.text();
  if (!res.ok) {
    let parsed = {};
    try { parsed = JSON.parse(text); } catch { /* not ours */ }
    throw new Error([parsed.error || `HTTP ${res.status}`, ...Object.entries(parsed.fields || {}).map(([k, v]) => `  ${k}: ${v}`)].join('\n'));
  }
  return /json/.test(res.headers.get('content-type')) ? JSON.parse(text) : text;
}

export const describeProblem = (p) => [`${p.slug}: ${p.error}`, ...Object.entries(p.fields || {}).map(([k, v]) => `  ${k}: ${v}`)].join('\n');

export function describePlan(plan, print) {
  for (const [key, sign] of [['create', '+'], ['update', '~'], ['remove', '-']]) for (const item of plan[key]) print(`${sign} ${item.slug}${item.changes ? `  (${item.changes.join(', ')})` : ''}`);
  if (![plan.create, plan.update, plan.remove].some((l) => l.length)) print('Nothing to change.');
}

export async function run(command, args, values, { print, fail }) {
  const base = (await findApp({ autostart: false })) || fail('Sidegate is not running. Start it with: sidegate start');
  const [first, second] = args;
  try {
    if (command === 'apply') {
      const text = read(first || newOrOld('.', 'sidegate.yaml', 'sidedoor.yaml'), fail);
      if (values['dry-run']) return describePlan(await appRequest(base, 'POST', '/config/diff', { text, prune: !!values.prune, variables: variablesIn(text) }), print);
      const done = await appRequest(base, 'POST', '/config/apply', { text, prune: !!values.prune, variables: variablesIn(text) });
      describePlan(done, print);
      for (const name of done.missingVariables) print(`! ${name} is not set: a secret already stored is kept, anything else is empty`);
      if (done.problems.length) fail(done.problems.map(describeProblem).join('\n'));
      return;
    }
    if (command === 'export') {
      const yaml = await appRequest(base, 'GET', '/config');
      if (!first) return process.stdout.write(yaml);
      writeFileSync(first, yaml);
      return print(`Written to ${first}`);
    }
    if (command === 'import') {
      const text = read(first || fail('Say which file: sidegate import <file>'), fail);
      if (values['dry-run']) { const plan = await appRequest(base, 'POST', '/import/preview', { text }); return plan.routes.forEach((r) => print(`${r.methods.join('|').padEnd(7)} ${r.path}`)); }
      const made = await appRequest(base, 'POST', '/import', { text, ...(values.name ? { name: values.name } : {}) });
      print(`${made.name}: ${made.imported} route${made.imported === 1 ? '' : 's'} at ${made.urls.local}`);
      return made.skipped.forEach((s) => print(`! skipped ${s.route}: ${s.reason}`));
    }
    if (command === 'send') {
      if (!first || !values.to) {
        for (const p of await appRequest(base, 'GET', '/events/catalog')) for (const e of p.events) print(`${p.id.padEnd(12)} ${e.type}`);
        return first && fail('Say where: --to <slug or address>');
      }
      const url = /^https?:/.test(values.to);
      const ep = url ? null : (await appRequest(base, 'GET', '/endpoints')).find((e) => e.slug === values.to) || fail(`No endpoint has the slug ${values.to}`);
      const sent = await appRequest(base, 'POST', '/events/send', { provider: first, ...(second ? { type: second } : {}), ...(url ? { target: values.to } : { endpointId: ep.id }), ...(process.env.SIDEGATE_SIGNING_SECRET ? { secret: process.env.SIDEGATE_SIGNING_SECRET } : {}) });
      print(sent.ok ? `${sent.status} in ${sent.durationMs} ms${sent.signed ? ', signed' : ''}` : sent.error);
      if (!sent.ok || sent.status >= 400) process.exitCode = 1;
      return;
    }
  } catch (error) { fail(error.message); }
}
