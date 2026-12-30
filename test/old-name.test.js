// The program was called Sidedoor: what people already have keeps working.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io } from 'socket.io-client';
import { startSidegate } from 'sidegate';
import { newOrOld } from '../src/mcp/paths.js';
import { install } from '../src/mcp/clients.js';
import { readConfig } from '../src/lib/configFile.js';
import { detectKind } from '../src/lib/importers.js';

const folder = (t) => { const dir = mkdtempSync(join(tmpdir(), 'sidegate-old-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const configured = (env) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', "import { loadConfig, dataDir } from './src/config.js'; const c = loadConfig(); console.log(JSON.stringify({ db: c.dbPath, port: c.adminPort, dir: dataDir() }))"], { env: { ...process.env, ...env }, encoding: 'utf8' }));

test('an existing database and the old settings are found', (t) => {
  const dir = folder(t);
  assert.equal(newOrOld(dir, 'new', 'old'), join(dir, 'new'));
  mkdirSync(join(dir, 'old'));
  assert.equal(newOrOld(dir, 'new', 'old'), join(dir, 'old'));
  mkdirSync(join(dir, 'new'));
  assert.equal(newOrOld(dir, 'new', 'old'), join(dir, 'new'));
  writeFileSync(join(dir, 'sidedoor.db'), '');
  assert.deepEqual(configured({ SIDEDOOR_HOME: dir, SIDEDOOR_PORT: '4999' }), { db: join(dir, 'sidedoor.db'), port: 4999, dir });
  assert.equal(configured({ SIDEDOOR_HOME: dir, SIDEDOOR_PORT: '4999', SIDEGATE_PORT: '4998' }).port, 4998);
  writeFileSync(join(dir, 'sidegate.db'), '');
  assert.equal(configured({ SIDEDOOR_HOME: dir }).db, join(dir, 'sidegate.db'));
});

test('a file written under the old name is read', () => {
  const text = 'sidedoor: 1\nendpoints: []\n';
  assert.deepEqual(readConfig(text).endpoints, []);
  assert.equal(detectKind(text), 'sidegate');
});

test('Socket.IO clients on the old path still connect', async (t) => {
  const sg = await startSidegate();
  t.after(() => sg.stop());
  await sg.call('POST', '/endpoints', { body: { type: 'mock', protocol: 'socketio', name: 'Old', slug: 'old' } });
  for (const transports of [['polling'], ['websocket']]) {
    const client = io(`${sg.url}/old`, { path: '/_sidedoor/socket.io/', transports, reconnection: false });
    await new Promise((resolve, reject) => { client.on('connect', resolve); client.on('connect_error', reject); });
    client.close();
  }
});

test('installing again replaces our old entry, and only ours', async (t) => {
  const home = folder(t);
  const before = { SIDEGATE_CLIENT_HOME: process.env.SIDEGATE_CLIENT_HOME, PATH: process.env.PATH };
  Object.assign(process.env, { SIDEGATE_CLIENT_HOME: home, PATH: '' });
  t.after(() => { for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  const file = join(home, '.cursor', 'mcp.json');
  mkdirSync(join(home, '.cursor'));
  const names = async (entry) => { writeFileSync(file, JSON.stringify({ mcpServers: { sidedoor: entry } }, null, 2)); await install('cursor', { dryRun: false }); return Object.keys(JSON.parse(readFileSync(file, 'utf8')).mcpServers); };
  assert.deepEqual(await names({ command: 'node', args: ['/x/bin/sidedoor.js', 'mcp', '--client', 'cursor'] }), ['sidegate']);
  assert.deepEqual(await names({ command: 'node', args: ['C:\\x\\bin\\sidedoor.js', 'mcp'] }), ['sidegate']);
  assert.deepEqual(await names({ command: 'npx', args: ['another-program'] }), ['sidedoor', 'sidegate']);
  assert.ok(existsSync('bin/sidedoor.js'), 'agents connected before start this file');
  assert.match(execFileSync(process.execPath, ['bin/sidedoor.js', '--version'], { encoding: 'utf8' }), /\d+\.\d+/);
});
