// Ready-made servers. A pack is an ordinary configuration file.
import { readFileSync } from 'node:fs';

export const PACKS = [
  { id: 'pix', name: 'Pix (PSP)', description: 'Charges, refunds and the webhook of the Central Bank Pix API, with a call that plays the customer paying.', file: 'pix.yaml' },
  { id: 'llm', name: 'Chat completions', description: 'An OpenAI-compatible chat API that answers whole or as a stream, with rate limit and overload errors on request.', file: 'llm.yaml' },
  { id: 'flaky', name: 'Unreliable API', description: 'One route per way a server can fail: slow, cut off, reset, invalid JSON, 429 then 200.', file: 'flaky.yaml' },
];
export const packText = (id) => { const pack = PACKS.find((p) => p.id === id); return pack ? readFileSync(new URL(pack.file, import.meta.url), 'utf8') : null; };
