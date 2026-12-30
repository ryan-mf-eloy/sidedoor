// Translations. The English text is the key, so the source stays readable and a
// missing translation shows English instead of an identifier.
import ptBR, { patterns } from './locale-pt-BR.js';

const LOCALES = { en: null, 'pt-BR': ptBR };
const STORAGE = 'sidedoor.language';

const read = () => { try { return localStorage.getItem(STORAGE) || 'auto'; } catch { return 'auto'; } };
function detect(choice) {
  if (Object.hasOwn(LOCALES, choice)) return choice;
  const languages = typeof navigator === 'undefined' ? [] : navigator.languages || [navigator.language];
  return languages.some((tag, i) => i === 0 && /^pt\b/i.test(tag || '')) ? 'pt-BR' : 'en';
}

export let languageChoice = read();
export let language = detect(languageChoice);

export function setLanguage(choice) {
  languageChoice = choice;
  language = detect(choice);
  try { localStorage.setItem(STORAGE, choice); } catch { /* private mode */ }
  if (typeof document !== 'undefined') document.documentElement.lang = language;
}

export function t(text, values) {
  const table = LOCALES[language];
  let found = text;
  if (table && Object.hasOwn(table, text)) found = table[text];
  // Messages the server builds with values inside.
  else if (table) for (const [pattern, translated] of patterns) if (pattern.test(text)) { found = text.replace(pattern, translated); break; }
  if (values) found = found.replace(/\{(\w+)\}/g, (all, name) => (name in values ? String(values[name]) : all));
  return table ? agree(found) : found;
}
// "1 requisição(ões) capturada(s)" becomes "1 requisição capturada", and with
// another number "3 requisições capturadas".
function agree(text) {
  if (!/\((?:s|ões)\)/.test(text)) return text;
  return text.replace(/(\d[\d.]*)((?: \p{L}+\((?:s|ões)\))+)/gu, (_all, n, words) => n + words.replace(/(\p{L}+)\((s|ões)\)/gu, (_word, stem, end) => (n === '1' ? stem : end === 's' ? `${stem}s` : `${stem.slice(0, -2)}ões`)));
}

// plural(3, '{n} request', '{n} requests')
export function plural(n, one, many) { return t(n === 1 ? one : many, { n: number(n) }); }

export function number(value) { return new Intl.NumberFormat(language).format(value); }

export function relative(ms, now = Date.now()) {
  if (!ms) return t('never');
  const seconds = Math.round((ms - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 10) return t('just now');
  const [size, unit] = abs < 60 ? [1, 'second'] : abs < 3600 ? [60, 'minute'] : abs < 86_400 ? [3600, 'hour'] : [86_400, 'day'];
  return new Intl.RelativeTimeFormat(language, { style: 'short', numeric: 'auto' }).format(Math.trunc(seconds / size), unit);
}

export const clock = (ms) => new Date(ms).toLocaleTimeString(language, { hour12: false });
export const stamp = (ms) => new Date(ms).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'medium', hour12: false });
export function day(ms) {
  const date = new Date(ms);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return t('Today');
  if (days === 1) return t('Yesterday');
  return date.toLocaleDateString(language, { dateStyle: 'medium' });
}

export function bytes(n) {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = n / 1024, unit = 0;
  while (value >= 1024 && unit < 2) { value /= 1024; unit++; }
  return `${new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(value)} ${units[unit]}`;
}
export function duration(ms) { return ms == null ? '—' : ms < 1000 ? `${ms} ms` : `${number(Math.round(ms / 100) / 10)} s`; }
