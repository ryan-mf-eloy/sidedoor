// Rules for every URL Sidedoor itself calls (forwarding, replay, callbacks).
// HOP_HEADER marks that traffic: the ingest listener uses it to stop forwarding
// loops, and the admin listener refuses any request that carries it.
import { isIP } from 'node:net';

export const HOP_HEADER = 'x-sidedoor-hop';
export const TAG_HEADER = 'x-sidedoor-tag';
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

// Returns an error message, or null when the URL is an acceptable destination.
export function targetProblem(value, { adminPort } = {}) {
  let url;
  try { url = new URL(String(value)); } catch { return 'Enter a full URL, for example http://localhost:3000/webhook'; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'Only http and https URLs are supported';
  const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
  if (adminPort && port === Number(adminPort) && isLoopbackHost(url.hostname)) return 'The Sidedoor admin port cannot be a destination';
  return null;
}
