// Other ways to be reachable from the internet, for people without Tailscale.
// Each one runs as a child process for as long as Sidegate does; the interface
// and the stored state are those of tailscale.js.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

export const TUNNELS = {
  cloudflare: { name: 'Cloudflare Tunnel', binary: 'cloudflared', args: (port) => ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], url: /https:\/\/[a-z0-9-]+\.trycloudflare\.com/ },
  ngrok: { name: 'ngrok', binary: 'ngrok', args: (port) => ['http', String(port), '--log', 'stdout', '--log-format', 'json'], url: /"url":"(https:\/\/[^"]+)"/ },
};
const START_MS = 25_000;
// Which of these programs can be started, looked up as a terminal would.
export function installedTunnels(binaries = {}) {
  const places = String(process.env.PATH || '').split(delimiter).filter(Boolean);
  const names = (name) => (process.platform === 'win32' ? [`${name}.exe`, `${name}.cmd`, name] : [name]);
  return Object.fromEntries(Object.entries(TUNNELS).map(([id, { binary }]) => { const name = (binaries || {})[id] || binary; return [id, isAbsolute(name) ? existsSync(name) : places.some((place) => names(name).some((file) => existsSync(join(place, file))))]; }));
}

export class Exposure {
  constructor({ store, config, events, tailscale, binaries = {} }) {
    Object.assign(this, { store, config, events, tailscale, binaries, child: null, closed: false, queue: Promise.resolve() });
    // A tunnel dies with the process that started it.
    const state = store.getFunnel();
    if (state && state.provider && state.provider !== 'tailscale') {
      this.endOrphan();
      store.setFunnel({ active: 0, since: null, base_url: null, provider: null });
    }
  }
  // After a crash the tunnel of the last run may still be open to the internet.
  // Process numbers are reused, so it is ended only if it still is that program.
  endOrphan() {
    const { pid, command } = this.store.getTunnelProcess();
    if (!pid || process.platform === 'win32') return;
    const found = spawnSync('ps', ['-ww', '-o', 'args=', '-p', String(pid)], { encoding: 'utf8', timeout: 3000 });
    if (command && String(found.stdout || '').trim().endsWith(command)) { try { process.kill(pid); this.store.addFunnelHistory({ label: 'Tunnel of the previous run closed', kind: 'down' }); } catch { /* it has just ended */ } }
    this.store.setTunnelProcess({});
  }
  get ingestPort() { return this.ingest ? this.ingest() : this.config.ingestPort; }
  get setup() { return this.tailscale.setup || null; }
  summary() { return this.tailscale.summary(); }
  // While another tunnel is in use, Tailscale must not overwrite its state.
  async refresh() { return this.child ? this.store.getFunnel() : this.tailscale.refresh(); }

  // One change at a time: two at once could leave a tunnel nobody keeps track of.
  inTurn(work) { const next = this.queue.then(work, work); this.queue = next.catch(() => {}); return next; }
  enable(provider = 'tailscale') { return this.inTurn(() => this.open(provider)); }
  disable() { return this.inTurn(() => this.shut()); }

  async open(provider) {
    if (this.closed) return this.store.getFunnel();
    if (this.child) await this.stopChild();
    if (provider === 'tailscale') { const state = await this.tailscale.enable(); this.store.setFunnel({ provider: state && state.active ? 'tailscale' : null }); return this.store.getFunnel(); }
    const current = this.store.getFunnel();
    if (current.active) await this.tailscale.disable();
    return this.startChild(provider);
  }
  async shut() {
    if (!this.child) return this.tailscale.disable();
    await this.stopChild();
    this.store.addFunnelHistory({ label: 'Tunnel closed', kind: 'down' });
    return this.publish({ active: 0, since: null, base_url: null, provider: null, last_error: null });
  }
  publish(patch) { const state = this.store.setFunnel(patch); this.events.broadcast('funnel', state); return state; }

  startChild(provider) {
    const { name, binary, args, url } = TUNNELS[provider];
    const failed = (reason) => { this.store.addFunnelHistory({ label: `${name} failed`, detail: reason, kind: 'error' }); return this.publish({ active: 0, since: null, base_url: null, provider: null, last_error: reason }); };
    return new Promise((resolve) => {
      const child = spawn(this.binaries[provider] || binary, args(this.ingestPort), { stdio: ['ignore', 'pipe', 'pipe'] });
      this.child = child;
      this.starting = child;
      this.store.setTunnelProcess({ pid: child.pid, command: args(this.ingestPort).join(' ') });
      let output = '';
      let settled = false;
      const settle = (state) => { if (!settled) { settled = true; this.starting = null; clearTimeout(timer); resolve(state); } };
      const timer = setTimeout(() => { child.kill(); settle(failed(`${name} gave no address in ${START_MS / 1000} seconds`)); }, START_MS);
      const listen = (chunk) => {
        if (settled) return;
        output = (output + chunk).slice(-20_000);
        const match = url.exec(output);
        if (!match) return;
        const address = match[1] || match[0];
        this.store.addFunnelHistory({ label: `${name} opened`, detail: address, kind: 'up' });
        settle(this.publish({ active: 1, since: Date.now(), base_url: address, provider, machine: null, region: null, ingest_port: this.ingestPort, last_error: null }));
      };
      child.stdout.on('data', listen);
      child.stderr.on('data', listen);
      child.once('error', (error) => { if (this.child === child) this.child = null; settle(failed(error.code === 'ENOENT' ? `${name} is not installed: the command ${binary} was not found` : error.message)); });
      child.once('exit', (code) => {
        const mine = this.child === child;
        if (mine) this.child = null;
        if (!settled) { const line = output.trim().split('\n').at(-1) || ''; settle(failed(`${name} stopped (code ${code}) ${line.slice(0, 300)}`.trim())); }
        else if (mine && !child.closing) { this.store.addFunnelHistory({ label: `${name} stopped`, kind: 'error' }); this.publish({ active: 0, since: null, base_url: null, provider: null, last_error: `${name} stopped unexpectedly` }); }
      });
    });
  }
  async stopChild() {
    const { child } = this;
    if (!child) return;
    child.closing = true;
    this.child = null;
    if (child.exitCode !== null || child.signalCode) return;
    await new Promise((resolve) => {
      const force = setTimeout(() => child.kill('SIGKILL'), 3000);
      child.once('exit', () => { clearTimeout(force); resolve(); });
      child.kill();
    });
  }
  close() { this.closed = true; if (this.starting) this.starting.kill(); return this.inTurn(() => this.end()); }
  async end() { if (this.child) { await this.stopChild(); this.store.setFunnel({ active: 0, since: null, base_url: null, provider: null }); } }
}
