// What the documentation says has to be true: links lead somewhere, examples
// work, and no command, setting or event is missing or made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import WebSocket from 'ws';
import { startSidegate } from 'sidegate';
import { EVENT_CATALOG } from '../src/lib/eventCatalog.js';
import { HMAC_PRESETS } from '../src/lib/hmac.js';
import { TOOLS } from '../src/mcp/tools.js';
import { STEP_TYPES } from '../src/tests/definition.js';
import { OPS } from '../src/tests/checks.js';

const HERE = /^https:\/\/(raw\.githubusercontent\.com\/ryan-mf-eloy\/sidegate|github\.com\/ryan-mf-eloy\/sidegate\/blob)\/main\//;
const guides = ['README.md', ...readdirSync('docs').filter((name) => name.endsWith('.md')).map((name) => `docs/${name}`)];
const text = Object.fromEntries(guides.map((file) => [file, readFileSync(file, 'utf8').replaceAll('\r\n', '\n')]));
const withoutCode = (source) => source.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
const anchor = (title) => title.trim().toLowerCase().replace(/[`*]/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
const anchors = (source) => new Set([...source.replace(/```[\s\S]*?```/g, '').matchAll(/^#{1,6} (.+)$/gm)].map(([, title]) => anchor(title)));

test('every link and picture of the documentation leads somewhere', () => {
  const broken = [];
  const used = new Set();
  for (const [file, source] of Object.entries(text)) {
    const plain = withoutCode(source);
    const targets = [...plain.matchAll(/\]\(([^)\s]+)\)/g), ...plain.matchAll(/(?:href|src|srcset)="([^"]+)"/g)].map((found) => found[1]);
    for (const found of targets) {
      // The README is also shown by npm, which has no copy of the guides and pictures.
      const target = found.replace(HERE, '');
      if (/^https?:/.test(target)) continue;
      const [path, hash] = target.split('#');
      const to = path ? relative('.', join(dirname(file), path)).replaceAll('\\', '/') : file;
      if (!existsSync(to)) { broken.push(`${file}: ${target}`); continue; }
      used.add(to);
      if (hash && text[to] && !anchors(text[to]).has(hash)) broken.push(`${file}: ${target}`);
    }
  }
  assert.deepEqual(broken, []);
  const unused = readdirSync('docs/screenshots').filter((name) => !used.has(`docs/screenshots/${name}`));
  assert.deepEqual(unused, [], 'pictures nobody sees');
});

test('every configuration file in the documentation can be applied, and works', async (t) => {
  const sg = await startSidegate();
  t.after(() => sg.stop());
  let files = 0;
  for (const [file, source] of Object.entries(text)) {
    for (const [, yaml] of source.matchAll(/```yaml\n([\s\S]*?)```/g)) {
      const variables = Object.fromEntries([...yaml.matchAll(/\$\{([A-Z_]+)\}/g)].map(([, name]) => [name, name === 'CALLBACK_SECRET' ? 'whsec_c2VjcmV0' : 'secret']));
      const done = await sg.call('POST', '/config/apply', { body: { text: yaml, variables } });
      assert.deepEqual([done.problems, done.missingVariables], [[], []], file);
      files++;
    }
  }
  assert.ok(files >= 4);

  const json = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer secret' }, body: JSON.stringify(body) });
  const charge = (body) => fetch(`${sg.url}/payments/charges`, json(body)).then((r) => r.status);
  await sg.call('POST', '/config/apply', { body: { text: text['docs/reference.md'].match(/```yaml\n([\s\S]*?)```/)[1], variables: { STRIPE_WEBHOOK_SECRET: 'whsec_x', PAYMENTS_TOKEN: 'secret', CALLBACK_SECRET: 'whsec_c2VjcmV0' } } });
  assert.deepEqual([await charge({ amount: 10 }), await charge({ amount: 200000 }), await charge({})], [201, 402, 422]);

  const product = (id) => fetch(`${sg.url}/catalog`, json({ query: 'query($id: ID!) { product(id: $id) { name } }', variables: { id } })).then((r) => r.json());
  assert.deepEqual([await product('1'), await product('2')], [{ data: { product: { name: 'Shirt' } } }, { data: { product: null } }]);

  const socket = new WebSocket(`${sg.url.replace('http', 'ws')}/support-chat`);
  const messages = [];
  await new Promise((resolve, reject) => {
    socket.on('error', reject);
    socket.on('message', (data) => {
      messages.push(JSON.parse(data));
      if (messages.length === 1) socket.send('{"type":"login"}');
      if (messages.length === 2) socket.send('{"type":"message","text":"hello"}');
      if (messages.length === 3) resolve();
    });
  });
  socket.close();
  assert.equal(messages[2].text, 'You said hello');
});

test('commands, settings, events, signatures and tools are all documented', () => {
  const reference = text['docs/reference.md'];
  const help = execFileSync(process.execPath, ['bin/sidegate.js', '--help'], { encoding: 'utf8' });
  const commands = [...help.split('Options:')[0].matchAll(/^ {2}((?:mcp )?[a-z]+)/gm)].map((found) => found[1]).filter((name) => name !== 'mcp');
  for (const name of commands) assert.ok(reference.includes(`\`sidegate ${name}`), `sidegate ${name}`);
  for (const [option] of help.split('Options:')[1].matchAll(/--[a-z-]+/g)) if (!['--version', '--help'].includes(option)) assert.ok(reference.includes(option), option);

  const read = new Set();
  const sources = (dir) => readdirSync(dir, { recursive: true }).filter((name) => String(name).endsWith('.js')).map((name) => join(dir, String(name)));
  for (const file of sources('src')) for (const [, name] of readFileSync(file, 'utf8').matchAll(/env\.(SIDEGATE_[A-Z_]+)/g)) read.add(name);
  read.delete('SIDEGATE_CLIENT_HOME'); // for tests
  const told = new Set([...reference.matchAll(/^\| `(SIDEGATE_[A-Z_]+)`/gm)].map((found) => found[1]));
  assert.deepEqual([...told].sort(), [...read].sort());

  const webhooks = text['docs/webhooks.md'];
  for (const provider of EVENT_CATALOG) for (const event of provider.events) assert.ok(webhooks.includes(`\`${event.type}\``), `${provider.id} ${event.type}`);
  for (const [name, preset] of Object.entries(HMAC_PRESETS)) if (name !== 'custom') assert.ok(webhooks.includes(`\`${preset.header}\``), name);
  assert.match(text['README.md'], new RegExp(`Send signed events</b> of ${EVENT_CATALOG.length} providers`));
  for (const file of ['README.md', 'docs/agents.md']) assert.ok(text[file].includes(`${TOOLS.length} tools`), `${file} says how many tools there are`);
});

