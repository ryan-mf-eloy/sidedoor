// Webhook (inspector) pipeline: enforce access, then apply forwarding rules
// (forward / drop / respond / transform / tag) or accept. Everything is stored.
import { evaluateForwarding } from '../lib/match.js';
import { hopCount } from '../lib/target.js';
import { viewOf } from './shown.js';
import { responseContext } from '../lib/mockPath.js';
import { isJsonType, render } from '../lib/template.js';
import { sendRequest } from '../lib/proxy.js';
import { clampStatus } from './status.js';
import { captureBase, createRecorder, eventLabelFor } from './capture.js';
import { checkAccess, checkSchema } from './policy.js';
import { forcedFailure } from './forced.js';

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

  const checked = checkSchema(ep.validation, rc);
  if (checked && checked.reject) {
    const body = json({ error: 'does not match the schema', problems: checked.problems });
    record(422, JSON_H, body, { outcome: 'invalid', signature, note: checked.note, responseBody: body });
    return;
  }

  const view = viewOf(ctx, ep, rc);
  const rule = evaluateForwarding(cfg.rules, cfg.ruleMatch, view.rules);
  const action = rule ? rule.action : (ep.forward_target ? 'forward' : 'accept');
  const note = rule ? `rule:${rule.action}` : signatureNote || (checked && checked.note) || null;
  const common = { signature, note, ruleId: rule && rule.id || null };
  const answer = (status, body, extra) => record(status, JSON_H, body, { ...common, responseBody: body, responseHeaders: JSON_H, ...extra });

  if (action === 'drop') return void answer(200, json({ dropped: true }), { outcome: 'dropped' });
  if (action === 'respond') {
    return void answer(clampStatus(rule.respondStatus, 200), rule.respondBody != null ? render(String(rule.respondBody), responseContext(view.templates), { json: true }) : '{}', { outcome: 'responded' });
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

  await customAnswer(ctx, ep, rc, record, common, view);
}

// What a webhook says when no rule applies: by default a plain confirmation.
// Some providers first check that the address is yours.
async function customAnswer(ctx, ep, rc, record, common, view) {
  const settings = ep.answer || {};
  const context = { ...responseContext(view.templates), state: {} };
  const send = (status, headers, body, extra = {}) => record(status, headers, body, { ...common, responseBody: body, responseHeaders: headers, ...extra });
  if (settings.handshake === 'meta' && rc.method === 'GET' && rc.query['hub.mode'] === 'subscribe') {
    const right = !settings.verifyToken || rc.query['hub.verify_token'] === settings.verifyToken;
    return void send(right ? 200 : 403, { 'Content-Type': 'text/plain' }, right ? String(rc.query['hub.challenge'] || '') : 'wrong verify token', { note: right ? 'handshake: meta' : 'handshake refused: wrong verify token' });
  }
  if (settings.handshake === 'slack' && rc.bodyObj && rc.bodyObj.type === 'url_verification') {
    return void send(200, { 'Content-Type': 'text/plain' }, typeof rc.bodyObj.challenge === 'string' ? rc.bodyObj.challenge : '', { note: 'handshake: slack' });
  }
  const failing = forcedFailure(ctx, ep.id) || (ctx.store.takeFailure(ep.id) ? 500 : 0);
  if (failing) return void send(failing, JSON_H, json({ error: 'simulated failure' }), { note: 'simulated failure' });
  if (settings.delay) { if (!record.begin(common)) return; await new Promise((resolve) => { setTimeout(resolve, Math.min(settings.delay, 60_000)); }); }
  const type = settings.contentType || 'application/json';
  const headers = { 'Content-Type': type, ...settings.headers };
  send(clampStatus(settings.status, 200), headers, settings.body == null ? json({ received: true }) : render(settings.body, context, { json: isJsonType(type) }));
}
