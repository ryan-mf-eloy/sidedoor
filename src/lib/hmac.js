// Webhook signatures: verification for incoming requests and signing for the
// ones Sidegate sends. Everything works on bytes, because re-encoding a body
// changes what was signed.
import { createHash, createHmac, createPublicKey, timingSafeEqual, verify as verifyDetached } from 'node:crypto';

export const HMAC_PRESETS = {
  stripe:      { algo: 'sha256', header: 'Stripe-Signature',       encoding: 'hex',    scheme: 'stripe' },
  github:      { algo: 'sha256', header: 'X-Hub-Signature-256',    encoding: 'hex',    scheme: 'body', prefix: 'sha256=' },
  shopify:     { algo: 'sha256', header: 'X-Shopify-Hmac-Sha256',  encoding: 'base64', scheme: 'body' },
  twilio:      { algo: 'sha1',   header: 'X-Twilio-Signature',     encoding: 'base64', scheme: 'twilio' },
  slack:       { algo: 'sha256', header: 'X-Slack-Signature',      encoding: 'hex',    scheme: 'slack', prefix: 'v0=' },
  meta:        { algo: 'sha256', header: 'X-Hub-Signature-256',    encoding: 'hex',    scheme: 'body', prefix: 'sha256=' },
  standard:    { algo: 'sha256', header: 'webhook-signature',      encoding: 'base64', scheme: 'standard' },
  mercadopago: { algo: 'sha256', header: 'X-Signature',            encoding: 'hex',    scheme: 'mercadopago' },
  pagbank:     { algo: 'sha256', header: 'x-authenticity-token',   encoding: 'hex',    scheme: 'pagbank' },
  woovi:       { algo: 'sha1',   header: 'X-OpenPix-Signature',    encoding: 'base64', scheme: 'body' },
  discord:     { algo: 'ed25519', header: 'X-Signature-Ed25519',   encoding: 'hex',    scheme: 'discord' },
  custom:      { algo: 'sha256', header: 'X-Signature',            encoding: 'hex',    scheme: 'body' },
};
export const HMAC_PROVIDERS = Object.keys(HMAC_PRESETS);
export const HMAC_ALGOS = ['sha1', 'sha256', 'sha384', 'sha512', 'ed25519'];
export const HMAC_ENCODINGS = ['hex', 'base64'];

export function presetFor(provider) {
  return Object.hasOwn(HMAC_PRESETS, String(provider)) ? HMAC_PRESETS[provider] : HMAC_PRESETS.custom;
}

// Case-insensitive header lookup.
export function getHeader(headers, name) {
  if (!headers || !name) return undefined;
  const target = String(name).toLowerCase();
  if (Object.prototype.hasOwnProperty.call(headers, target)) return headers[target];
  for (const k of Object.keys(headers)) if (k.toLowerCase() === target) return headers[k];
  return undefined;
}

const bytes = (value) => (Buffer.isBuffer(value) ? value : Buffer.from(value == null ? '' : String(value), 'utf8'));
const join = (...parts) => Buffer.concat(parts.map(bytes));

export function compute(algo, secret, payload, encoding) {
  return createHmac(algo, secret).update(bytes(payload)).digest(encoding);
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

// "t=123,v1=abc,v1=def" → { t: ['123'], v1: ['abc', 'def'] }
function parseParts(value) {
  const out = {};
  for (const seg of String(value || '').split(',')) {
    const i = seg.indexOf('=');
    if (i > 0) (out[seg.slice(0, i).trim()] ||= []).push(seg.slice(i + 1).trim());
  }
  return out;
}

const first = (value) => (Array.isArray(value) ? value[0] : value);
const standardKey = (secret) => Buffer.from(String(secret).replace(/^whsec_/, ''), 'base64');

function twilioPayload(url, form) {
  if (!form) return url;
  return url + Object.keys(form).sort().map((key) => {
    const values = Array.isArray(form[key]) ? [...new Set(form[key])].sort() : [form[key]];
    return values.map((value) => key + value).join('');
  }).join('');
}

function mercadoPagoManifest({ query, headers, ts }) {
  const id = first(query && (query['data.id'] ?? query.id));
  const requestId = getHeader(headers, 'x-request-id');
  return `${id ? `id:${String(id).toLowerCase()};` : ''}${requestId ? `request-id:${requestId};` : ''}ts:${ts};`;
}

function ed25519Key(hex) {
  // DER prefix for a raw 32-byte Ed25519 public key.
  return createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(hex, 'hex')]), format: 'der', type: 'spki' });
}

