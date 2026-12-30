// Live events. Browsers allow about six connections per host, so all tabs share
// one stream: the tab holding the lock reads it and passes events to the others.
import { authHeaders } from './api.js';

const URL = '/__sd/api/events';
const CHANNEL = 'sidegate-live';
const SILENCE_MS = 60_000; // the server pings every 25 s

export function parseFrame(frame) {
  const event = { id: '', type: 'message', data: '' };
  for (const line of frame.split('\n')) {
    if (line.startsWith('id:')) event.id = line.slice(3).trim();
    else if (line.startsWith('event:')) event.type = line.slice(6).trim();
    else if (line.startsWith('data:')) event.data += line.slice(5).trim();
  }
  return event;
}

// onEvent(type, data); onStatus('online' | 'reconnecting')
export function connect({ onEvent, onStatus }) {
  let lastId = '';
  let status = '';
  let leading = false;
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
  const say = (message) => { if (channel) channel.postMessage(message); };
  const setStatus = (next) => { if (next !== status) { status = next; onStatus(next); } };
  const deliver = ({ id, type, data }) => {
    if (id) lastId = id;
    if (type === 'hello' || !data) return;
    let value;
    try { value = JSON.parse(data); } catch { return; }
    onEvent(type, value);
  };
  if (channel) {
    channel.onmessage = ({ data }) => {
      if (data.ask) { if (leading) say({ status, id: lastId }); return; }
      if (leading) return;
      if (data.event) deliver(data.event);
      if (data.status) setStatus(data.status);
    };
    say({ ask: true });
  }

  async function read() {
    const controller = new AbortController();
    let watchdog;
    const alive = () => { clearTimeout(watchdog); watchdog = setTimeout(() => controller.abort(), SILENCE_MS); };
    alive();
    try {
      const response = await fetch(URL, { headers: { ...authHeaders(), ...(lastId ? { 'Last-Event-ID': lastId } : {}) }, signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setStatus('online');
      say({ status });
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        alive();
        buffer += value;
        const frames = buffer.split('\n\n');
        buffer = frames.pop();
        for (const frame of frames) {
          const event = parseFrame(frame);
          if (!event.id && !event.data) continue;
          say({ event });
          deliver(event);
        }
      }
    } finally { clearTimeout(watchdog); }
  }

  async function lead() {
    leading = true;
    let wait = 500;
    for (;;) {
      const started = Date.now();
      try { await read(); } catch { /* reported as a status below */ }
      if (Date.now() - started > 5000) wait = 500;
      setStatus('reconnecting');
      say({ status });
      await new Promise((resolve) => setTimeout(resolve, wait));
      wait = Math.min(wait * 2, 5000);
    }
  }

  // The lock is held until the tab closes; then the next tab takes over from
  // the last event it saw.
  if (channel && navigator.locks) navigator.locks.request(CHANNEL, lead);
  else lead();
}
