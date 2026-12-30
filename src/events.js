// In-process event bus. Browsers follow it over Server-Sent Events; other parts
// of the app (such as MCP tools waiting for a request) subscribe directly.
const HISTORY = 500;
const MAX_BUFFERED = 4 * 1024 * 1024;

export class Events {
  constructor() {
    this.clients = new Set();
    this.listeners = new Set();
    this.history = [];
    this.nextId = 1;
    // Distinguishes ids of this process from those of an earlier one.
    this.epoch = Date.now().toString(36);
  }

  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribe(res, lastEventId) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');
    const [epoch, seen] = String(lastEventId || '').split(':');
    if (epoch) {
      const missed = epoch === this.epoch ? this.history.filter((item) => item.id > Number(seen)) : [];
      const complete = epoch === this.epoch && (!this.history.length || this.history[0].id <= Number(seen) + 1);
      // What cannot be replayed has to be loaded again.
      if (complete) for (const item of missed) res.write(item.frame);
      else res.write('event: resync\ndata: {}\n\n');
    }
    res.write(`id: ${this.epoch}:${this.nextId - 1}\nevent: hello\ndata: {}\n\n`);
    this.clients.add(res);
    const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closing */ } }, 25_000);
    const drop = () => { clearInterval(ping); this.clients.delete(res); };
    res.on('close', drop);
    res.on('error', drop);
  }

  broadcast(type, data) {
    const id = this.nextId++;
    const frame = `id: ${this.epoch}:${id}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    this.history.push({ id, frame });
    if (this.history.length > HISTORY) this.history.shift();
    for (const listener of this.listeners) {
      try { listener(type, data); }
      catch (error) {
        // eslint-disable-next-line no-console
        console.error('[sidegate] event listener failed:', error && error.message || error);
      }
    }
    for (const res of this.clients) {
      // A reader that stopped reading reconnects and catches up instead of
      // making this process hold everything it missed.
      if (res.writableLength > MAX_BUFFERED) { this.clients.delete(res); res.destroy(); continue; }
      try { res.write(frame); } catch { this.clients.delete(res); }
    }
  }

  count() { return this.clients.size; }

  closeAll() {
    for (const res of this.clients) { try { res.end(); } catch { /* ignore */ } }
    this.clients.clear();
    this.listeners.clear();
  }
}