test('the tests of the guide run as written, and its words are all of them', async (t) => {
  const guide = text['docs/tests.md'];
  const sg = await startSidegate();
  const secret = 'whsec_guide_secret';
  const orders = new Map();
  const sold = new Set();
  // The shop the guide speaks about.
  const shop = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const answer = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
    const [, at, id] = req.url.split('/');
    if (at === 'checkout') {
      const { amount, item } = JSON.parse(body);
      if (item) return answer(sold.has(item) ? 409 : sold.add(item) && 201, {});
      const paid = await fetch(`${sg.url}/payments/charges`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ amount }) });
      if (!paid.ok) return answer(402, { message: 'The card was declined' });
      const order = `ord_${orders.size + 1}`;
      orders.set(order, Date.now());
      return answer(201, { id: order, status: 'paid' });
    }
    if (at === 'items') return answer(200, { id, left: 1 });
    if (at === 'orders') { if (req.method === 'DELETE') orders.delete(id); return answer(200, { state: Date.now() - orders.get(id) > 700 ? 'confirmed' : 'new' }); }
    const [, time, given] = /t=(\d+),v1=(\w+)/.exec(req.headers['stripe-signature'] || '') || [];
    return answer(given === createHmac('sha256', secret).update(`${time}.${body}`).digest('hex') ? 200 : 400, {});
  });
  await new Promise((resolve) => { shop.listen(0, '127.0.0.1', resolve); });
  t.after(async () => { shop.close(); shop.closeAllConnections(); await sg.stop(); });
  const [, yaml] = /```yaml\n([\s\S]*?)```/.exec(guide);
  assert.deepEqual((await sg.call('POST', '/config/apply', { body: { text: yaml, variables: { STRIPE_WEBHOOK_SECRET: secret } } })).problems, []);
  const run = await sg.runTests({ variables: { shop: `http://127.0.0.1:${shop.address().port}` } });
  assert.deepEqual([run.passed, run.failed, orders.size], [5, 0, 0]);

  const words = guide.slice(guide.indexOf('### All the words'), guide.indexOf('## Bring tests'));
  for (const word of [...STEP_TYPES, ...OPS.filter((op) => !['equals', 'not_equal'].includes(op)), 'copies', 'duplicates', 'shuffle', 'retries', 'badSignatures', 'onlyNew', 'followRedirects', 'multipart', 'cleanup', 'every']) assert.ok(new RegExp(`\`[^\`]*${word.replace(/[<>=]/g, '\\$&')}[^\`]*\``).test(words), word);
});
