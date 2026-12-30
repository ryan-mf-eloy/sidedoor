// Keeps credentials out of everything an agent receives. Values are replaced
// wherever they occur, not only in fields known to hold them.
import { createHmac, randomBytes } from 'node:crypto';
import { safeParse } from '../lib/json.js';
import { redactText } from '../lib/eventConfig.js';

const SALT = randomBytes(16);
// Equal values get equal marks, so an agent can compare without knowing them.
export const fingerprint = (value) => (value ? `[redacted:${createHmac('sha256', SALT).update(String(value)).digest('hex').slice(0, 8)}]` : value);
const SENSITIVE = /(^|[-_])(authorization|api[-_]?key|key|signature|secret|token|access[-_]?token|cookie|password|hmac)([-_]|$)/i;
// Zero-width, direction-changing and tag characters can hide instructions.
// eslint-disable-next-line no-misleading-character-class
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]|[\u{e0000}-\u{e007f}]/gu;
export const visible = (text) => String(text).replace(HIDDEN, '');

const MIN_LENGTH = 6; // shorter values would match ordinary text

export class SecretVault {
  constructor(db) { this.db = db; }

  // Every stored credential. Small: one row per endpoint and callback.
  configured() {
    const found = new Set();
    const add = (auth, hmac) => { for (const v of [auth && auth.token, auth && auth.pass, hmac && hmac.secret, hmac && hmac.previousSecret]) if (v && String(v).length >= MIN_LENGTH) found.add(String(v)); };
    for (const row of this.db.prepare('SELECT config_auth, config_hmac FROM endpoints').all()) add(safeParse(row.config_auth, null), safeParse(row.config_hmac, null));
    for (const row of this.db.prepare('SELECT request_config FROM scenario_events').all()) { const c = safeParse(row.request_config, {}) || {}; add(c.auth, c.hmac); }
    return found;
  }

  // Returns a function that cleans one result. `requests` are captured requests
  // whose sensitive header values must not surface elsewhere in it either.
  cleaner(requests = []) {
    const secrets = this.configured();
    for (const request of requests) {
      for (const [name, value] of [...Object.entries(request.headers || {}), ...Object.entries(request.query || {})]) {
        if (!SENSITIVE.test(name)) continue;
        for (const part of [].concat(value)) {
          const bare = String(part).replace(/^(Bearer|Basic|Token)\s+/i, '');
          if (bare.length >= MIN_LENGTH) secrets.add(bare);
        }
      }
    }
    const ordered = [...secrets].sort((a, b) => b.length - a.length);
    const text = (value) => {
      let out = value;
      for (const secret of ordered) {
        if (out.includes(secret)) out = out.replaceAll(secret, fingerprint(secret));
        const encoded = encodeURIComponent(secret);
        if (encoded !== secret && out.includes(encoded)) out = out.replaceAll(encoded, fingerprint(secret));
      }
      return visible(out);
    };
    const walk = (value, key = '', depth = 0) => {
      if (typeof value === 'string') return text(value);
      if (!value || typeof value !== 'object') return value;
      if (depth > 60) return '[nested too deeply]';
      if (Array.isArray(value)) return value.map((item) => walk(item, key, depth + 1));
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [visible(k), walk(v, k, depth + 1)]));
    };
    return walk;
  }
}

export function maskNamed(map) {
  return Object.fromEntries(Object.entries(map || {}).map(([k, v]) => [k, SENSITIVE.test(k) ? fingerprint([].concat(v).join(', ')) : v]));
}
export const maskText = (text) => redactText(text);
