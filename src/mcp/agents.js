// Agents, their tokens, approval requests and the record of what they did.
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { safeParse } from '../lib/json.js';
import { getAppState, setAppState } from '../db.js';
import { LEVELS, SCOPE_IDS, scopesFor } from './policy.js';

const DAY = 86_400_000;
const APPROVAL_TTL = 10 * 60_000;
const GRANT_TTL = 15 * 60_000;
const DENIAL_TTL = 60_000;
const AUDIT_DAYS = 30;
const PAIRING_TTL = 15 * 60_000;
const id = (prefix) => `${prefix}-${randomBytes(9).toString('hex')}`;
const hash = (value) => createHash('sha256').update(String(value)).digest('hex');
export const newToken = () => `sdmcp_${randomBytes(24).toString('base64url')}`;

export class Agents {
  constructor({ db, events }) {
    this.db = db;
    this.events = events;
    this.grants = new Map(); // `${agentId}|${tool}` → until
    this.usage = new Map(); // agentId → { minute, calls, writes, external }
  }

  announce(entity, action, entityId) { this.events.broadcast('change', { entity, action, id: entityId, endpointId: null, workspaceId: null, actor: { kind: 'agent' } }); }

  get stopped() { return getAppState(this.db, 'agents_stopped') === '1'; }
  setStopped(value) {
    setAppState(this.db, 'agents_stopped', value ? '1' : '0');
    if (value) {
      this.db.prepare("UPDATE agent_approvals SET status='expired', decided_at=? WHERE status IN ('pending','approved')").run(Date.now());
      this.grants.clear();
    }
    this.announce('agent', value ? 'stopped' : 'resumed', null);
  }

  hydrate(row) {
    if (!row) return null;
    const expired = row.status === 'active' && row.expires_at && row.expires_at < Date.now();
    const since = new Date(); since.setHours(0, 0, 0, 0);
    return {
      id: row.id, name: row.name, client: row.client, preset: row.preset, scopes: { ...scopesFor('read'), ...safeParse(row.scopes, {}) },
      workspaces: safeParse(row.workspaces, null), status: expired ? 'expired' : row.status, pairingCode: row.status === 'pending' ? row.pairing_code : null,
      createdAt: row.created_at, lastUsedAt: row.last_used_at, expiresAt: row.expires_at, readPayload: !!row.read_payload,
      destinations: safeParse(row.destinations, []) || [],
      callsToday: this.db.prepare('SELECT COUNT(*) AS n FROM agent_audit WHERE agent_id=? AND at>=?').get(row.id, since.getTime()).n,
    };
  }
  // Is there anyone but the person who may change things here?
  any() { return !!this.db.prepare("SELECT 1 FROM agents WHERE status='active' LIMIT 1").get(); }
  list() { return this.db.prepare("SELECT * FROM agents WHERE status<>'revoked' ORDER BY created_at DESC").all().map((r) => this.hydrate(r)); }
  get(agentId) { return this.hydrate(this.db.prepare('SELECT * FROM agents WHERE id=?').get(agentId)); }

