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
