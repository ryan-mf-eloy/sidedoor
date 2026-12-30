// Rules for every URL Sidegate itself calls (forwarding, replay, callbacks).
// HOP_HEADER marks that traffic: the ingest listener uses it to stop forwarding
// loops, and the admin listener refuses any request that carries it.
import { isIP } from 'node:net';

export const HOP_HEADER = 'x-sidegate-hop';
export const TAG_HEADER = 'x-sidegate-tag';
export const MAX_HOPS = 5;

export function hopCount(headers) {
  const n = parseInt(headers && headers[HOP_HEADER], 10);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

// The endpoint a path belongs to: the first segment that is not empty.
export const slugOf = (pathname) => String(pathname).split('/').find(Boolean) || '';

export function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '::1' || host === '::' || host === '0.0.0.0') return true;
  if (host.startsWith('::ffff:')) {
    // The URL parser writes the embedded IPv4 address as two hexadecimal groups.
    const tail = host.slice(7);
    const groups = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    const ipv4 = groups ? [parseInt(groups[1], 16) >> 8, parseInt(groups[1], 16) & 255, parseInt(groups[2], 16) >> 8, parseInt(groups[2], 16) & 255].join('.') : tail;
    return ipv4.startsWith('127.') || ipv4 === '0.0.0.0';
  }
  return isIP(host) === 4 && host.startsWith('127.');
}

// "localhost:3000/hook" is what people type for an address.
export const withScheme = (text) => (/^[\w-]+(\.[\w-]+)*:\d{1,5}([/?#]|$)/.test(text) || /^\[[\da-f:]+\](:\d+)?([/?#]|$)/i.test(text) ? `http://${text}` : text);
// Why nothing answered, in words. The technical name stays after it.
export function plainReason(error) {
  const text = String(error || '');
  const words = /ECONNREFUSED/.test(text) ? 'nothing is running there' : /ENOTFOUND|EAI_AGAIN/.test(text) ? 'there is no such host' : /^no response in|TimeoutError|ETIMEDOUT/.test(text) ? 'it took too long' : /ECONNRESET|UND_ERR_SOCKET/.test(text) ? 'it closed the connection without answering' : '';
  return words ? `${words} (${text})` : text;
}

// Returns an error message, or null when the URL is an acceptable destination.
export function targetProblem(value, { adminPort } = {}) {
  let url;
  try { url = new URL(String(value)); } catch { return 'Enter a full URL, for example http://localhost:3000/webhook'; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'Only http and https URLs are supported';
  const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
  if (adminPort && port === Number(adminPort) && isLoopbackHost(url.hostname)) return 'The Sidegate admin port cannot be a destination';
  return null;
}
