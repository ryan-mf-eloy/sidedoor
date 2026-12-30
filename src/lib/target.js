// Rules for every URL Sidedoor itself calls (forwarding, replay, callbacks).
// HOP_HEADER marks that traffic: the ingest listener uses it to stop forwarding
// loops, and the admin listener refuses any request that carries it.
import { isIP } from 'node:net';

export const HOP_HEADER = 'x-sidedoor-hop';
export const MAX_HOPS = 5;

export function hopCount(headers) {
  const n = parseInt(headers && headers[HOP_HEADER], 10);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

export function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '::1' || host === '::' || host === '0.0.0.0') return true;
  if (host.startsWith('::ffff:')) return true;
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
