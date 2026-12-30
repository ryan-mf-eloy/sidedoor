// The request a test sends: address, authentication, cookies, body, redirects.
import { sendRequest } from '../lib/proxy.js';
import { tryParse } from '../lib/json.js';
import { isLoopbackHost, withScheme } from '../lib/target.js';
import { StepError } from './errors.js';
import { SENSITIVE_NAME } from './names.js';
import { MASK, shownBody, shownHeaders } from './variables.js';

const MAX_REDIRECTS = 10;
const lower = (headers, name) => Object.keys(headers).find((key) => key.toLowerCase() === name);

async function bodyOf(step, variables, headers) {
  const type = step.bodyType || (step.body ? 'text' : 'none');
  const give = (value) => { if (!lower(headers, 'content-type')) headers['Content-Type'] = value; };
  if (type === 'none' || (step.body == null && type !== 'graphql')) return null;
  if (type === 'json') { give('application/json'); return Buffer.from(variables.text(step.body, { json: true })); }
  if (type === 'graphql') {
    give('application/json');
    const text = step.variables ? variables.text(step.variables, { json: true }) : '';
    const values = tryParse(text);
    if (!values.ok) throw new StepError('The GraphQL variables are not valid JSON');
    return Buffer.from(JSON.stringify({ query: variables.text(step.body || ''), ...(values.value === undefined ? {} : { variables: values.value }) }));
  }
  if (type === 'form' || type === 'multipart') {
    const fields = tryParse(variables.text(step.body, { json: true }));
    if (!fields.ok || !fields.value || typeof fields.value !== 'object') throw new StepError('The form fields are not a valid JSON object');
    if (!Object.keys(fields.value).length) return null;
    const entries = Object.entries(fields.value).flatMap(([name, value]) => [].concat(value).map((item) => [name, item]));
    if (type === 'form') { give('application/x-www-form-urlencoded'); return Buffer.from(new URLSearchParams(entries.map(([name, value]) => [name, typeof value === 'object' ? JSON.stringify(value) : String(value)])).toString()); }
    const form = new FormData();
    for (const [name, value] of entries) {
      // { "filename": "a.txt", "content": "…" } is a file; base64 for other bytes.
      if (value && typeof value === 'object' && value.filename) form.append(name, new Blob([value.base64 ? Buffer.from(value.base64, 'base64') : String(value.content ?? '')], { type: value.type || 'application/octet-stream' }), value.filename);
      else form.append(name, typeof value === 'object' ? JSON.stringify(value) : String(value));
    }
    const encoded = new Response(form);
    const key = lower(headers, 'content-type');
    if (key) delete headers[key]; // the boundary has to be the real one
    headers['Content-Type'] = encoded.headers.get('content-type');
    return Buffer.from(await encoded.arrayBuffer());
  }
  give('text/plain; charset=utf-8');
  return Buffer.from(variables.text(step.body));
}

function addressOf(text, variables) {
  let url = withScheme(variables.line(text).trim());
  const base = variables.find('baseUrl');
  if (url.startsWith('/') && base) url = String(base).replace(/\/$/, '') + url;
  try { return new URL(url); } catch { throw new StepError(url.startsWith('/') ? `"${url}" has no host. Write the full address or set the variable baseUrl` : `"${url}" is not a full address, for example http://localhost:3000/orders`); }
}

// → { url, method, headers, body } ready to send, as often as needed
export async function prepare(step, run) {
  const { variables, secrets } = run;
  const headers = variables.map(step.headers);
  const [url, doubtful] = variables.trace(() => addressOf(step.url, variables));
  if (doubtful && run.vouch) run.vouch(url.toString());
  for (const [name, value] of Object.entries(variables.map(step.query))) url.searchParams.append(name, value);
  if (step.auth) {
    const { type } = step.auth;
    const text = (name) => { return variables.line(step.auth[name] || ''); };
    if (type === 'basic') { const pair = `${text('user')}:${text('pass')}`; secrets.add(text('pass')); secrets.add(pair); headers.Authorization = `Basic ${Buffer.from(pair).toString('base64')}`; }
    else {
      const token = text('token');
      secrets.add(token);
      if (type === 'bearer') headers.Authorization = `Bearer ${token}`;
      else if (step.auth.in === 'query') url.searchParams.set(text('name') || 'api_key', token);
      else headers[text('name') || 'X-Api-Key'] = token;
    }
  }
  if (!lower(headers, 'user-agent')) headers['User-Agent'] = 'Sidegate';
  const body = await bodyOf(step, variables, headers);
  if (body && body.length && (step.method === 'GET' || step.method === 'HEAD')) throw new StepError(`A ${step.method} request cannot carry a body. Use another method, or take the body out`);
  return { url: url.toString(), method: step.method, headers, body };
}

