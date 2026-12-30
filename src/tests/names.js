// What a name says about its value: is it a credential?
// Anything that sounds like one. For what is better left out than sent or shown.
export const SENSITIVE_NAME = /(authorization|api[-_]?key|signature|secret|token|password|passwd|cookie)/i;

const LAST = new Set(['token', 'secret', 'password', 'passwd', 'pwd', 'pass', 'passphrase', 'passcode', 'senha', 'credential', 'authorization', 'signature', 'cookie', 'apikey', 'jwt', 'bearer']);
const BEFORE_KEY = new Set(['api', 'access', 'secret', 'private', 'signing', 'auth', 'encryption', 'subscription', 'license', 'client', 'app', 'service', 'master', 'admin', 'partner', 'account', 'shared', 'function', 'functions', 'publishable', 'integration', 'stripe', 'openai', 'anthropic', 'gemini', 'google', 'aws', 'azure', 'sendgrid', 'mailgun', 'twilio', 'github', 'firebase']);
const PUBLIC_KEY = new Set(['idempotency', 'public', 'cache', 'sort', 'primary', 'foreign', 'partition', 'routing', 'surrogate', 'dedup', 'correlation']);
const EXTRA = new Set(['value', 'plain', 'new', 'old', 'current', 'header', 'confirmation', 'confirm', 'repeat', 'again', 'raw']);
// accessToken, X-Api-Key, body.user.password; but not max_tokens, tokenUrl or cookieName.
export function isCredentialName(name) {
  const words = String(name).replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[^A-Za-z\d]+/).map((word) => word.toLowerCase().replace(/\d+$/, '')).filter(Boolean);
  while (words.length > 1 && EXTRA.has(words.at(-1))) words.pop();
  const last = words.at(-1) || '';
  if (LAST.has(last) || (words.length === 1 && last.endsWith('s') && LAST.has(last.slice(0, -1)))) return true;
  if (/^x-/i.test(name) && last === 'auth') return true;
  return last === 'key' && words.length > 1 && (BEFORE_KEY.has(words.at(-2)) || (/^x-/i.test(name) && !PUBLIC_KEY.has(words.at(-2))));
}
