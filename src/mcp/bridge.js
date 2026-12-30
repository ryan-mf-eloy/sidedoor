// `sidegate mcp`: connects an agent that speaks MCP over stdin/stdout to the
// running app. It knows no tools and never opens the database. No dependencies,
// and nothing newer than Node 20, because clients may start it with their own.
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { dataDir } from './paths.js';
import { readRuntime } from './runtime.js';

const INFO = { name: 'sidegate', title: 'Sidegate' };
const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion';
const tokenFile = (agent) => join(dataDir(), 'agents', `${agent.replace(/[^\w.-]/g, '_')}.json`);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (text) => process.stderr.write(`[sidegate mcp] ${text}\n`);

export function saveToken(agent, token) {
  const file = tokenFile(agent);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ token }), { mode: 0o600 });
}
function loadToken(agent) { try { return JSON.parse(readFileSync(tokenFile(agent), 'utf8')).token; } catch { return null; } }

async function reachable(base) {
  try { return (await fetch(`${base}/__sd/api/health`, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; }
}

export async function findApp({ url, autostart = true } = {}) {
  if (url) return (await reachable(url)) ? url : null;
  const current = () => { const r = readRuntime(); return r ? `http://127.0.0.1:${r.adminPort}` : 'http://127.0.0.1:4600'; };
  if (await reachable(current())) return current();
  if (!autostart) return null;
  // Two agents starting at once is fine: the second app finds the database in
  // use and exits, and both bridges reach the first one.
  const bin = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'sidegate.js');
  if (!existsSync(bin)) return null;
  log('starting Sidegate');
  spawn(process.execPath, [bin, 'start'], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
  for (let i = 0; i < 40; i++) { await pause(200); if (await reachable(current())) return current(); }
  return null;
}

export async function runBridge({ client = 'generic', name, url, token: givenToken, autostart = true } = {}) {
  const agent = client;
  let base = null;
  let token = givenToken || process.env.SIDEGATE_MCP_TOKEN || loadToken(agent);
  let legacyVersion = null;
  const inflight = new Map();
  let open = 0;
  let ended = false;
  const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const leave = () => { if (ended && !open) process.exit(0); };

  // Started at once and in the background: clients give up on servers that are
  // slow to answer their first message.
  let connecting = null;
  const connect = () => (connecting ||= findApp({ url: url || process.env.SIDEGATE_URL, autostart }).then((found) => { base = found; connecting = null; return found; }));
  connect();

  let pairing = null;
  const ensureToken = () => (token ? null : (pairing ||= pair().finally(() => { pairing = null; })));
  async function pair() {
    const res = await fetch(`${base}/__sd/api/pairing`, { method: 'POST', headers: { 'content-type': 'application/json', ...(process.env.SIDEGATE_ADMIN_TOKEN ? { authorization: `Bearer ${process.env.SIDEGATE_ADMIN_TOKEN}` } : {}) }, body: JSON.stringify({ name: name || label(client), client }) });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error);
    token = body.token;
    saveToken(agent, token);
  }

  async function forward(line, message, signal) {
    if (!base && !await connect()) throw new Error('Sidegate is not running. Start it with: sidegate start');
    await ensureToken();
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` };
    const meta = message.params && message.params._meta;
    const modern = meta && meta[VERSION_KEY];
    if (modern) {
      headers['mcp-protocol-version'] = modern;
      headers['mcp-method'] = message.method;
      const target = message.params.name || message.params.uri;
      if (target) headers['mcp-name'] = /^[\x21-\x7e]+$/.test(target) ? target : `=?base64?${Buffer.from(target).toString('base64')}?=`;
    } else if (legacyVersion) headers['mcp-protocol-version'] = legacyVersion;

    let response;
    try { response = await fetch(`${base}/mcp`, { method: 'POST', headers, body: line, signal }); }
    catch (error) {
      if (signal.aborted) return;
      base = null; // it may have been restarted elsewhere
      // Only a call that never arrived may be repeated: another might run twice.
      if (!['ECONNREFUSED', 'ENOTFOUND', 'UND_ERR_CONNECT_TIMEOUT'].includes(error.cause && error.cause.code)) throw new Error('The connection to Sidegate was lost during this call. Check whether it took effect before repeating it.', { cause: error });
      if (!await connect()) throw new Error('Sidegate stopped. Start it with: sidegate start', { cause: error });
      response = await fetch(`${base}/mcp`, { method: 'POST', headers, body: line, signal });
    }
    const relay = (reply) => {
      if (reply.result && reply.result.protocolVersion) legacyVersion = reply.result.protocolVersion;
      if (reply.id == null && reply.error) reply.id = message.id;
      write(reply);
    };
    if ((response.headers.get('content-type') || '').includes('event-stream')) {
      const decoder = new TextDecoder();
      let buffer = '';
      for await (const chunk of response.body) {
        buffer += decoder.decode(chunk, { stream: true });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop();
        for (const frame of frames) {
          const data = frame.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
          if (data) relay(JSON.parse(data));
        }
      }
      return;
    }
    const text = await response.text();
    if (message.id === undefined) return;
    let reply = null;
    try { reply = JSON.parse(text); } catch { /* not JSON */ }
    if (reply && reply.jsonrpc) return relay(reply);
    if (response.status === 401 && token && !givenToken) { token = null; saveToken(agent, ''); }
    const text401 = 'This agent was disconnected in Sidegate. The next call asks for access again.';
    explain(message, response.status === 401 ? text401 : reply && reply.error || `Sidegate answered HTTP ${response.status}`);
  }

  // Before the person has let the agent in, the client still has to be able to
  // connect; tool calls then say what to do.
  function explain(message, text) {
    const modern = message.params && message.params._meta && message.params._meta[VERSION_KEY];
    if (message.method === 'initialize') return write({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: { listChanged: true } }, serverInfo: { ...INFO, version: '0' }, instructions: text } });
    if (message.method === 'server/discover') return write({ jsonrpc: '2.0', id: message.id, result: { resultType: 'complete', supportedVersions: [modern], capabilities: { tools: { listChanged: true } }, serverInfo: { ...INFO, version: '0' }, instructions: text, ttlMs: 0, cacheScope: 'private' } });
    if (message.method === 'ping') return write({ jsonrpc: '2.0', id: message.id, result: {} });
    if (message.method === 'tools/list') {
      return write({ jsonrpc: '2.0', id: message.id, result: { ...(modern ? { resultType: 'complete', ttlMs: 0, cacheScope: 'private' } : {}), tools: [{ name: 'connect_sidegate', title: 'Connect to Sidegate', description: `${text} Call this to check again.`, inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }] } });
    }
    if (message.method === 'tools/call') return write({ jsonrpc: '2.0', id: message.id, result: { ...(modern ? { resultType: 'complete' } : {}), isError: true, content: [{ type: 'text', text: JSON.stringify({ code: 'not_connected', message: text }) }] } });
    write({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: text } });
  }

  const handle = async (line) => {
    if (!line.trim()) return;
    let message;
    try { message = JSON.parse(line); } catch { return write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    if (message.method === 'notifications/cancelled') { const running = inflight.get(message.params && message.params.requestId); if (running) running.abort(); return; }
    if (message.method === 'tools/call' && message.params.name === 'connect_sidegate') {
      const ready = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) }).then((r) => r.status !== 401 && r.status !== 403, () => false);
      if (ready) {
        write({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
        return write({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'Connected. The Sidegate tools are now available; if you do not see them, reload the MCP servers.' }] } });
      }
    }
    const controller = new AbortController();
    if (message.id !== undefined) inflight.set(message.id, controller);
    open++;
    try { await forward(line, message, controller.signal); }
    catch (error) { if (message.id !== undefined && !controller.signal.aborted) explain(message, error.message); }
    finally { inflight.delete(message.id); open--; leave(); }
  };
  createInterface({ input: process.stdin }).on('line', handle).on('close', () => { ended = true; for (const c of inflight.values()) c.abort(); leave(); });
}

export const label = (client) => ({ 'claude-code': 'Claude Code', 'claude-desktop': 'Claude Desktop', codex: 'Codex', 'gemini-cli': 'Gemini CLI', antigravity: 'Antigravity', cursor: 'Cursor', vscode: 'VS Code', devin: 'Devin', zed: 'Zed', jetbrains: 'JetBrains', cline: 'Cline', goose: 'Goose' }[client] || client);
