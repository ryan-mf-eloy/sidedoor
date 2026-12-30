// Webhook (inspector) pipeline: enforce access, then apply forwarding rules
// (forward / drop / respond / transform / tag) or accept. Everything is stored.
import { evaluateForwarding } from '../lib/match.js';
import { hopCount } from '../lib/target.js';
import { sendRequest } from '../lib/proxy.js';
import { clampStatus } from './status.js';
import { captureBase, createRecorder, eventLabelFor } from './capture.js';
import { checkAccess } from './policy.js';

const JSON_H = { 'Content-Type': 'application/json' };
const json = (value) => JSON.stringify(value);

export async function handleWebhook(ctx, ep, rc, respond) {
  const cfg = ep.config;
  const base = { ...captureBase(ep, rc), eventLabel: eventLabelFor(rc.bodyObj) || `${rc.method} ${rc.path}` };
  const record = createRecorder(ctx, ep, base, respond);

  const { signature, note: signatureNote, refusal } = checkAccess(ctx, ep, rc);
  if (refusal) {
    const body = json(refusal.body);
    record(refusal.status, { ...JSON_H, ...refusal.headers }, body, { ...refusal.extra, responseBody: body });
    return;
  }

  const rule = evaluateForwarding(cfg.rules, cfg.ruleMatch, { method: rc.method, path: rc.path, headers: rc.headers, query: rc.query, bodyObj: rc.bodyObj });
  const action = rule ? rule.action : (ep.forward_target ? 'forward' : 'accept');
  const note = rule ? `rule:${rule.action}` : signatureNote;
  const common = { signature, note, ruleId: rule && rule.id || null };
  const answer = (status, body, extra) => record(status, JSON_H, body, { ...common, responseBody: body, responseHeaders: JSON_H, ...extra });

  if (action === 'drop') return void answer(200, json({ dropped: true }), { outcome: 'dropped' });
  if (action === 'respond') {
    return void answer(clampStatus(rule.respondStatus, 200), rule.respondBody != null ? String(rule.respondBody) : '{}', { outcome: 'responded' });
  }
  if (action === 'tag') return void answer(200, json({ received: true }), { note: `tag:${rule.value || rule.key || ''}` });

  if ((action === 'forward' || action === 'transform') && ep.forward_target) {
    if (!record.begin({ ...common, forwardedTo: ep.forward_target })) return;
    const options = ep.forwardOptions;
    const replacement = action === 'transform' && rule.transform ? Buffer.from(String(rule.transform)) : null;
    const sent = await sendRequest({
      target: ep.forward_target,
      method: rc.method,
      rawHeaders: rc.rawHeaders,
      extraHeaders: {
        'X-Forwarded-For': rc.ip, 'X-Forwarded-Host': rc.headers.host, 'X-Forwarded-Proto': rc.proto,
        ...(replacement ? { 'Content-Encoding': null } : {}),
      },
      body: replacement || rc.rawBytes,
      subpath: options.path ? rc.rawSubpath : '',
      rawQuery: options.query ? rc.rawQuery : '',
      hop: hopCount(rc.headers),
      adminPort: ctx.adminPort,
      timeoutMs: options.timeoutMs,
      maxResponseBytes: ctx.config.maxBodyBytes,
    });
    if (!sent.ok) {
      const body = json({ error: 'forward failed', reason: sent.error });
      record(502, JSON_H, body, { outcome: 'forward_failed', signature, note: `forward error: ${sent.error}`, forwardedTo: sent.target, responseBody: body, responseHeaders: JSON_H });
      return;
    }
    record(sent.status, sent.headers, sent.bytes, { outcome: 'forwarded', ...common, forwardedTo: sent.target, responseHeaders: sent.headers, responseBody: sent.text });
    return;
  }

  answer(200, json({ received: true }), {});
}
