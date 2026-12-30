// Stored credentials are write-only for API readers: they see MASK, and sending
// MASK back leaves the stored value as it is.
export const MASK = '••••••••';
const FIELDS = { auth: ['token', 'pass'], hmac: ['secret', 'previousSecret'] };

const maskSection = (section, values) => {
  if (!values) return values;
  const out = { ...values };
  for (const field of FIELDS[section]) if (out[field]) out[field] = MASK;
  return out;
};

export function maskConfig(config) {
  return config && { ...config, auth: maskSection('auth', config.auth), hmac: maskSection('hmac', config.hmac) };
}

export function maskAsyncEvent(event) {
  return event && event.request ? { ...event, request: maskConfig(event.request) } : event;
}

// Removes untouched masked fields from a patch. Returns the name of a field that
// mixes the mask with new text, which can only be a mistake.
export function dropMasked(patch) {
  for (const [section, fields] of Object.entries(FIELDS)) {
    const values = patch && patch[section];
    if (!values || typeof values !== 'object') continue;
    for (const field of fields) {
      if (values[field] === MASK) delete values[field];
      else if (typeof values[field] === 'string' && values[field].includes('•')) return `${section}.${field}`;
    }
  }
  return null;
}

// Every stored credential, also in the form Basic authentication sends it. Small:
// one row per endpoint and callback.
export function storedSecrets(db, minLength = 6) {
  const found = new Set();
  const add = (auth, hmac) => {
    for (const v of [auth && auth.token, auth && auth.pass, hmac && hmac.secret, hmac && hmac.previousSecret]) if (v && String(v).length >= minLength) found.add(String(v));
    if (auth && auth.pass) found.add(Buffer.from(`${auth.user || ''}:${auth.pass}`).toString('base64'));
  };
  const read = (text) => { try { return JSON.parse(text) || {}; } catch { return {}; } };
  for (const row of db.prepare('SELECT config_auth, config_hmac, answer FROM endpoints').all()) { add(read(row.config_auth), read(row.config_hmac)); add({ token: read(row.answer).verifyToken }); }
  for (const row of db.prepare('SELECT request_config FROM scenario_events').all()) { const c = read(row.request_config); add(c.auth, c.hmac); }
  for (const row of db.prepare('SELECT variables FROM test_environments').all()) for (const item of read(row.variables).items || []) if (item.secret && String(item.value).length >= minLength) found.add(String(item.value));
  return found;
}
