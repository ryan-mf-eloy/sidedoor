// How each MCP client is told about Sidegate. Formats were checked against the
// documentation of each client in December 2026; keep `checked` up to date.
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { saveToken } from './bridge.js';
import { OLD_NAME } from './paths.js';

export const NAME = 'sidegate';
const home = (...parts) => join(process.env.SIDEGATE_CLIENT_HOME || homedir(), ...parts);
const appData = () => process.env.SIDEGATE_CLIENT_HOME || process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'sidegate.js');

// The program itself rather than npx: some clients give up on a server that
// takes seconds to start, and npx may fetch a different version. Run through npx,
// though, the program is in a cache that may be emptied, so npx has to find it again.
export function launch(client, { bin = BIN, platform = process.platform } = {}) {
  const args = ['mcp', '--client', client];
  if (!/[\\/]_npx[\\/]/.test(bin)) return { command: process.execPath, args: [bin, ...args] };
  const npx = ['npx', '-y', 'sidegate', ...args];
  return platform === 'win32' ? { command: 'cmd', args: ['/c', ...npx] } : { command: npx[0], args: npx.slice(1) };
}
const server = (client, extra = {}) => ({ ...launch(client), ...extra });

const claudeDesktopFile = () => (process.platform === 'darwin' ? home('Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
  : process.platform === 'win32' ? join(appData(), 'Claude', 'claude_desktop_config.json') : home('.config', 'Claude', 'claude_desktop_config.json'));
const devinFile = () => (process.platform === 'win32' ? join(appData(), 'devin', 'mcp_config.json') : home('.config', 'devin', 'mcp_config.json'));

const cli = (binary, args) => ({ binary, args });
export const CLIENTS = [
  { id: 'claude-code', logo: 'claude-code.svg', name: 'Claude Code', cli: cli('claude', ['mcp', 'add', '--scope', 'user', NAME, '--']), remove: ['mcp', 'remove', '--scope', 'user', NAME], checked: '2026-12-30' },
  { id: 'claude-desktop', logo: 'claude.svg', name: 'Claude Desktop', file: claudeDesktopFile, at: ['mcpServers', NAME], restart: true, checked: '2026-12-30' },
  { id: 'codex', logo: 'codex.svg', name: 'Codex and ChatGPT desktop', cli: cli('codex', ['mcp', 'add', NAME, '--']), remove: ['mcp', 'remove', NAME], checked: '2026-12-30' },
  { id: 'antigravity', logo: 'antigravity.svg', name: 'Google Antigravity', cli: cli('agy', ['mcp', 'add', NAME, '--']), remove: ['mcp', 'remove', NAME], file: () => home('.gemini', 'config', 'mcp_config.json'), at: ['mcpServers', NAME], checked: '2026-12-30' },
  { id: 'gemini-cli', logo: 'gemini-cli.png', name: 'Gemini CLI', cli: cli('gemini', ['mcp', 'add', '-s', 'user', NAME]), separator: true, remove: ['mcp', 'remove', '-s', 'user', NAME], file: () => home('.gemini', 'settings.json'), at: ['mcpServers', NAME], checked: '2026-12-30' },
  { id: 'cursor', logo: 'cursor.svg', name: 'Cursor', file: () => home('.cursor', 'mcp.json'), at: ['mcpServers', NAME], entry: (c) => server(c, { type: 'stdio' }), checked: '2026-12-30',
    link: () => `cursor://anysphere.cursor-deeplink/mcp/install?name=${NAME}&config=${encodeURIComponent(Buffer.from(JSON.stringify(launch('cursor'))).toString('base64'))}` },
  { id: 'vscode', logo: 'vscode.svg', name: 'VS Code and GitHub Copilot', file: () => join(process.env.COPILOT_HOME || home('.copilot'), 'mcp-config.json'), at: ['mcpServers', NAME], entry: (c) => server(c, { type: 'stdio', tools: ['*'] }), checked: '2026-12-30',
    link: () => `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: NAME, type: 'stdio', ...launch('vscode') }))}` },
  { id: 'devin', logo: 'devin.svg', name: 'Devin Desktop (formerly Windsurf)', cli: cli('devin', ['mcp', 'add', '-s', 'user', NAME, '--']), remove: ['mcp', 'remove', '-s', 'user', NAME], file: devinFile, at: ['mcpServers', NAME], checked: '2026-12-30' },
  { id: 'zed', logo: 'zed.svg', name: 'Zed', at: ['context_servers', NAME], entry: (c) => server(c, { env: {} }), note: 'Open Settings, then AI, MCP Servers, and add this.', checked: '2026-12-30' },
  { id: 'jetbrains', logo: 'jetbrains.svg', name: 'JetBrains AI Assistant', at: ['mcpServers', NAME], note: 'Settings, Tools, AI Assistant, Model Context Protocol, Add. Paste this.', checked: '2026-12-30' },
  { id: 'cline', logo: 'cline.svg', name: 'Cline', cli: cli('cline', ['mcp', 'add', NAME, '--yes', '--']), at: ['mcpServers', NAME], checked: '2026-12-30' },
  { id: 'goose', logo: 'goose.svg', name: 'Goose', at: ['mcpServers', NAME], checked: '2026-12-30',
    link: () => { const { command, args } = launch('goose'); return `goose://extension?cmd=${encodeURIComponent(command)}${args.map((a) => `&arg=${encodeURIComponent(a)}`).join('')}&timeout=300&id=${NAME}&name=Sidegate&description=${encodeURIComponent('Local webhooks and mocks')}`; } },
  { id: 'generic', logo: 'mcp.svg', name: 'Another MCP client', at: ['mcpServers', NAME], note: 'Most clients accept this block.', checked: '2026-12-30' },
  { id: 'chatgpt-web', logo: 'openai.svg', name: 'ChatGPT on the web', group: 'public', note: 'Cannot reach this computer directly. Use the Codex or ChatGPT desktop app, or the OpenAI Secure MCP Tunnel with the command below.' },
  { id: 'claude-web', logo: 'claude.svg', name: 'claude.ai on the web', group: 'public', note: 'Cannot reach this computer. Use Claude Desktop or Claude Code, which connect locally.' },
];

const quote = (part) => (/^[\w@%+=:,./\\-]+$/.test(part) ? part : `"${part.replace(/(["\\$`])/g, '\\$1')}"`);
const fullArgs = (client) => {
  const { command, args } = launch(client.id);
  return client.separator ? [...client.cli.args, command, '--', ...args] : [...client.cli.args, command, ...args];
};
const nest = (path, value) => path.reduceRight((inner, key) => ({ [key]: inner }), value);
const entryOf = (client) => (client.entry || server)(client.id);