// What a valid signature proves: that the content is the one sent, and when.
export function provenBy(cfg) {
  const { scheme } = presetFor(cfg.provider);
  const template = scheme === 'body' && cfg.payloadTemplate ? String(cfg.payloadTemplate) : null;
  return {
    content: template ? template.includes('{body}') : scheme !== 'mercadopago',
    time: ['stripe', 'slack', 'standard', 'mercadopago', 'discord'].includes(scheme) || !!(template && cfg.timestampHeader && template.includes('{timestamp}')),
  };
}

function customPayload(cfg, { body, headers, url }) {
  if (!cfg.payloadTemplate) return body;
  const timestamp = cfg.timestampHeader ? getHeader(headers, cfg.timestampHeader) || '' : '';
  // Written {body} or {{body}}, like every other template here.
  const values = { body, timestamp, url: url || '' };
  return join(...String(cfg.payloadTemplate).split(/\{\{(body|timestamp|url)\}\}|\{(body|timestamp|url)\}/).map((part, i) => (i % 3 ? (part ? values[part] : '') : part)));
}

// Returns { result: 'valid'|'invalid'|'skipped', reason }.
//
// 'skipped' only means verification is off. Turned on without a secret, nothing
// can be verified, so the request counts as invalid and `reject` decides.
//
// request: { headers, rawBody, query, form, urls } — `urls` are the public
// addresses the sender may have signed, tried in order.
export function verify(cfg, { headers = {}, rawBody, query = {}, form = null, urls = [], now = Date.now() }) {
  if (!cfg || !cfg.enabled) return { result: 'skipped', reason: 'disabled' };
  const secrets = [cfg.secret, cfg.previousSecret].map((s) => String(s || '')).filter(Boolean);
  if (!secrets.length) return { result: 'invalid', reason: 'no-secret-configured' };

  const preset = presetFor(cfg.provider);
  const algo = cfg.algo || preset.algo;
  const encoding = cfg.encoding || preset.encoding;
  const prefix = cfg.prefix || preset.prefix || '';
  const body = bytes(rawBody);
  const provided = first(getHeader(headers, cfg.header || preset.header));
  if (provided == null || provided === '') return { result: 'invalid', reason: 'missing-signature' };
  const signature = String(provided).trim();
  const bare = prefix && signature.startsWith(prefix) ? signature.slice(prefix.length) : signature;

  const tolerance = parseInt(cfg.tolerance, 10);
  const stale = (ts) => {
    if (!(tolerance > 0)) return false;
    const seconds = Number(ts);
    // Some providers send milliseconds.
    const skew = Math.abs(now / 1000 - (seconds > 1e11 ? seconds / 1000 : seconds));
    return !(skew <= tolerance);
  };
  const any = (candidates, expectedFor) => {
    for (const secret of secrets) {
      const expected = expectedFor(secret);
      for (const value of [].concat(expected)) if (candidates.some((c) => safeEqual(value, c))) return { result: 'valid' };
    }
    return { result: 'invalid', reason: 'signature-mismatch' };
  };
  const malformed = { result: 'invalid', reason: 'malformed-header' };
  const outdated = { result: 'invalid', reason: 'timestamp-out-of-tolerance' };

  try {
    switch (preset.scheme) {
      case 'stripe': {
        const parts = parseParts(signature);
        const t = first(parts.t);
        if (!t || !parts.v1) return malformed;
        if (stale(t)) return outdated;
        return any(parts.v1, (secret) => compute(algo, secret, join(`${t}.`, body), encoding));
      }
      case 'slack': {
        const ts = getHeader(headers, 'X-Slack-Request-Timestamp');
        if (!ts) return { result: 'invalid', reason: 'missing-timestamp' };
        if (stale(ts)) return outdated;
        return any([bare], (secret) => compute(algo, secret, join(`v0:${ts}:`, body), encoding));
      }
      case 'standard': {
        const id = getHeader(headers, 'webhook-id');
        const ts = getHeader(headers, 'webhook-timestamp');
        if (!id || !ts) return { result: 'invalid', reason: 'missing-timestamp' };
        if (stale(ts)) return outdated;
        const candidates = signature.split(' ').filter((s) => s.startsWith('v1,')).map((s) => s.slice(3));
        if (!candidates.length) return malformed;
        return any(candidates, (secret) => compute(algo, standardKey(secret), join(`${id}.${ts}.`, body), encoding));
      }
      case 'mercadopago': {
        const parts = parseParts(signature);
        const ts = first(parts.ts);
        if (!ts || !parts.v1) return malformed;
        if (stale(ts)) return outdated;
        return any(parts.v1, (secret) => compute(algo, secret, mercadoPagoManifest({ query, headers, ts }), encoding));
      }
      case 'twilio': {
        const bodyHash = first(query.bodySHA256);
        if (bodyHash && !safeEqual(createHash('sha256').update(body).digest('hex'), String(bodyHash).toLowerCase())) {
          return { result: 'invalid', reason: 'body-hash-mismatch' };
        }
        return any([signature], (secret) => urls.map((url) => compute(algo, secret, twilioPayload(url, bodyHash ? null : form), encoding)));
      }
      case 'pagbank':
        return any([signature.toLowerCase()], (secret) => createHash('sha256').update(join(`${secret}-`, body)).digest('hex'));
      case 'discord': {
        const ts = getHeader(headers, 'X-Signature-Timestamp');
        if (!ts) return { result: 'invalid', reason: 'missing-timestamp' };
        if (stale(ts)) return outdated;
        const ok = secrets.some((key) => verifyDetached(null, join(ts, body), ed25519Key(key), Buffer.from(signature, 'hex')));
        return ok ? { result: 'valid' } : { result: 'invalid', reason: 'signature-mismatch' };
      }
      default: {
        if (cfg.timestampHeader && stale(getHeader(headers, cfg.timestampHeader))) return outdated;
        return any([bare], (secret) => compute(algo, secret, customPayload(cfg, { body, headers, url: urls[0] }), encoding));
      }
    }
  } catch {
    return { result: 'invalid', reason: 'unusable-configuration' };
  }
}

