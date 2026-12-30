// Browser-side protection for the admin listener. Binding to localhost does not
// stop a web page: it can post across origins, or point its own DNS name at
// 127.0.0.1. Names are therefore checked, and cross-origin callers are refused.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isIP } from 'node:net';
import { HOP_HEADER, isLoopbackHost } from '../lib/target.js';

export const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function tokenMatches(header, token) {
  const given = /^Bearer\s+(.+)$/i.exec(header || '');
  const digest = (value) => createHash('sha256').update(value).digest();
  return !!given && timingSafeEqual(digest(given[1].trim()), digest(token));
}

// An admin listener others can reach needs a password. Created once and kept in
// the data folder, readable by the owner only.
export function ensureAdminToken(config, folder) {
  // 0.0.0.0 and :: also mean "this machine" as a destination, but as a
  // listening address they mean everyone.
  const everyone = ['0.0.0.0', '::'].includes(config.adminHost);
  if (config.adminToken || (isLoopbackHost(config.adminHost) && !everyone)) return null;
  const file = join(folder, 'admin-token');
  try { config.adminToken = readFileSync(file, 'utf8').trim(); } catch { /* first start */ }
  if (!config.adminToken) {
    config.adminToken = randomBytes(24).toString('base64url');
    mkdirSync(folder, { recursive: true });
    writeFileSync(file, `${config.adminToken}\n`, { mode: 0o600 });
  }
  return file;
}

function hostAllowed(header, config) {
  let hostname;
  try { hostname = new URL(`http://${header}`).hostname.toLowerCase(); } catch { return false; }
  // DNS rebinding needs a name, so literal addresses are safe to accept.
  if (isIP(hostname.replace(/^\[|\]$/g, '')) || isLoopbackHost(hostname)) return true;
  return hostname === String(config.adminHost).toLowerCase() || config.allowedHosts.includes(hostname);
}

// Returns { status, error } when the request must be refused, otherwise null.
export function adminRequestProblem(req, config, { api, open = false }) {
  const host = req.headers.host;
  if (!host || !hostAllowed(host, config)) {
    return { status: 403, error: 'Host not allowed. Add it to SIDEDOOR_ALLOWED_HOSTS to use this name.' };
  }
  if (req.headers[HOP_HEADER]) return { status: 403, error: 'Forwarded and replayed traffic cannot reach the admin API' };
  if (!api) return null;
  const { origin } = req.headers;
  if (origin && origin !== `http://${host}` && origin !== `https://${host}`) return { status: 403, error: 'Cross-origin request refused' };
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return { status: 403, error: 'Cross-origin request refused' };
  const hasBody = Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'];
  if (hasBody && !/^application\/([\w.+-]+\+)?json\b/i.test(req.headers['content-type'] || '')) {
    return { status: 415, error: 'Send request bodies as application/json' };
  }
  if (config.adminToken && !open && !tokenMatches(req.headers.authorization, config.adminToken)) {
    return { status: 401, code: 'unauthenticated', error: 'Sign in with the admin token' };
  }
  return null;
}
