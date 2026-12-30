// Workflows in the database.
// limits: { places, secrets } a person agreed to for the values an agent put into one;
// null when it does everything (see tests/store.js).
import { newId } from '../lib/ids.js';

const parse = (text, fallback) => { try { return JSON.parse(text) ?? fallback; } catch { return fallback; } };
const row = (item) => {
  if (!item) return null;
  const { nodes = [], links = [], parallel = false } = parse(item.board, {});
  return { id: item.id, workspaceId: item.workspace_id, name: item.name, description: item.description, nodes, links, parallel, everyMinutes: item.every_minutes, nextRunAt: item.next_run_at, limits: parse(item.limits, null), version: item.version, createdAt: item.created_at, updatedAt: item.updated_at };
};

const boardOf = ({ nodes, links, parallel }) => JSON.stringify({ nodes, links, ...(parallel ? { parallel } : {}) });

export class WorkflowStore {
  constructor(store) { this.store = store; this.db = store.db; }
  list(workspaceId) { return this.db.prepare('SELECT * FROM workflows WHERE workspace_id=? ORDER BY name COLLATE NOCASE').all(workspaceId).map(row); }
  get(id) { return row(this.db.prepare('SELECT * FROM workflows WHERE id=?').get(id)); }
  byName(workspaceId, name) { return row(this.db.prepare('SELECT * FROM workflows WHERE workspace_id=? AND name=? COLLATE NOCASE').get(workspaceId, name)); }
  freeName(workspaceId, name) { for (let n = 1; ; n++) { const free = n === 1 ? name : `${name.slice(0, 190)} (${n})`; if (!this.byName(workspaceId, free)) return free; } }
  create(workspaceId, { name, description, nodes, links, parallel, everyMinutes }, limits = null) {
    const id = newId('flow');
    const now = Date.now();
    this.db.prepare('INSERT INTO workflows(id,workspace_id,name,description,board,limits,every_minutes,next_run_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(id, workspaceId, name, description, boardOf({ nodes, links, parallel }), limits && JSON.stringify(limits), everyMinutes, everyMinutes ? now + everyMinutes * 60_000 : null, now, now);
    return this.get(id);
  }
  update(id, { name, description, nodes, links, parallel, everyMinutes }, limits = null) {
    const old = this.get(id);
    const now = Date.now();
    const next = !everyMinutes ? null : everyMinutes === old.everyMinutes && old.nextRunAt ? old.nextRunAt : now + everyMinutes * 60_000;
    this.db.prepare('UPDATE workflows SET name=?, description=?, board=?, limits=?, every_minutes=?, next_run_at=?, version=version+1, updated_at=? WHERE id=?')
      .run(name, description, boardOf({ nodes, links, parallel }), limits && JSON.stringify(limits), everyMinutes, next, now, id);
    return this.get(id);
  }
  allow(id) { this.db.prepare('UPDATE workflows SET limits=NULL WHERE id=?').run(id); return this.get(id); }
  remove(id) { this.db.prepare('DELETE FROM workflows WHERE id=?').run(id); }
  due(now) { return this.db.prepare('SELECT * FROM workflows WHERE every_minutes IS NOT NULL AND next_run_at<=?').all(now).map(row); }
  scheduleNext(id, at) { this.db.prepare('UPDATE workflows SET next_run_at=? WHERE id=?').run(at, id); }
}
