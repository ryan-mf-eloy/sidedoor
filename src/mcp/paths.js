// Imported by the MCP bridge too, which must run on older Node versions: only
// basic built-ins here.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// The program was called Sidedoor. Settings, folders and files with that name
// keep working; the new name wins where both exist.
export const OLD_NAME = 'sidedoor';
for (const [key, value] of Object.entries(process.env)) {
  if (key.startsWith('SIDEDOOR_')) process.env[key.replace('SIDEDOOR_', 'SIDEGATE_')] ??= value;
}
export function newOrOld(folder, name, oldName) {
  const old = join(folder, oldName);
  return !existsSync(join(folder, name)) && existsSync(old) ? old : join(folder, name);
}

// Per-user data folder of the operating system. An installed package may be
// replaced or cleaned at any time, so nothing is kept inside it.
export function dataDir(env = process.env) {
  if (env.SIDEGATE_HOME) return env.SIDEGATE_HOME;
  if (process.platform === 'darwin') return newOrOld(join(homedir(), 'Library', 'Application Support'), 'Sidegate', 'Sidedoor');
  if (process.platform === 'win32') return newOrOld(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Sidegate', 'Sidedoor');
  return newOrOld(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'sidegate', OLD_NAME);
}
