// Turns the bytes of a request into something people and rules can use, while
// the original bytes stay available for signatures, forwarding and replay.
import { isUtf8 } from 'node:buffer';
import { brotliDecompressSync, gunzipSync, inflateRawSync, inflateSync } from 'node:zlib';
import { tryParse } from './json.js';

function decompress(bytes, encoding, limit) {
  let out = bytes;
  for (const step of String(encoding || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean).reverse()) {
    const options = { maxOutputLength: limit };
    if (step === 'gzip' || step === 'x-gzip') out = gunzipSync(out, options);
    else if (step === 'br') out = brotliDecompressSync(out, options);
    else if (step === 'deflate') { try { out = inflateSync(out, options); } catch { out = inflateRawSync(out, options); } }
    else if (step !== 'identity') return null;
  }
  return out;
}

// Repeated names become arrays; single ones stay plain strings.
export function multiMap(pairs) {
  const out = Object.create(null);
  for (const [key, value] of pairs) {
    if (!(key in out)) out[key] = value;
    else if (Array.isArray(out[key])) out[key].push(value);
    else out[key] = [out[key], value];
  }
  return { ...out };
}

function parseMultipart(text, contentType) {
  const match = /boundary=(?:"([^"]{1,200})"|([^\s;]{1,200}))/i.exec(contentType);
  if (!match) return undefined;
  const fields = [];
  for (const part of text.split(`--${match[1] || match[2]}`).slice(1, -1)) {
    const at = part.indexOf('\r\n\r\n');
    if (at < 0) continue;
    const head = part.slice(0, at);
    const name = /[;\s]name="([^"]*)"/i.exec(head);
    if (!name) continue;
    const filename = /filename="([^"]*)"/i.exec(head);
    const value = part.slice(at + 4).replace(/\r\n$/, '');
    fields.push([name[1], filename ? { filename: filename[1], contentType: (/content-type:\s*(\S+)/i.exec(head) || [])[1] || null, size: Buffer.byteLength(value, 'latin1') } : Buffer.from(value, 'latin1').toString('utf8')]);
  }
  return multiMap(fields);
}

// → { text, exact, value, form }
//   text   readable body, or null when it is binary
//   exact  true when `text` alone reproduces the original bytes
//   value  parsed JSON or form fields, for rules and templates
export function readableBody(bytes, headers, limit) {
  const contentType = String(headers['content-type'] || '');
  let plain = bytes;
  if (headers['content-encoding'] && bytes.length) {
    try { plain = decompress(bytes, headers['content-encoding'], limit) || bytes; } catch { plain = bytes; }
  }
  const text = isUtf8(plain) ? plain.toString('utf8') : null;
  const exact = text != null && plain === bytes;
  if (/^multipart\/form-data/i.test(contentType)) {
    return { text, exact, value: parseMultipart(plain.toString('latin1'), contentType), form: null };
  }
  if (text != null && /^application\/x-www-form-urlencoded/i.test(contentType)) {
    const form = multiMap(new URLSearchParams(text));
    return { text, exact, value: form, form };
  }
  return { text, exact, value: text == null ? undefined : tryParse(text).value, form: null };
}
