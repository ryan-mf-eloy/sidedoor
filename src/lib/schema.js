// A small JSON Schema subset. One description per input is used to validate the
// REST API, to publish its OpenAPI document and to declare MCP tools.

export const str = (extra = {}) => ({ type: 'string', maxLength: 500, ...extra });
export const text = (extra = {}) => ({ type: 'string', maxLength: 5_000_000, ...extra });
export const int = (minimum, maximum, extra = {}) => ({ type: 'integer', minimum, maximum, ...extra });
export const bool = (extra = {}) => ({ type: 'boolean', ...extra });
export const oneOf = (values, extra = {}) => ({ type: 'string', enum: values, ...extra });
export const list = (items, extra = {}) => ({ type: 'array', items, ...extra });
export const obj = (properties, required = [], extra = {}) => ({ type: 'object', properties, required, additionalProperties: false, ...extra });
export const nullable = (schema) => ({ ...schema, nullable: true });
export const anything = (extra = {}) => ({ ...extra });
export const headerMap = (extra = {}) => ({ type: 'object', additionalProperties: { type: 'string', maxLength: 8192 }, ...extra });

const typeOf = (value) => (value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value);

function check(schema, value, path, errors, coerce) {
  const fail = (message) => { errors[path || 'body'] ||= message; return value; };
  if (value === null && schema.nullable) return value;
  if (schema.anyOf) {
    for (const option of schema.anyOf) {
      const attempt = {};
      const result = check(option, value, path, attempt, coerce);
      if (!Object.keys(attempt).length) return result;
    }
    return fail(schema.message || 'Unsupported value');
  }
  // Form fields arrive as text, so numbers written as text are accepted.
  if (coerce && (schema.type === 'integer' || schema.type === 'number') && typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) value = Number(value);
  if (coerce && schema.type === 'string' && typeof value === 'number') value = String(value);
  const actual = typeOf(value);
  if (schema.type && actual !== schema.type && !(schema.type === 'number' && actual === 'integer')) {
    return fail(`Must be ${/^[aeiou]/.test(schema.type) ? 'an' : 'a'} ${schema.type}`);
  }
  if (schema.enum && !schema.enum.includes(value)) return fail(`Use one of: ${schema.enum.join(', ')}`);
  if (schema.type === 'string') {
    if (schema.minLength && value.trim().length < schema.minLength) return fail('Required');
    if (schema.maxLength != null && value.length > schema.maxLength) return fail(`Must have at most ${schema.maxLength} characters`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return fail(schema.message || 'Invalid format');
  }
  if (schema.type === 'integer' || schema.type === 'number') {
    if ((schema.minimum != null && value < schema.minimum) || (schema.maximum != null && value > schema.maximum)) return fail(`Use a number from ${schema.minimum} to ${schema.maximum}`);
  }
  if (schema.type === 'array') {
    if (schema.maxItems != null && value.length > schema.maxItems) return fail(`At most ${schema.maxItems} items`);
    if (schema.items) return value.map((item, i) => check(schema.items, item, `${path}.${i}`, errors, coerce));
  }
  if (schema.type === 'object') {
    const out = {};
    for (const key of schema.required || []) if (value[key] == null) errors[path ? `${path}.${key}` : key] ||= 'Required';
    for (const [key, child] of Object.entries(value)) {
      const at = path ? `${path}.${key}` : key;
      const own = schema.properties && Object.hasOwn(schema.properties, key) ? schema.properties[key] : schema.additionalProperties;
      if (own === false) errors[at] ||= 'Unknown field';
      else if (child !== undefined) out[key] = own && typeof own === 'object' ? check(own, child, at, errors, coerce) : child;
    }
    return out;
  }
  return value;
}

// → { value, fields } where fields is null when the value is acceptable.
export function validate(schema, value, { coerce = true } = {}) {
  const errors = {};
  const result = check(schema, value, '', errors, coerce);
  return { value: result, fields: Object.keys(errors).length ? errors : null };
}

// Plain JSON Schema, for consumers outside this module.
export function toJsonSchema(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  const { nullable: canBeNull, message, ...rest } = schema;
  const out = { ...rest };
  if (rest.properties) out.properties = Object.fromEntries(Object.entries(rest.properties).map(([k, v]) => [k, toJsonSchema(v)]));
  if (rest.required && !rest.required.length) delete out.required;
  if (rest.items) out.items = toJsonSchema(rest.items);
  if (rest.anyOf) out.anyOf = rest.anyOf.map(toJsonSchema);
  if (rest.additionalProperties && typeof rest.additionalProperties === 'object') out.additionalProperties = toJsonSchema(rest.additionalProperties);
  if (canBeNull && out.type) { out.type = [out.type, 'null']; if (out.enum) out.enum = [...out.enum, null]; }
  return out;
}
