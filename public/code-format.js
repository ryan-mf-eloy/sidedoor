// Shared formatting, highlighting and lightweight syntax validation for code
// surfaces. It intentionally has no DOM dependency so read-only previews and
// editable fields use the same safe representation.

const COLORS = {
  key: 'var(--code-key)',
  string: 'var(--code-string)',
  boolean: 'var(--code-keyword)',
  null: 'var(--code-null)',
  number: 'var(--code-number)',
  punctuation: 'var(--code-punct)',
  tag: 'var(--code-key)',
  attribute: 'var(--code-number)',
  comment: 'var(--code-punct)',
  keyword: 'var(--code-keyword)',
  variable: 'var(--code-template)',
  operator: 'var(--code-punct)',
  text: 'var(--text-1)',
  template: 'var(--code-template)',
};

const LANGUAGE_LABELS = {
  json: 'JSON',
  xml: 'XML',
  html: 'HTML',
  graphql: 'GraphQL',
  http: 'HTTP',
  shell: 'Shell',
  text: 'Text',
};

// Payloads come from the public ingest port, so every pass below is linear in
// the input and bounded: past these limits code is shown verbatim, unstyled.
export const MAX_HIGHLIGHT_CHARS = 100_000;
const MAX_FORMAT_DEPTH = 100;
const DETECT_CHARS = 8_192;

