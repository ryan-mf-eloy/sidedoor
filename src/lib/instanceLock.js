// One process per database. A second one would close the first one's sessions
// and deliver its callbacks twice.
import { mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync, closeSync } from 'node:fs';
import { dirname } from 'node:path';

function running(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

export function acquireLock(dbPath) {
  if (dbPath === ':memory:') return () => {};
  const file = `${dbPath}.lock`;
  mkdirSync(dirname(dbPath), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, 'wx', 0o600);
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      let held = true;
      const release = () => {
        if (!held) return;
        held = false;
        process.removeListener('exit', release);
        try { unlinkSync(file); } catch { /* already gone */ }
      };
      process.on('exit', release);
      return release;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let pid = 0;
      try { pid = Number(readFileSync(file, 'utf8')); } catch { /* released meanwhile */ }
      if (running(pid)) {
        throw Object.assign(new Error(`Sidegate is already running with this database (process ${pid}). Open it in the browser, or set SIDEGATE_DB to use another file. If no Sidegate is running, delete ${file}.`), { code: 'EINSTANCE' });
      }
      try { unlinkSync(file); } catch { /* another process cleaned it up */ }
    }
  }
  throw Object.assign(new Error(`Could not lock ${dbPath}`), { code: 'EINSTANCE' });
}
