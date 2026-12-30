// Rendering for asynchronous scenario-event templates. Event templates are
// intentionally separate from mock-response templates: they have a stable,
// documented context and fail closed when a value cannot be resolved.
import { TemplateError, render } from './template.js';
import { templateExamples } from './templateCatalog.js';

export { TemplateError };

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function parseBody(value) {
  if (value == null || value === '') return undefined;
  if (typeof value === 'object') return value;
  try { return JSON.parse(String(value)); } catch { return undefined; }
}

function normalizedHeaders(headers) {
  return Object.fromEntries(Object.entries(asObject(headers)).map(([key, value]) => [key.toLowerCase(), Array.isArray(value) ? value.join(', ') : String(value)]));
}

// Build the immutable data shape stored with a run. Raw bodies are kept so a
// template can opt into exact bytes; parsed bodies are derived only for lookup.
export function buildEventContext({ request = {}, response = {}, params = {}, state = {} } = {}) {
  const requestBody = request.body == null ? '' : (typeof request.body === 'string' ? request.body : JSON.stringify(request.body));
  const responseBody = response.body == null ? '' : (typeof response.body === 'string' ? response.body : JSON.stringify(response.body));
  return {
    params,
    state,
    request: {
      method: String(request.method || 'POST').toUpperCase(),
      path: String(request.path || '/'),
      subpath: String(request.subpath || request.path || '/'),
      headers: normalizedHeaders(request.headers),
      query: asObject(request.query),
      body: requestBody,
      bodyJson: request.bodyJson !== undefined ? request.bodyJson : parseBody(requestBody),
    },
    response: {
      status: Number(response.status) || 200,
      headers: normalizedHeaders(response.headers),
      body: responseBody,
      bodyJson: response.bodyJson !== undefined ? response.bodyJson : parseBody(responseBody),
    },
  };
}

export function renderEventTemplate(template, context, options = {}) {
  return render(template, context, { strict: true, ...options });
}

export function eventTemplateExamples() {
  return templateExamples('event');
}
