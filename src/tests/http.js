// The request a test sends: address, authentication, cookies, body, redirects.
import { sendRequest } from '../lib/proxy.js';
import { tryParse } from '../lib/json.js';
import { StepError } from './errors.js';
import { shownBody, shownHeaders } from './variables.js';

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
  let url = variables.text(text).trim();
  const base = variables.find('baseUrl');
  if (url.startsWith('/') && base) url = String(base).replace(/\/$/, '') + url;
  try { return new URL(url); } catch { throw new StepError(url.startsWith('/') ? `"${url}" has no host. Write the full address or set the variable baseUrl` : `"${url}" is not a full address, for example http://localhost:3000/orders`); }
}

// → { url, method, headers, body } ready to send, as often as needed
export async function prepare(step, run) {
  const { variables, secrets } = run;
  const headers = variables.map(step.headers);
  const url = addressOf(step.url, variables);
  for (const [name, value] of Object.entries(variables.map(step.query))) url.searchParams.append(name, value);
  if (step.auth) {
    const { type } = step.auth;
    const text = (name) => { const value = variables.text(step.auth[name] || ''); return value; };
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
  return { url: url.toString(), method: step.method, headers, body };
}

export async function send(prepared, step, run) {
  let { url, method, headers, body } = prepared;
  const started = performance.now();
  const timeoutMs = step.timeoutMs || 30_000;
  const redirects = [];
  for (;;) {
    run.mayReach(url);
    const cookie = run.jar.header(url);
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
    if (to.origin !== new URL(url).origin) headers = Object.fromEntries(Object.entries(headers).filter(([name]) => !/^(authorization|cookie|x-api-key)$/i.test(name)));
    if (sent.status === 303 || (sent.status < 303 && method === 'POST')) {
      method = method === 'HEAD' ? 'HEAD' : 'GET';
      body = null;
      headers = Object.fromEntries(Object.entries(headers).filter(([name]) => !/^content-/i.test(name)));
    }
    url = to.toString();
  }
}

// What checks look at.
export function subjectOf(answer, extra = {}) {
  const parsed = answer.text ? tryParse(answer.text) : { ok: false };
  return { status: answer.status, headers: answer.headers, text: answer.text ?? '', body: parsed.ok ? parsed.value : answer.text || undefined, time: answer.timeMs, size: answer.bytes.length, ...extra };
}
export const shownRequest = ({ url, method, headers, body }) => ({ method, url, headers: shownHeaders(headers), ...shownBody(body ? body.toString('utf8') : null) });
export const shownResponse = (answer) => ({ status: answer.status, headers: shownHeaders(answer.headers), ...shownBody(answer.text === null ? `[${answer.bytes.length} bytes that are not text]` : answer.text), timeMs: answer.timeMs, size: answer.bytes.length, ...(answer.redirects.length ? { redirects: answer.redirects } : {}) });