// Is this an endpoint of Sidegate itself?
export const isOwn = (address, run) => { try { const url = new URL(address); return isLoopbackHost(url.hostname) && Number(url.port) === Number(run.ctx.ingestPort); } catch { return false; } };

export async function send(prepared, step, run) {
  let { url, method, headers, body } = prepared;
  const started = performance.now();
  const timeoutMs = step.timeoutMs || 30_000;
  const redirects = [];
  for (;;) {
    run.mayReach(url);
    const cookie = step.cookies === false ? '' : run.jar.header(url);
    prepared.cookies ??= cookie;
    const key = lower(headers, 'cookie');
    const sent = await sendRequest({
      target: url, method, body, adminPort: run.ctx.adminPort, signal: run.signal, maxResponseBytes: 20 * 1024 * 1024,
      timeoutMs: Math.max(1, Math.round(timeoutMs - (performance.now() - started))),
      extraHeaders: cookie ? { ...headers, [key || 'Cookie']: key ? `${headers[key]}; ${cookie}` : cookie } : headers,
    });
    const timeMs = Math.round(performance.now() - started);
    if (!sent.ok) return { ok: false, error: sent.error, url, timeMs };
    run.jar.store(url, sent.headers['set-cookie']);
    const next = [301, 302, 303, 307, 308].includes(sent.status) && step.followRedirects !== false && sent.headers.location;
    if (!next) return { ok: true, url, status: sent.status, headers: sent.headers, text: sent.text, bytes: sent.bytes, timeMs, redirects };
    if (redirects.length >= MAX_REDIRECTS) return { ok: false, error: `More than ${MAX_REDIRECTS} redirects`, url, timeMs };
    redirects.push(`${sent.status} ${url}`);
    const to = new URL(next, url);
    // An agent may have made the mock say this. A real service is another matter.
    if (run.vouch && isOwn(url, run) && !isLoopbackHost(to.hostname)) { run.mayReach(to.toString()); return { ok: false, error: `The mock redirects to ${to.origin}, outside this computer, which is not followed`, url, timeMs }; }
    // Credentials are for the one they were given to.
    if (to.origin !== new URL(url).origin) headers = Object.fromEntries(Object.entries(headers).filter(([name, value]) => !SENSITIVE_NAME.test(name) && !/[-_]key$/i.test(name) && !run.secrets.holds(value)));
    if (sent.status === 303 || (sent.status < 303 && method === 'POST')) {
      method = method === 'HEAD' ? 'HEAD' : 'GET';
      body = null;
      headers = Object.fromEntries(Object.entries(headers).filter(([name]) => !/^content-/i.test(name)));
    }
    url = to.toString();
  }
}

// Text in the encoding the server says, not only UTF-8. null for what is not text.
function textOf({ text, bytes, headers }) {
  if (text !== null) return text;
  const type = String(headers['content-type'] || '');
  const [, charset] = /charset=["']?([\w-]+)/i.exec(type) || [];
  if (!charset && !/^text\/|json|xml|javascript|urlencoded/i.test(type)) return null;
  try { return new TextDecoder(charset || 'latin1').decode(bytes); } catch { return null; }
}
// Numbers too long for a number stay as they were written, as text.
export function parseJson(text) {
  if (!text || !text.trim()) return undefined;
  try { return /\d{16}/.test(text) ? JSON.parse(text, (_key, value, { source } = {}) => (typeof value === 'number' && source && !Number.isSafeInteger(value) && /^-?\d{16,}$/.test(source) ? source : value)) : JSON.parse(text); }
  catch { return undefined; }
}

// The same with ordinary numbers, for a schema that asks for them.
export const asNumbers = (text) => { if (!/\d{16}/.test(text || '')) return {}; try { return { plain: JSON.parse(text) }; } catch { return {}; } };

// What checks look at.
export function subjectOf(answer, extra = {}) {
  const text = textOf(answer);
  const value = parseJson(text);
  return { status: answer.status, headers: answer.headers, text: text ?? '', body: value !== undefined ? value : text || undefined, ...asNumbers(text), time: answer.timeMs, size: answer.bytes.length, ...extra };
}
// Cookies are sent by themselves, so it is said which ones went along.
export const shownRequest = ({ url, method, headers, body, cookies }, clean) => ({ method, url: clean(url), headers: { ...shownHeaders(headers), ...(cookies ? { Cookie: cookies.replace(/=[^;]*/g, `=${MASK}`) } : {}) }, ...shownBody(body ? body.toString('utf8') : null, clean) });
export const shownResponse = (answer, clean) => ({ status: answer.status, headers: shownHeaders(answer.headers), ...shownBody(textOf(answer) ?? `[${answer.bytes.length} bytes that are not text]`, clean), timeMs: answer.timeMs, size: answer.bytes.length, ...(answer.redirects.length ? { redirects: answer.redirects } : {}) });