export function onPath(binary) {
  const names = process.platform === 'win32' ? [`${binary}.cmd`, `${binary}.exe`] : [binary];
  return (process.env.PATH || '').split(delimiter).map((dir) => names.map((name) => join(dir, name))).flat().find((file) => existsSync(file)) || null;
}

export function clientCatalogue() {
  return CLIENTS.map((client) => {
    const file = client.file ? client.file() : null;
    const detected = !!((client.cli && onPath(client.cli.binary)) || (file && existsSync(dirname(file))));
    const command = client.id === 'chatgpt-web' ? `tunnel-client init --sample sample_mcp_stdio_local --profile sidegate --tunnel-id <TUNNEL_ID> --mcp-command "${[launch('chatgpt-web').command, ...launch('chatgpt-web').args].map(quote).join(' ')}"`
      : client.cli ? [client.cli.binary, ...fullArgs(client)].map(quote).join(' ') : null;
    return {
      id: client.id, name: client.name, logo: `/logos/${client.logo}`, group: client.group || 'local', detected,
      install: client.group ? 'copy' : (client.cli && onPath(client.cli.binary)) || file ? 'automatic' : client.link ? 'link' : 'copy',
      command, config: client.at ? JSON.stringify(nest(client.at, entryOf(client)), null, 2) : null, configFile: file, link: client.link ? client.link() : null, note: client.note || (client.restart ? 'Restart the app afterwards.' : null),
    };
  });
}

