// Tells other programs on this computer where Sidegate is running. Contains no
// credentials.
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './paths.js';

const file = () => join(dataDir(), 'runtime.json');

export function writeRuntime(ctx) {
  try {
    mkdirSync(dataDir(), { recursive: true });
    writeFileSync(file(), JSON.stringify({ pid: process.pid, adminPort: ctx.adminPort, ingestPort: ctx.ingestPort, instanceId: ctx.instanceId, startedAt: Date.now() }), { mode: 0o600 });
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('[sidegate] agents may not find this instance:', error.message);
  }
}
export function readRuntime() { try { return JSON.parse(readFileSync(file(), 'utf8')); } catch { return null; } }
export function forgetRuntime(ctx) {
  const current = readRuntime();
  if (current && current.instanceId === ctx.instanceId) { try { unlinkSync(file()); } catch { /* already gone */ } }
}
