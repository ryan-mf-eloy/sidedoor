// Imported by the MCP bridge too, which must run on older Node versions: only
// basic built-ins here.
import { homedir } from 'node:os';
import { join } from 'node:path';

// Per-user data folder of the operating system. An installed package may be
// replaced or cleaned at any time, so nothing is kept inside it.
export function dataDir(env = process.env) {
  if (env.SIDEDOOR_HOME) return env.SIDEDOOR_HOME;
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Sidedoor');
  if (process.platform === 'win32') return join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Sidedoor');
  return join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'sidedoor');
}
