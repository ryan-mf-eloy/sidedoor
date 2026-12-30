// The one way Sidegate passes an HTTP request on: used by forwarding and replay.
import { isUtf8 } from 'node:buffer';
import { HOP_HEADER, targetProblem } from './target.js';

// Connection-level fields belong to one hop; fetch sets its own.
const NOT_FORWARDED = new Set(['host', 'content-length', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'http2-settings', 'expect', 'accept-encoding', HOP_HEADER]);
// fetch already decoded the body, so its framing headers no longer apply.
const NOT_RETURNED = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'proxy-connection', 'trailer', 'upgrade']);
const CREDENTIALS = /^(authorization|proxy-authorization|cookie|x-api-key)$|signature/i;

export function buildTargetUrl(target, { subpath = '', rawQuery = '' } = {}) {
  const url = new URL(target);
  if (subpath && subpath !== '/') {
    const base = url.pathname.replace(/\/$/, '');
    url.pathname = base + subpath;
    // What is added may not climb out of the address a person chose.
    if (base && url.pathname !== base && !url.pathname.startsWith(`${base}/`)) throw new Error('the path leaves the address requests are passed on to');
  }
  const extra = rawQuery.replace(/^\?/, '');
  if (extra) url.search = url.search ? `${url.search}&${extra}` : `?${extra}`;
  return url.toString();
}

export async function sendRequest({ target, method, rawHeaders = [], extraHeaders = {}, body, subpath, rawQuery, hop = 0, adminPort, timeoutMs = 10_000, maxResponseBytes = 5 * 1024 * 1024, dropCredentials = false, signal }) {
  const started = Date.now();
  const failed = (reason) => ({ ok: false, status: 502, headers: {}, bytes: Buffer.alloc(0), text: '', error: reason, durationMs: Date.now() - started, target });
  const problem = targetProblem(target, { adminPort });
  if (problem) return failed(problem);
  let url;
  try { url = buildTargetUrl(target, { subpath, rawQuery }); } catch (error) { return failed(error.message); }
  const perHop = new Set(rawHeaders.filter(([k]) => k.toLowerCase() === 'connection').flatMap(([, v]) => String(v).toLowerCase().split(',').map((s) => s.trim())));
  const replaced = new Set(Object.keys(extraHeaders).map((k) => k.toLowerCase()));
  const headers = new Headers();
  for (const [name, value] of rawHeaders) {
    const key = name.toLowerCase();
    if (NOT_FORWARDED.has(key) || perHop.has(key) || replaced.has(key)) continue;
    if (dropCredentials && CREDENTIALS.test(key)) continue;
    try { headers.append(name, value); } catch { /* not expressible, e.g. a control character */ }
  }
  for (const [name, value] of Object.entries(extraHeaders)) if (value != null) headers.set(name, String(value));
  headers.set(HOP_HEADER, String(hop + 1));
  const sendsBody = method !== 'GET' && method !== 'HEAD' && body != null && body.length > 0;
  try {
    const response = await fetch(url, { method, headers, body: sendsBody ? body : undefined, redirect: 'manual', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) });
    const chunks = [];
    let size = 0;
    if (response.body) {
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > maxResponseBytes) return { ...failed(`response is larger than ${maxResponseBytes} bytes`), target: url };
        chunks.push(chunk);
      }
    }
    const bytes = Buffer.concat(chunks);
    const out = {};
    response.headers.forEach((value, name) => { if (!NOT_RETURNED.has(name)) out[name] = value; });
    const cookies = response.headers.getSetCookie();
    if (cookies.length) out['set-cookie'] = cookies;
    return { ok: true, status: response.status, statusText: response.statusText, headers: out, bytes, text: isUtf8(bytes) ? bytes.toString('utf8') : null, durationMs: Date.now() - started, target: url };
  } catch (error) {
    const cause = error && error.cause;
    const reason = error && error.name === 'TimeoutError' ? `no response in ${timeoutMs} ms` : cause && (cause.code || cause.message) || String(error && error.message || error);
    return { ...failed(reason), target: url };
  }
}