  create({ name, client = 'generic', preset = 'build', scopes, workspaces = null, expiresInDays = 30, pending = false }) {
    const token = newToken();
    const row = id('ag');
    const now = Date.now();
    this.db.prepare('INSERT INTO agents(id,name,client,token_hash,preset,scopes,workspaces,status,pairing_code,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(row, name, client, hash(token), preset, JSON.stringify({ ...scopesFor(preset), ...cleanScopes(scopes) }), workspaces ? JSON.stringify(workspaces) : null,
        pending ? 'pending' : 'active', pending ? String(randomInt(1000, 10_000)) : null, now, pending ? now + PAIRING_TTL : expiresInDays ? now + expiresInDays * DAY : null);
    this.announce('agent', 'created', row);
    return { agent: this.get(row), token };
  }
  // An agent asking to be let in for the first time. A few at most, so that a
  // misbehaving program cannot fill the screen.
  requestPairing({ name, client }) {
    const now = Date.now();
    this.db.prepare("DELETE FROM agents WHERE status='pending' AND expires_at<?").run(now);
    if (this.db.prepare("SELECT COUNT(*) AS n FROM agents WHERE status='pending'").get().n >= 5) return null;
    // Prepared on screen a moment ago, but installed without its token: what was
    // decided there is suggested here, and the person still has to accept.
    const ready = client && client !== 'generic' ? this.waiting(client) : null;
    return this.create({ name, client, preset: ready ? ready.preset : 'build', ...(ready ? { scopes: safeParse(ready.scopes, {}), workspaces: ready.workspaces ? safeParse(ready.workspaces, null) : null } : {}), pending: true });
  }
  waiting(client, besides = '') { return this.db.prepare("SELECT * FROM agents WHERE status='active' AND client=? AND id<>? AND last_used_at IS NULL ORDER BY created_at DESC LIMIT 1").get(client, besides) || null; }
  update(agentId, patch) {
    const row = this.db.prepare('SELECT * FROM agents WHERE id=?').get(agentId);
    if (!row || row.status === 'revoked') return null;
    if (patch.approve && row.status === 'pending' && row.expires_at < Date.now()) return null;
    const scopes = patch.preset || patch.scopes ? { ...(patch.preset ? scopesFor(patch.preset) : safeParse(row.scopes, {})), ...cleanScopes(patch.scopes) } : null;
    const approve = patch.approve && row.status === 'pending';
    const days = patch.expiresInDays !== undefined ? patch.expiresInDays : approve ? 30 : undefined;
    this.db.prepare('UPDATE agents SET name=?, preset=?, scopes=?, workspaces=?, status=?, pairing_code=?, expires_at=?, read_payload=? WHERE id=?').run(
      patch.name || row.name, patch.preset || (patch.scopes ? 'custom' : row.preset), scopes ? JSON.stringify(scopes) : row.scopes,
      patch.workspaces === undefined ? row.workspaces : patch.workspaces ? JSON.stringify(patch.workspaces) : null,
      approve ? 'active' : row.status, approve ? null : row.pairing_code,
      days === undefined ? row.expires_at : days ? Date.now() + days * DAY : null, patch.clearPayloadFlag ? 0 : row.read_payload, agentId,
    );
    // It is the one that was prepared, so that one is not needed any more.
    if (approve && row.client !== 'generic') { const ready = this.waiting(row.client, agentId); if (ready && ready.created_at <= row.created_at) this.revoke(ready.id); }
    this.announce('agent', 'updated', agentId);
    return this.get(agentId);
  }
  rotate(agentId) {
    const token = newToken();
    const changed = this.db.prepare("UPDATE agents SET token_hash=? WHERE id=? AND status<>'revoked'").run(hash(token), agentId).changes;
    if (!changed) return null;
    this.announce('agent', 'updated', agentId);
    return { agent: this.get(agentId), token };
  }
  revoke(agentId) {
    const changed = this.db.prepare("UPDATE agents SET status='revoked', token_hash=NULL, pairing_code=NULL WHERE id=? AND status<>'revoked'").run(agentId).changes;
    this.db.prepare("UPDATE agent_approvals SET status='expired', decided_at=? WHERE agent_id=? AND status IN ('pending','approved')").run(Date.now(), agentId);
    if (changed) this.announce('agent', 'deleted', agentId);
    return !!changed;
  }
  authenticate(token) {
    if (!token) return null;
    const agent = this.hydrate(this.db.prepare('SELECT * FROM agents WHERE token_hash=?').get(hash(token)));
    if (agent && agent.status === 'active') this.db.prepare('UPDATE agents SET last_used_at=? WHERE id=? AND COALESCE(last_used_at,0)<?').run(Date.now(), agent.id, Date.now() - 5000);
    return agent;
  }
  markPayloadRead(agent) {
    if (agent.readPayload) return;
    agent.readPayload = true;
    this.db.prepare('UPDATE agents SET read_payload=1 WHERE id=?').run(agent.id);
    this.announce('agent', 'updated', agent.id);
  }
  rememberDestination(agent, origin) {
    if (!origin || !/^https?:/.test(origin) || agent.destinations.includes(origin)) return;
    agent.destinations.push(origin);
    this.db.prepare('UPDATE agents SET destinations=? WHERE id=?').run(JSON.stringify(agent.destinations.slice(-50)), agent.id);
  }

  // Returns null, or the seconds to wait.
  overLimit(agent, kind) {
    const minute = Math.floor(Date.now() / 60_000);
    let use = this.usage.get(agent.id);
    if (!use || use.minute !== minute) { use = { minute, read: 0, write: 0, external: 0 }; this.usage.set(agent.id, use); }
    use.read++;
    if (kind !== 'read') use[kind]++;
    return use.read > 120 || use.write > 30 || use.external > 10 ? 60 - Math.floor((Date.now() / 1000) % 60) : null;
  }

