// Path/method matching helpers for mock endpoints.
import { render } from './template.js';

export function allowedMethods(ep) {
  if (ep.allowed_methods) {
    try {
      const parsed = JSON.parse(ep.allowed_methods);
      if (Array.isArray(parsed) && parsed.length) return parsed.map(String);
    } catch {
      /* ignore */
    }
  }
  return ep.method ? [String(ep.method)] : [];
}

export function methodMatches(ep, method) {
  const methods = allowedMethods(ep);
  if (!methods.length) return true;
  return methods.includes(String(method || '').toUpperCase());
}

const decode = (segment) => { try { return decodeURIComponent(segment); } catch { return segment; } };
const split = (path) => String(path || '/').split('/').filter(Boolean).map(decode);

// Matches a configured path such as /orders/:id, /orders/{id} or /files/*.
// → { params, score } or null. Literal segments beat parameters, which beat
// wildcards and prefixes, so the order routes were created in does not matter.
export function matchPath(pattern, mode, actual) {
  const want = split(pattern);
  const have = split(actual);
  const params = {};
  let score = ''; // one digit per segment, compared from the left
  for (let i = 0; i < want.length; i++) {
    if (want[i] === '*') { params['*'] = have.slice(i).join('/'); return { params, score: `${score}1` }; }
    if (i >= have.length) return null;
    const name = /^(?::([\w-]+)|\{([\w-]+)\})$/.exec(want[i]);
    if (name) { params[name[1] || name[2]] = have[i]; score += '2'; }
    else if (want[i] === have[i]) score += '3';
    else return null;
  }
  if (have.length > want.length) return mode === 'prefix' ? { params, score: `${score}1` } : null;
  return { params, score: `${score}4` };
}

export function pathMatches(ep, subpath) {
  return !!matchPath(ep.path, ep.path_mode || ep.pathMode || 'exact', subpath);
}

// Response templates. `mctx` is the request being answered.
export function responseContext(mctx) {
  return {
    params: mctx.params || {}, state: mctx.state || {}, counter: mctx.counter,
    request: {
      method: mctx.method, path: mctx.path, subpath: mctx.subpath || mctx.path, headers: mctx.headers || {}, query: mctx.query || {},
      body: mctx.rawBody ?? (mctx.bodyObj === undefined ? '' : JSON.stringify(mctx.bodyObj)), bodyJson: mctx.bodyObj,
    },
  };
}
export function renderScenarioBody(template, mctx, options = {}) {
  return render(template, responseContext(mctx), options);
}