// ---- editing JSON that may contain comments ----
// Only our own entry is touched, so everything else in the file, comments and
// layout included, stays as the person wrote it.
function scan(text, start = 0) {
  let i = start;
  const error = () => { throw new Error('The configuration file is not valid JSON. Fix it first, or add the block by hand.'); };
  const space = () => {
    for (;;) {
      while (/\s/.test(text[i] || '')) i++;
      if (text.startsWith('//', i)) { while (i < text.length && text[i] !== '\n') i++; }
      else if (text.startsWith('/*', i)) { const end = text.indexOf('*/', i); if (end < 0) error(); i = end + 2; }
      else return;
    }
  };
  const string = () => { const from = i; if (text[i] !== '"') error(); i++; while (text[i] !== '"') { if (i >= text.length) error(); i += text[i] === '\\' ? 2 : 1; } i++; return JSON.parse(text.slice(from, i)); };
  const value = () => {
    space();
    const node = { from: i, members: null };
    if (text[i] === '{') {
      node.members = []; i++;
      for (;;) {
        space();
        if (text[i] === '}') { node.close = i; i++; break; }
        if (text[i] === ',') { i++; continue; }
        const keyFrom = i; const key = string(); space(); if (text[i] !== ':') error(); i++;
        const child = value(); node.members.push({ key, keyFrom, child });
      }
    } else if (text[i] === '[') { i++; for (;;) { space(); if (text[i] === ']') { i++; break; } if (text[i] === ',') { i++; continue; } value(); } }
    else if (text[i] === '"') string();
    else { while (i < text.length && !/[\s,}\]/]/.test(text[i])) i++; if (i === node.from) error(); }
    node.to = i;
    return node;
  };
  const root = value();
  space();
  if (i < text.length || !root.members) error();
  return root;
}

export function setEntry(text, path, entry) {
  const source = text.trim() ? text : '{}';
  let node = scan(source);
  let depth = 0;
  for (; depth < path.length; depth++) {
    const member = node.members && node.members.findLast((m) => m.key === path[depth]);
    if (!member) break;
    node = member.child;
    if (depth < path.length - 1 && !node.members) throw new Error(`"${path[depth]}" in the configuration file is not an object`);
  }
  const indent = (level) => '  '.repeat(level);
  const block = (value, level) => JSON.stringify(value, null, 2).replace(/\n/g, `\n${indent(level)}`);
  if (depth === path.length) return source.slice(0, node.from) + block(entry, depth) + source.slice(node.to);
  const added = `${JSON.stringify(path[depth])}: ${block(nest(path.slice(depth + 1), entry), depth + 1)}`;
  if (!node.members.length) return `${source.slice(0, node.close).trimEnd()}\n${indent(depth + 1)}${added}\n${indent(depth)}${source.slice(node.close)}`;
  const last = node.members.at(-1).child.to;
  return `${source.slice(0, last)},\n${indent(depth + 1)}${added}${source.slice(last)}`;
}

// The entry this program wrote when it was called Sidedoor. Another program may
// use that name too, so only one that starts this program is taken out.
function withoutOldEntry(text, path) {
  if (!text.trim()) return text;
  const old = [...path.slice(0, -1), OLD_NAME];
  let node = scan(text);
  for (const key of old) { const member = node.members && node.members.findLast((m) => m.key === key); if (!member) return text; node = member.child; }
  return /[\\/]bin[\\/]+sidedoor\.js"\s*,\s*"mcp"/.test(text.slice(node.from, node.to)) ? removeEntry(text, old) : text;
}

