// A finished run as a file: JUnit for CI, a page for people, plain data for tools.
const xml = (value) => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); // eslint-disable-line no-control-regex
const seconds = (ms) => ((ms || 0) / 1000).toFixed(3);
export const titleOf = (result) => (result.row ? `${result.name} [${result.row}]` : result.name);
export const spent = (ms) => (ms == null ? '' : ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

// Every step with its depth, groups included.
export function* walk(steps, depth = 0) { for (const step of steps || []) { yield { step, depth }; if (step.children) yield* walk(step.children, depth + 1); } }
// It asked for a number that passes, so what is wrong is told by itself.
const counted = (step) => (step.children || []).some((child) => child.excused);
const SIGN = { passed: '✓', failed: '✗', skipped: '-', not_run: '·', canceled: '·', round: ' ' };
export function lines(result, { all = true } = {}) {
  const out = [];
  for (const { step, depth } of walk([...(result.steps || []), ...(result.cleanup || [])])) {
    if (!all && (step.status !== 'failed' || step.excused)) continue;
    const pad = '  '.repeat(depth);
    out.push(`${pad}${step.excused ? '-' : SIGN[step.status] || ' '} ${step.name}${step.excused ? ' did not pass' : ''}${step.durationMs != null ? ` (${spent(step.durationMs)})` : ''}`);
    if (step.status === 'failed' && counted(step) && step.message) out.push(`${pad}    ${step.message}`);
    if (step.status === 'failed' && !step.children && !step.excused) {
      const bad = (step.checks || []).filter((check) => !check.passed);
      if (!bad.length && step.message) out.push(`${pad}    ${step.message}`);
      for (const check of bad) out.push(`${pad}    ${check.message}`);
      for (const near of step.near || []) out.push(`${pad}      closest: ${near.request} — ${near.differences.join('; ')}`);
      if (step.request) out.push(`${pad}      request: ${step.request.method} ${step.request.url}`);
      if (step.response) out.push(`${pad}      answer: ${step.response.status} ${String(step.response.body ?? '').replace(/\s+/g, ' ').slice(0, 300)}`);
    }
  }
  return out;
}

export function junit(run, results) {
  const suites = new Map();
  for (const result of results) suites.set(result.suite || 'Tests', [...(suites.get(result.suite || 'Tests') || []), result]);
  const count = (list, ...statuses) => list.filter((result) => statuses.includes(result.status)).length;
  const attributes = (list, ms) => `tests="${list.length}" failures="${count(list, 'failed')}" errors="0" skipped="${count(list, 'not_run', 'skipped', 'canceled')}" time="${seconds(ms)}"`;
  const body = [...suites].map(([name, list]) => `  <testsuite name="${xml(name)}" ${attributes(list, list.reduce((sum, r) => sum + (r.durationMs || 0), 0))} timestamp="${new Date(run.startedAt).toISOString().slice(0, 19)}">\n${list.map((result) => {
    const inside = result.status === 'failed' ? `\n      <failure message="${xml(result.message)}">${xml(lines(result, { all: false }).join('\n'))}</failure>` : result.status === 'passed' ? '' : `\n      <skipped${result.message ? ` message="${xml(result.message)}"` : ''}/>`;
    return `    <testcase classname="${xml(name)}" name="${xml(titleOf(result))}" time="${seconds(result.durationMs)}">${inside}\n      <system-out>${xml(lines(result).join('\n'))}</system-out>\n    </testcase>`;
  }).join('\n')}\n  </testsuite>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="${xml(run.label || 'Sidegate')}" ${attributes(results, run.durationMs)}>\n${body}\n</testsuites>\n`;
}

const STATUS = { passed: 'Passed', failed: 'Failed', not_run: 'Not run', skipped: 'Skipped', canceled: 'Stopped', running: 'Running', queued: 'Waiting' };
const message = (title, { method, url, headers, body, status, timeMs }) => `<details><summary>${title} <code>${xml(method ? `${method} ${url}` : `${status} · ${spent(timeMs)}`)}</code></summary><pre>${xml(Object.entries(headers || {}).map(([name, value]) => `${name}: ${value}`).join('\n'))}${body ? `\n\n${xml(pretty(body))}` : ''}</pre></details>`;
const pretty = (body) => { try { return JSON.stringify(JSON.parse(body), null, 2); } catch { return body; } };
export function html(run, results) {
  const step = ({ step: item, depth }) => `<li class="${item.excused ? 'skipped' : item.status}" style="margin-left:${depth * 20}px"><b></b><div><p>${xml(item.name)} <small>${spent(item.durationMs)}${item.tries > 1 ? ` · ${item.tries} tries` : ''}</small></p>${(item.checks || []).map((check) => `<p class="check ${check.passed ? 'passed' : 'failed'}">${check.passed ? xml(check.label) : `<em>${xml(check.message)}</em>`}</p>`).join('')}${item.message && !(item.checks || []).some((check) => !check.passed) && (!item.children || counted(item)) ? `<p class="why">${xml(item.message)}</p>` : ''}${item.request ? message('Request', item.request) : ''}${item.response ? message('Answer', item.response) : ''}</div></li>`;
  const total = (status) => results.filter((result) => result.status === status).length;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${xml(run.label || 'Tests')} · ${STATUS[run.status]}</title><style>
:root{color-scheme:light dark;--line:#8883;--ok:#1a7f4b;--bad:#c62f3d;--dim:#7a7a80}@media(prefers-color-scheme:dark){:root{--ok:#4cc38a;--bad:#ff7b86}}
body{font:15px/1.5 system-ui,sans-serif;max-width:900px;margin:40px auto;padding:0 20px}h1{font-size:24px;margin:0}header p{color:var(--dim);margin:4px 0 24px}
article{border:1px solid var(--line);border-radius:10px;margin:0 0 12px}article>summary{padding:12px 16px;cursor:pointer;display:flex;gap:10px;align-items:baseline}article summary{list-style:none}
.test{border:1px solid var(--line);border-radius:10px;margin:0 0 12px}.test>summary{padding:12px 16px;cursor:pointer}ul{list-style:none;margin:0;padding:0 16px 12px}li{display:flex;gap:10px;padding:8px 0;border-top:1px solid var(--line)}li>div{flex:1;min-width:0}p{margin:0}small,.not_run,.skipped{color:var(--dim)}
li>b::before{content:"·"}li.passed>b::before,.check.passed::before{content:"✓ ";color:var(--ok)}li.failed>b::before,.check.failed::before{content:"✗ ";color:var(--bad)}.check{font-size:14px;color:var(--dim)}em,.why{color:var(--bad);font-style:normal;overflow-wrap:anywhere}
pre{overflow:auto;background:#8881;padding:12px;border-radius:8px;font-size:12.5px;max-height:420px}details details{margin-top:6px;font-size:14px}.tag{font-weight:600}.tag.passed{color:var(--ok)}.tag.failed{color:var(--bad)}
</style></head><body><header><h1>${xml(run.label || 'Tests')}</h1><p><span class="tag ${run.status}">${STATUS[run.status]}</span> · ${total('passed')} passed · ${total('failed')} failed${total('not_run') ? ` · ${total('not_run')} not run` : ''} · ${spent(run.durationMs)} · ${new Date(run.startedAt).toISOString().replace('T', ' ').slice(0, 16)} UTC${run.environment ? ` · ${xml(run.environment)}` : ''}</p></header>
${results.map((result) => `<details class="test"${result.status === 'failed' ? ' open' : ''}><summary><span class="tag ${result.status}">${STATUS[result.status]}</span> ${xml(titleOf(result))} <small>${result.suite ? `${xml(result.suite)} · ` : ''}${spent(result.durationMs)}</small></summary><ul>${[...walk([...result.steps, ...result.cleanup])].map(step).join('')}</ul></details>`).join('\n')}
</body></html>\n`;
}
export const json = (run, results) => `${JSON.stringify({ ...run, results }, null, 2)}\n`;
export const REPORTS = { junit: ['application/xml', 'xml', junit], html: ['text/html', 'html', html], json: ['application/json', 'json', json] };
