// Texts, numbers and dates. The interface is in English; t() fills in values.
export const locale = 'en-US';

export function t(text, values) {
  return values ? text.replace(/\{(\w+)\}/g, (all, name) => (name in values ? String(values[name]) : all)) : text;
}

// plural(3, '{n} request', '{n} requests')
export function plural(n, one, many) { return t(n === 1 ? one : many, { n: number(n) }); }

export function number(value) { return new Intl.NumberFormat(locale).format(value); }

export function relative(ms, now = Date.now()) {
  if (!ms) return t('never');
  const seconds = Math.round((ms - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 10) return t('just now');
  const [size, unit] = abs < 60 ? [1, 'second'] : abs < 3600 ? [60, 'minute'] : abs < 86_400 ? [3600, 'hour'] : [86_400, 'day'];
  return new Intl.RelativeTimeFormat(locale, { style: 'short', numeric: 'auto' }).format(Math.trunc(seconds / size), unit);
}

export const clock = (ms) => new Date(ms).toLocaleTimeString(locale, { hour12: false });
export const stamp = (ms) => new Date(ms).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'medium', hour12: false });
export const date = (ms) => new Date(ms).toLocaleDateString(locale, { dateStyle: 'medium' });
export function day(ms) {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return t('Today');
  if (days === 1) return t('Yesterday');
  return date(ms);
}

export function bytes(n) {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = n / 1024, unit = 0;
  while (value >= 1024 && unit < 2) { value /= 1024; unit++; }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)} ${units[unit]}`;
}
export function duration(ms) { return ms == null ? '—' : ms < 1000 ? `${ms} ms` : `${number(Math.round(ms / 100) / 10)} s`; }