export function removeEntry(text, path) {
  let node = scan(text);
  for (let depth = 0; depth < path.length; depth++) {
    const index = node.members ? node.members.findLastIndex((m) => m.key === path[depth]) : -1;
    if (index < 0) return text;
    const member = node.members[index];
    if (depth < path.length - 1) { node = member.child; continue; }
    const before = node.members[index - 1];
    const after = node.members[index + 1];
    const from = before ? before.child.to : member.keyFrom;
    // Alone, its trailing comma goes too.
    const alone = member.child.to + /^\s*,?/.exec(text.slice(member.child.to))[0].length;
    const to = before ? member.child.to : after ? after.keyFrom : alone;
    return text.slice(0, from) + text.slice(to);
  }
  return text;
}

// The backup is the file as it was before Sidegate was first in it.
function writeSafely(path, content, backup) {
  mkdirSync(dirname(path), { recursive: true });
  // Configuration kept elsewhere and linked here stays linked.
  const file = existsSync(path) ? realpathSync(path) : path;
  if (backup && existsSync(file)) copyFileSync(file, `${path}.before-sidegate`);
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, content, { mode: 0o600 });
  renameSync(temporary, file);
}

const find = (id) => { const client = CLIENTS.find((c) => c.id === id); if (!client) throw new Error(`Unknown client "${id}". Known: ${CLIENTS.map((c) => c.id).join(', ')}`); return client; };

function runCli(client, args) {
  const done = spawnSync(client.cli.binary, args, { encoding: 'utf8', timeout: 30_000, shell: process.platform === 'win32' });
  if (done.error || done.status !== 0) throw new Error(`${client.cli.binary} did not accept the change: ${(done.stderr || done.stdout || done.error && done.error.message || '').trim().slice(0, 400)}`);
}

// Shows, or makes, the change that adds Sidegate to a client.
export async function install(id, { dryRun = true, ctx, agentId } = {}) {
  const client = find(id);
  const useCli = client.cli && onPath(client.cli.binary);
  if (!useCli && !client.file) throw new Error(client.note || `Add Sidegate to ${client.name} by hand with the block shown.`);
  const result = { client: id, command: null, file: null, before: null, after: null, applied: false };
  if (useCli) result.command = [client.cli.binary, ...fullArgs(client)].map(quote).join(' ');
  else {
    result.file = client.file();
    result.before = existsSync(result.file) ? readFileSync(result.file, 'utf8') : '';
    result.after = setEntry(withoutOldEntry(result.before, client.at), client.at, entryOf(client));
  }
  if (dryRun) return result;
  // An agent created in the app is handed its token here, never through the
  // client's own configuration.
  if (ctx && agentId) { const rotated = ctx.agents.rotate(agentId); if (rotated) saveToken(id, rotated.token); }
  if (useCli) {
    // Adding twice is an error for some clients: only then, replace.
    try { runCli(client, fullArgs(client)); }
    catch (error) {
      if (!client.remove) throw error;
      try { runCli(client, client.remove); } catch { throw error; }
      runCli(client, fullArgs(client));
    }
  } else if (result.after !== result.before) writeSafely(result.file, result.after, removeEntry(result.before.trim() ? result.before : '{}', client.at) === (result.before.trim() ? result.before : '{}'));
  return { ...result, applied: true };
}

export async function uninstall(id) {
  const client = find(id);
  if (client.cli && client.remove && onPath(client.cli.binary)) { runCli(client, client.remove); return { client: id, applied: true }; }
  const file = client.file && client.file();
  if (!file || !existsSync(file)) return { client: id, applied: false };
  const before = readFileSync(file, 'utf8');
  const after = removeEntry(withoutOldEntry(before, client.at), client.at);
  if (after !== before) writeSafely(file, after, false);
  return { client: id, file, applied: after !== before };
}