  // ---- approvals ----
  hydrateApproval(row) {
    if (!row) return null;
    const open = row.status === 'pending' || row.status === 'approved';
    return {
      id: row.id, agentId: row.agent_id, agentName: row.agent_name, tool: row.tool, title: row.title, summary: row.summary,
      effects: safeParse(row.effects, []), arguments: safeParse(row.arguments, []) || [], repeatable: !!row.repeatable, destination: row.destination, readRequests: safeParse(row.read_requests, []),
      createdAt: row.created_at, expiresAt: row.expires_at, status: open && row.expires_at < Date.now() ? 'expired' : row.status,
    };
  }
  listApprovals(status) {
    return this.db.prepare(`SELECT r.*, a.name AS agent_name FROM agent_approvals r JOIN agents a ON a.id=r.agent_id
      ${status === 'pending' ? "WHERE r.status='pending' AND r.expires_at>=?" : 'WHERE r.created_at>=?'} ORDER BY r.created_at DESC LIMIT 200`)
      .all(status === 'pending' ? Date.now() : Date.now() - AUDIT_DAYS * DAY).map((r) => this.hydrateApproval(r));
  }
  getApproval(approvalId) {
    return this.hydrateApproval(this.db.prepare('SELECT r.*, a.name AS agent_name FROM agent_approvals r JOIN agents a ON a.id=r.agent_id WHERE r.id=?').get(approvalId));
  }
  // One open request per agent and exact call. `state` describes what the action
  // would affect; when that changes, an earlier decision no longer applies.
  requestApproval(agent, tool, args, details) {
    const key = hash(JSON.stringify([agent.id, tool, args, details.state || null]));
    const now = Date.now();
    const found = this.db.prepare("SELECT id, status, decided_at, expires_at FROM agent_approvals WHERE key=? AND status IN ('pending','approved','denied') ORDER BY created_at DESC LIMIT 1").get(key);
    if (found && (found.status === 'denied' ? now - found.decided_at < DENIAL_TTL : found.expires_at >= now)) return this.getApproval(found.id);
    const approvalId = id('ap');
    this.db.prepare('INSERT INTO agent_approvals(id,agent_id,tool,key,title,summary,effects,destination,read_requests,status,created_at,expires_at,arguments,repeatable) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(approvalId, agent.id, tool, key, details.title, details.summary, JSON.stringify(details.effects || []), details.destination || null, JSON.stringify(this.recentReads(agent.id)), 'pending', now, now + APPROVAL_TTL, JSON.stringify(details.arguments || []), details.always ? 0 : 1);
    this.announce('approval', 'created', approvalId);
    return this.getApproval(approvalId);
  }
  // Final states never change, and an approval is spent by its first use.
  decide(approvalId, decision) {
    const status = decision === 'deny' ? 'denied' : 'approved';
    const changed = this.db.prepare("UPDATE agent_approvals SET status=?, decided_at=? WHERE id=? AND status='pending' AND expires_at>=?").run(status, Date.now(), approvalId, Date.now()).changes;
    if (!changed) return null;
    const approval = this.getApproval(approvalId);
    if (decision === 'approve_type' && approval.repeatable) this.grants.set(`${approval.agentId}|${approval.tool}`, Date.now() + GRANT_TTL);
    this.announce('approval', 'updated', approvalId);
    return approval;
  }
  spend(approvalId) {
    const changed = this.db.prepare("UPDATE agent_approvals SET status='used' WHERE id=? AND status='approved'").run(approvalId).changes;
    if (changed) this.announce('approval', 'updated', approvalId);
    return !!changed;
  }
  hasGrant(agent, tool) { return (this.grants.get(`${agent.id}|${tool}`) || 0) > Date.now(); }

  // ---- audit ----
  recentReads(agentId) {
    return this.db.prepare("SELECT reads FROM agent_audit WHERE agent_id=? AND reads IS NOT NULL AND at>=? ORDER BY at DESC LIMIT 5").all(agentId, Date.now() - 60 * 60_000)
      .flatMap((r) => safeParse(r.reads, [])).slice(0, 10);
  }
  record(agent, entry) {
    const auditId = id('au');
    this.db.prepare('INSERT INTO agent_audit(id,at,agent_id,tool,summary,decision,ok,error,duration_ms,reads) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(auditId, Date.now(), agent.id, entry.tool, entry.summary.slice(0, 500), entry.decision, entry.ok ? 1 : 0, entry.error ? String(entry.error).slice(0, 500) : null, entry.durationMs, entry.reads && entry.reads.length ? JSON.stringify(entry.reads.slice(0, 10)) : null);
    this.db.prepare('DELETE FROM agent_audit WHERE at<?').run(Date.now() - AUDIT_DAYS * DAY);
    this.announce('audit', 'created', auditId);
  }
  audit({ agentId, limit = 100 } = {}) {
    return this.db.prepare(`SELECT u.*, a.name AS agent_name FROM agent_audit u JOIN agents a ON a.id=u.agent_id ${agentId ? 'WHERE u.agent_id=?' : ''} ORDER BY u.at DESC, u.rowid DESC LIMIT ?`)
      .all(...(agentId ? [agentId] : []), Math.min(500, Math.max(1, Number(limit) || 100)))
      .map((r) => ({ id: r.id, at: r.at, agentId: r.agent_id, agentName: r.agent_name, tool: r.tool, summary: r.summary, decision: r.decision, ok: !!r.ok, error: r.error, durationMs: r.duration_ms }));
  }
}

function cleanScopes(scopes) {
  return Object.fromEntries(Object.entries(scopes || {}).filter(([key, value]) => SCOPE_IDS.includes(key) && LEVELS.includes(value)));
}