export function escCode(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function lineColumnAt(source, position) {
  const prior = source.slice(0, Math.max(0, position));
  const lines = prior.split('\n');
  return { line: lines.length, column: lines[lines.length - 1].length + 1 };
}

function validation(valid, message = '', position = 0, source = '') {
  const location = lineColumnAt(source, position);
  return { valid, message, position, line: location.line, column: location.column };
}

export function detectCodeLanguage(value, requested = 'auto') {
  if (requested && requested !== 'auto') return requested;
  if (typeof value !== 'string') return 'json';
  const text = value.slice(0, DETECT_CHARS).trim();
  if (!text) return 'text';
  if (/^(?:\{|\[|"|-?\d|true\b|false\b|null\b)/.test(text)) return 'json';
  if (/^<!doctype\s+html\b|^<html\b/i.test(text)) return 'html';
  if (/^<\?xml\b|^<\/?[A-Za-z_]/.test(text)) return 'xml';
  if (/^(?:query|mutation|subscription|fragment|type|interface|input|enum|scalar|schema|directive|extend)\b/.test(text)) return 'graphql';
  if (/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE|CONNECT)\s+\S+/m.test(text) || /^[A-Za-z-]+:\s*.+$/m.test(text)) return 'http';
  if (/^\s*(?:curl\b|npm\b|node\b|pnpm\b|yarn\b|export\s+)/.test(text)) return 'shell';
  return 'text';
}

function jsonValidation(source) {
  const text = String(source == null ? '' : source);
  if (!text.trim()) return validation(true, '', 0, text);
  try {
    JSON.parse(text);
    return validation(true, '', 0, text);
  } catch (error) {
    const match = /position\s+(\d+)/i.exec(error && error.message);
    const position = match ? Number(match[1]) : text.length;
    return validation(false, error && error.message ? error.message : 'Invalid JSON', position, text);
  }
}

// Splits markup into comments, tags and text in one pass. A "<" that never
// becomes a tag stays text. Unterminated sections are remembered so repeated
// openers cannot each trigger another scan to the end of the input.
function xmlTokens(source) {
  const text = String(source);
  const tokens = [];
  const missing = new Set();
  const find = (needle, from) => {
    if (missing.has(needle)) return -1;
    const at = text.indexOf(needle, from);
    if (at < 0) missing.add(needle);
    return at;
  };
  let cursor = 0;
  let index = 0;
  const push = (type, end, extra) => {
    if (index > cursor) tokens.push({ type: 'text', raw: text.slice(cursor, index), start: cursor });
    tokens.push({ type, raw: text.slice(index, end), start: index, ...extra });
    cursor = index = end;
  };
  while ((index = text.indexOf('<', index)) >= 0) {
    const special = [['<!--', '-->'], ['<![CDATA[', ']]>'], ['<?', '?>'], ['<!', '>']].find(([open]) => text.startsWith(open, index));
    if (special) {
      const end = find(special[1], index + special[0].length);
      if (end < 0) index++;
      else push('comment', end + special[1].length);
      continue;
    }
    const closing = text[index + 1] === '/';
    const nameStart = index + (closing ? 2 : 1);
    let at = nameStart;
    if (/[A-Za-z_]/.test(text[at] || '')) while (at < text.length && /[\w:.-]/.test(text[at])) at++;
    if (at === nameStart) { index++; continue; }
    const name = text.slice(nameStart, at);
    let end = -1;
    while (at < text.length) {
      const char = text[at];
      if (char === '>') { end = at + 1; break; }
      if (char === '<') break;
      if (char === '"' || char === "'") {
        const quote = find(char, at + 1);
        if (quote < 0) break;
        at = quote;
      }
      at++;
    }
    if (end < 0) { index++; continue; }
    push('tag', end, { name, closing, selfClosing: !closing && text[end - 2] === '/' });
  }
  if (cursor < text.length) tokens.push({ type: 'text', raw: text.slice(cursor), start: cursor });
  return tokens;
}

function xmlFallbackValidation(source) {
  const text = String(source == null ? '' : source);
  const stack = [];
  for (const token of xmlTokens(text)) {
    if (token.type !== 'tag' || token.selfClosing) continue;
    if (!token.closing) { stack.push(token); continue; }
    const open = stack.pop();
    if (!open || open.name !== token.name) return validation(false, `Expected </${open ? open.name : token.name}>`, token.start, text);
  }
  if (stack.length) {
    const open = stack[stack.length - 1];
    return validation(false, `Missing closing tag for <${open.name}>`, open.start, text);
  }
  return validation(true, '', 0, text);
}

function xmlValidation(source) {
  const text = String(source == null ? '' : source);
  if (!text.trim()) return validation(true, '', 0, text);
  if (typeof DOMParser !== 'undefined') {
    const parsed = new DOMParser().parseFromString(text, 'application/xml');
    const parserError = parsed.querySelector && parsed.querySelector('parsererror');
    if (parserError) return validation(false, parserError.textContent.trim() || 'Invalid XML', 0, text);
  }
  return xmlFallbackValidation(text);
}

function graphqlValidation(source) {
  const text = String(source == null ? '' : source);
  const pairs = { '{': '}', '(': ')', '[': ']' };
  const stack = [];
  let quote = null;
  let escaped = false;
  let inComment = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (inComment) {
      if (char === '\n') inComment = false;
      continue;
    }
    if (quote) {
      if (escaped) { escaped = false; continue; }
      if (char === '\\') { escaped = true; continue; }
      if (char === quote) quote = null;
      continue;
    }
    if (char === '#') { inComment = true; continue; }
    if (char === '"') { quote = char; continue; }
    if (pairs[char]) { stack.push({ char, position: index }); continue; }
    if (char === '}' || char === ')' || char === ']') {
      const open = stack.pop();
      if (!open || pairs[open.char] !== char) return validation(false, `Unexpected ${char}`, index, text);
    }
  }
  if (quote) return validation(false, 'Unterminated GraphQL string', text.length, text);
  if (stack.length) {
    const open = stack[stack.length - 1];
    return validation(false, `Missing ${pairs[open.char]}`, open.position, text);
  }
  return validation(true, '', 0, text);
}

export function validateCode(value, requested = 'auto') {
  const language = detectCodeLanguage(value, requested);
  if (language === 'json') return { language, ...jsonValidation(value) };
  if (language === 'xml' || language === 'html') return { language, ...xmlValidation(value) };
  if (language === 'graphql') return { language, ...graphqlValidation(value) };
  return { language, ...validation(true, '', 0, String(value == null ? '' : value)) };
}

// Whitespace is only added between tags of elements that hold no text, so
// mixed content keeps the exact characters it was sent with.
function formatXml(source) {
  const tokens = xmlTokens(String(source).trim());
  const root = { mixed: false };
  const stack = [root];
  for (const token of tokens) {
    const parent = stack[stack.length - 1];
    if (token.type === 'text') { if (token.raw.trim()) parent.mixed = true; }
    else if (token.type === 'tag' && token.closing) { if (stack.length > 1) token.element = stack.pop(); }
    else if (token.type === 'tag' && !token.selfClosing) { token.element = { mixed: false, empty: true }; parent.empty = false; stack.push(token.element); }
    else parent.empty = false;
    if (stack.length > MAX_FORMAT_DEPTH) return source;
  }
  let level = 0;
  let inline = 0; // depth of elements whose content must stay untouched
  let output = '';
  const row = (raw) => { output += `${output ? '\n' : ''}${'  '.repeat(level)}${raw}`; };
  for (const token of tokens) {
    const element = token.element;
    if (inline) {
      output += token.raw;
      if (element) inline += token.closing ? -1 : 1;
      if (!inline) level--;
      continue;
    }
    if (token.type === 'text') { if (token.raw.trim()) row(token.raw.trim()); continue; }
    if (token.closing) { level = Math.max(0, level - 1); row(token.raw); continue; }
    row(token.raw);
    if (!element) continue;
    level++;
    if (element.mixed || element.empty) inline = 1;
  }
  return output;
}

const GRAPHQL_TOKEN = /#[^\n]*|"""(?:\\"""|[^"]|"(?!""))*"""|"(?:\\.|[^"\\\n])*"|\$[A-Za-z_]\w*|[A-Za-z_]\w*|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\.\.\.|[^\s]/g;
function tokenizeGraphql(source) { return String(source).match(GRAPHQL_TOKEN) || []; }

function formatGraphql(source) {
  const tokens = tokenizeGraphql(source);
  if (!tokens.length) return String(source).trim();
  let indent = 0;
  let parenDepth = 0;
  let line = '';
  const lines = [];
  const pad = () => '  '.repeat(Math.min(indent, MAX_FORMAT_DEPTH));
  const flush = () => {
    if (line.trim()) lines.push(`${pad()}${line.trim()}`);
    line = '';
  };
  const append = (token, padBefore = false) => { line += `${padBefore && line && !/\s$/.test(line) ? ' ' : ''}${token}`; };
  let previous = '';
  let beforePrevious = '';
  for (const token of tokens) {
    const last = previous;
    const spread = last === '...' || (last === 'on' && beforePrevious === '...');
    beforePrevious = previous;
    previous = token;
    if (token.startsWith('#')) { flush(); lines.push(`${pad()}${token}`); continue; }
    if (token === '{' && parenDepth) { append('{', last !== '(' && last !== '['); parenDepth++; continue; }
    if (token === '}' && parenDepth > 1) { append('}'); parenDepth--; continue; }
    if (token === '{') { append('{', true); flush(); indent++; continue; }
    if (token === '}') { flush(); indent = Math.max(0, indent - 1); line = '}'; flush(); continue; }
    if (token === '(' || token === '[') { append(token, last === ':' || last === '='); parenDepth++; continue; }
    if (token === ')' || token === ']') { append(token); parenDepth = Math.max(0, parenDepth - 1); continue; }
    if (token === '!') { append(token); continue; }
    if (token === ',') { append(token); line += ' '; continue; }
    if (token === ':') { append(': '); continue; }
    if (token === '=' || token === '|' || token === '&') { append(`${token} `, true); continue; }
    if (token === '@') { append(token, true); continue; }
    if (token === '...') { if (!parenDepth) flush(); append(token); continue; }
    if (indent > 0 && parenDepth === 0 && line.trim() && !spread && ![':', '@', '=', '|', '&'].includes(last)) flush();
    append(token, !!line && !/[\s([{$@]$/.test(line) && !(last === '...' && token !== 'on'));
  }
  flush();
  const formatted = lines.join('\n');
  // The formatter may only move whitespace. If any token changed, keep the
  // author's text instead of corrupting an operation or schema.
  const after = tokenizeGraphql(formatted);
  return after.length === tokens.length && after.every((token, index) => token === tokens[index]) ? formatted : source;
}

// Re-indents valid JSON by copying tokens literally: JSON.parse + stringify
// would round large integers, drop duplicate keys and reorder numeric ones.
export function prettyJson(source) {
  const text = String(source);
  const parts = [];
  let depth = 0;
  let index = 0;
  const newline = () => { parts.push('\n', '  '.repeat(depth)); };
  const skip = () => { while (index < text.length && /\s/.test(text[index])) index++; };
  while (index < text.length) {
    const char = text[index];
    if (char === '"') {
      const start = index++;
      while (index < text.length && text[index] !== '"') index += text[index] === '\\' ? 2 : 1;
      parts.push(text.slice(start, ++index));
    } else if (char === '{' || char === '[') {
      index++; skip();
      if (text[index] === '}' || text[index] === ']') { parts.push(char, text[index++]); continue; }
      if (++depth > MAX_FORMAT_DEPTH) return text;
      parts.push(char); newline();
    } else if (char === '}' || char === ']') { depth = Math.max(0, depth - 1); newline(); parts.push(char); index++; }
    else if (char === ',') { parts.push(char); newline(); index++; }
    else if (char === ':') { parts.push(': '); index++; }
    else if (/\s/.test(char)) index++;
    else {
      const start = index;
      while (index < text.length && !/[\s,:{}[\]"]/.test(text[index])) index++;
      parts.push(text.slice(start, index));
    }
  }
  return parts.join('');
}

function formatHttp(source) {
  const parts = String(source).trim().split(/\r?\n\r?\n/);
  const head = (parts.shift() || '').split(/\r?\n/).map((line, index) => index === 0 ? line.trim().replace(/\s+/g, ' ') : line.replace(/\s*:\s*/, ': ').trim());
  const body = parts.join('\n\n');
  const formattedBody = body && detectCodeLanguage(body, 'auto') === 'json' && jsonValidation(body).valid
    ? prettyJson(body)
    : body;
  return formattedBody ? `${head.join('\n')}\n\n${formattedBody}` : head.join('\n');
}

export function formatCode(value, requested = 'auto') {
  const source = typeof value === 'string' ? value : String(JSON.stringify(value, null, 2));
  const checked = validateCode(source, requested);
  let formatted = source;
  if (checked.valid && source.trim()) {
    if (checked.language === 'json') formatted = prettyJson(source);
    else if (checked.language === 'xml') formatted = formatXml(source);
    else if (checked.language === 'graphql') formatted = formatGraphql(source);
    else if (checked.language === 'http') formatted = formatHttp(source);
  }
  return { ...checked, source, formatted, label: LANGUAGE_LABELS[checked.language] || 'Text' };
}

function span(color, text) { return `<span style="color:${color}">${text}</span>`; }

// Colors the matches of a token expression and escapes everything else.
function paint(source, expression, colorOf) {
  let result = '';
  let cursor = 0;
  for (const match of source.matchAll(expression)) {
    result += escCode(source.slice(cursor, match.index));
    const color = colorOf(match[0], match);
    result += color ? span(color, escCode(match[0])) : escCode(match[0]);
    cursor = match.index + match[0].length;
  }
  return result + escCode(source.slice(cursor));
}

function highlightJson(source) {
  return paint(source, /"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}[\],:]/g, (token, match) => {
    if (token[0] === '"') {
      let next = match.index + token.length;
      while (source[next] === ' ') next++;
      return source[next] === ':' ? COLORS.key : COLORS.string;
    }
    if (token === 'true' || token === 'false') return COLORS.boolean;
    if (token === 'null') return COLORS.null;
    return /[-\d]/.test(token[0]) ? COLORS.number : COLORS.punctuation;
  });
}

function highlightXmlAttributes(source) {
  return paint(source, /[A-Za-z_:][\w:.-]*|=|"[^"]*"|'[^']*'/g, (token) => (token === '=' ? COLORS.punctuation : /^["']/.test(token) ? COLORS.string : COLORS.attribute));
}

function highlightXml(source) {
  return xmlTokens(source).map((token) => {
    if (token.type === 'text') return escCode(token.raw);
    if (token.type === 'comment') return span(COLORS.comment, escCode(token.raw));
    const open = token.closing ? '</' : '<';
    const close = token.selfClosing ? '/>' : '>';
    const attributes = token.raw.slice(open.length + token.name.length, token.raw.length - close.length);
    return `${span(COLORS.punctuation, escCode(open))}${span(COLORS.tag, escCode(token.name))}${highlightXmlAttributes(attributes)}${span(COLORS.punctuation, escCode(close))}`;
  }).join('');
}

const GRAPHQL_KEYWORD = /^(?:query|mutation|subscription|fragment|on|type|interface|input|enum|scalar|schema|directive|extend|implements|repeatable)$/;
function highlightGraphql(source) {
  return paint(source, GRAPHQL_TOKEN, (token) => {
    if (token[0] === '#') return COLORS.comment;
    if (token[0] === '"') return COLORS.string;
    if (token[0] === '$' && token.length > 1) return COLORS.variable;
    if (token === 'true' || token === 'false') return COLORS.boolean;
    if (token === 'null') return COLORS.null;
    if (/^-?\d/.test(token)) return COLORS.number;
    if (/^(?:\.\.\.|[{}()[\]!:$=@|&,])$/.test(token)) return COLORS.punctuation;
    return GRAPHQL_KEYWORD.test(token) ? COLORS.keyword : null;
  });
}

function highlightHttp(source) {
  return escCode(source).split('\n').map((line, index) => {
    if (index === 0) return line.replace(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE|CONNECT)(\s+)(\S+)(.*)$/, (_m, method, space, url, rest) => `${span(COLORS.keyword, method)}${space}${span(COLORS.string, url)}${span(COLORS.text, rest)}`);
    return line.replace(/^([A-Za-z-]+)(:\s*)(.*)$/, (_m, key, colon, value) => `${span(COLORS.key, key)}${span(COLORS.punctuation, colon)}${span(COLORS.string, value)}`);
  }).join('\n');
}

function highlightShell(source) {
  return escCode(source).replace(/(^|\n)([ \t]*)(curl|npm|node|pnpm|yarn|export)\b|(--?[\w-]+)|("(?:\\.|[^"\\])*")|('(?:\\.|[^'\\])*')/g, (_match, lineStart, space, command, flag, doubleQuote, singleQuote) => {
    if (command) return `${lineStart || ''}${space || ''}${span(COLORS.keyword, command)}`;
    if (flag) return span(COLORS.variable, flag);
    return span(COLORS.string, doubleQuote || singleQuote || '');
  });
}

function highlightText(source) {
  return paint(source, /https?:\/\/[^\s<]+/g, () => COLORS.tag);
}

// Template braces are punctuation in several language highlighters. Protect
// complete tokens and the currently typed prefix before syntax highlighting,
// then restore a nested span so inline completion remains legible inside JSON
// strings, XML attributes and headers.
function protectTemplates(value) {
  const source = String(value);
  const tokens = [];
  let output = '';
  let cursor = 0;
  let start = 0;
  while ((start = source.indexOf('{{', start)) >= 0) {
    let end = start + 2;
    while (end < source.length && !/[{}\r\n]/.test(source[end])) end++;
    const complete = source.startsWith('}}', end);
    if (complete) end += 2;
    else {
      const partial = /^\{\{[ \t]*[A-Za-z_$][^\s{}"'`]*/.exec(source.slice(start, end));
      if (!partial) { start += 2; continue; }
      end = start + partial[0].length;
    }
    output += `${source.slice(cursor, start)}\uE000${tokens.length}\uE001`;
    tokens.push({ token: source.slice(start, end), complete });
    cursor = start = end;
  }
  return { source: output + source.slice(cursor), tokens };
}

function restoreTemplates(markup, tokens) {
  if (!tokens.length) return markup;
  // Highlighters may color the digits of a marker, so allow markup inside it.
  return markup.replace(/\uE000(?:<span[^>]*>)?(\d+)(?:<\/span>)?\uE001/g, (match, index) => {
    const entry = tokens[index];
    if (!entry) return match;
    return `<span style="color:${COLORS.template};font-weight:600;${entry.complete ? '' : 'text-decoration:underline wavy var(--code-template);text-underline-offset:3px;'}">${escCode(entry.token)}</span>`;
  });
}

export function highlightCode(value, requested = 'auto', opts = {}) {
  const presentation = opts.format === false
    ? { language: detectCodeLanguage(value, requested), formatted: String(value == null ? '' : value) }
    : formatCode(value, requested);
  if (presentation.formatted.length > MAX_HIGHLIGHT_CHARS) return escCode(presentation.formatted);
  // Captured traffic is not a template: `templates: false` shows it literally.
  const templates = opts.templates === false ? { source: presentation.formatted, tokens: [] } : protectTemplates(presentation.formatted);
  const source = templates.source;
  let highlighted;
  if (presentation.language === 'json') highlighted = highlightJson(source);
  else if (presentation.language === 'xml' || presentation.language === 'html') highlighted = highlightXml(source);
  else if (presentation.language === 'graphql') highlighted = highlightGraphql(source);
  else if (presentation.language === 'http') highlighted = highlightHttp(source);
  else if (presentation.language === 'shell') highlighted = highlightShell(source);
  else highlighted = highlightText(source);
  return restoreTemplates(highlighted, templates.tokens);
}

export function codeStatus(value, requested = 'auto') {
  const presentation = formatCode(value, requested);
  if (!presentation.source.trim()) return { ...presentation, text: `${presentation.label} ready` };
  if (!presentation.valid) return { ...presentation, text: `Line ${presentation.line}, col ${presentation.column} · ${presentation.message}` };
  if (presentation.language === 'graphql') return { ...presentation, text: '' };
  if (presentation.language === 'xml') return { ...presentation, text: 'Valid XML' };
  if (presentation.language === 'html') return { ...presentation, text: 'Valid HTML' };
  if (presentation.language === 'json') return { ...presentation, text: 'Valid JSON' };
  return { ...presentation, text: '' };
}
