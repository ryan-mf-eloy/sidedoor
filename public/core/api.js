// Admin API client.
const BASE = '/__sd/api/v1';
const TIMEOUT_MS = 30_000;
const TOKEN_KEY = 'sidedoor.token';

// Identifies this tab in change events, so it can ignore its own.
export const clientId = crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2);

let token = '';
try { token = sessionStorage.getItem(TOKEN_KEY) || ''; } catch { /* private mode */ }
export function setToken(value) {
  token = value;
  try { if (value) sessionStorage.setItem(TOKEN_KEY, value); else sessionStorage.removeItem(TOKEN_KEY); } catch { /* private mode */ }
}
export const authHeaders = () => (token ? { Authorization: `Bearer ${token}` } : {});

// Told about every outcome, to keep the connection state truthful.
let observer = () => {};
export function onOutcome(fn) { observer = fn; }

export class ApiError extends Error {
  constructor(message, { status = 0, code = '', fields = {} } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields || {};
  }
}

export async function request(method, path, body, { raw = false, keepalive = false } = {}) {
  let response;
  try {
    response = await fetch(BASE + path, {
      method,
      keepalive,
      headers: { ...authHeaders(), ...(method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-Sidedoor-Client': clientId }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (cause) {
    const error = new ApiError('Sidedoor did not answer', { code: 'offline' });
    error.cause = cause;
    observer(error);
    throw error;
  }
  if (raw && response.ok) return response;
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!response.ok) {
    const error = new ApiError((data && data.error) || `HTTP ${response.status}`, { status: response.status, code: data && data.code, fields: data && data.fields });
    observer(error);
    throw error;
  }
  observer(null);
  return data;
}

export const get = (path) => request('GET', path);
export const post = (path, body = {}) => request('POST', path, body);
export const put = (path, body) => request('PUT', path, body);
export const patch = (path, body) => request('PATCH', path, body);
export const del = (path, options) => request('DELETE', path, undefined, options);

// Fetched instead of linked: a link could not carry the sign-in token.
export async function download(path, fallbackName) {
  const response = await request('GET', path, undefined, { raw: true });
  const named = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') || '');
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = named ? named[1] : fallbackName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