// Signature headers for a request Sidegate sends. Returns only headers; the
// secret and the signature never enter delivery history.
export function buildOutboundHmacHeaders(cfg, { body = '', now = Date.now(), url = '', query = {}, form = null, id = '' } = {}) {
  if (!cfg || !cfg.enabled) return {};
  const secret = cfg.secret || '';
  if (!secret) throw new Error('HMAC secret is required');
  const preset = presetFor(cfg.provider);
  const algo = cfg.algo || preset.algo;
  const encoding = cfg.encoding || preset.encoding;
  const header = cfg.header || preset.header;
  const prefix = cfg.prefix || preset.prefix || '';
  const ts = String(Math.floor(Number(now) / 1000));
  switch (preset.scheme) {
    case 'stripe':
      return { [header]: `t=${ts},v1=${compute(algo, secret, join(`${ts}.`, body), encoding)}` };
    case 'slack':
      return { 'X-Slack-Request-Timestamp': ts, [header]: prefix + compute(algo, secret, join(`v0:${ts}:`, body), encoding) };
    case 'standard': {
      const messageId = id || `msg_${createHash('sha256').update(join(ts, body)).digest('hex').slice(0, 24)}`;
      return { 'webhook-id': messageId, 'webhook-timestamp': ts, [header]: `v1,${compute(algo, standardKey(secret), join(`${messageId}.${ts}.`, body), encoding)}` };
    }
    case 'mercadopago': {
      const requestId = id || createHash('sha256').update(join(ts, body)).digest('hex').slice(0, 32);
      const manifest = mercadoPagoManifest({ query, headers: { 'x-request-id': requestId }, ts });
      return { 'x-request-id': requestId, [header]: `ts=${ts},v1=${compute(algo, secret, manifest, encoding)}` };
    }
    case 'twilio':
      return { [header]: compute(algo, secret, twilioPayload(url, form), encoding) };
    case 'pagbank':
      return { [header]: createHash('sha256').update(join(`${secret}-`, body)).digest('hex') };
    case 'discord':
      throw new Error('Discord signs with a private key Sidegate does not have');
    default: {
      const headers = cfg.timestampHeader ? { [cfg.timestampHeader]: ts } : {};
      return { ...headers, [header]: prefix + compute(algo, secret, customPayload(cfg, { body: bytes(body), headers, url }), encoding) };
    }
  }
}
