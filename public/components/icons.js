// Icon markup is static and written here; nothing captured ever reaches it.
import { h } from '../core/vdom.js';
import { state } from '../core/store.js';

const svg = (inner, o = {}) => `<svg width="${o.w || 17}" height="${o.h || o.w || 17}" viewBox="0 0 24 24" fill="none" stroke="${o.stroke || 'currentColor'}" stroke-width="${o.sw || 1.7}" stroke-linecap="round" stroke-linejoin="round" style="${o.style || ''}">${inner}</svg>`;

const WS_ICON_PATHS = {
  box: ['M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z', 'm3.3 7 8.7 5 8.7-5', 'M12 22V12'],
  zap: ['M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z'],
  flask: ['M14 2v6a2 2 0 0 0 .245.96l5.51 10.08A2 2 0 0 1 18 22H6a2 2 0 0 1-1.755-2.96l5.51-10.08A2 2 0 0 0 10 8V2', 'M6.453 15h11.094', 'M8.5 2h7'],
  globe: ['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z', 'M12 2a14.5 14.5 0 0 0 0 20', 'M12 2a14.5 14.5 0 0 1 0 20', 'M2 12h20'],
  rocket: ['M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z', 'M12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z', 'M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0', 'M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5'],
  layers: ['m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z', 'M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12', 'M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17'],
};
export const icons = {
  webhook: (o = {}) => svg('<path d="M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2"/><path d="m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06"/><path d="m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8"/>', o),
  mock: (o = {}) => svg('<rect x="2.5" y="3" width="19" height="7.5" rx="2"/><rect x="2.5" y="13.5" width="19" height="7.5" rx="2"/><path d="M6.5 6.75h.01M6.5 17.25h.01"/>', o),
  dashboard: (o = {}) => svg('<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>', o),
  layers: (o = {}) => svg('<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/>', o),
  chevDown: (o = {}) => svg('<path d="M6 9l6 6 6-6"/>', o),
  chevRight: (o = {}) => svg('<path d="M9 18l6-6-6-6"/>', o),
  chevLeft: (o = {}) => svg('<path d="M15 18l-6-6 6-6"/>', o),
  chevUpDown: (o = {}) => svg('<path d="M8 9l4-4 4 4"/><path d="M16 15l-4 4-4-4"/>', o),
  plus: (o = {}) => svg('<path d="M12 5v14M5 12h14"/>', { sw: 2, ...o }),
  check: (o = {}) => svg('<path d="M20 6 9 17l-5-5"/>', { sw: 2.2, ...o }),
  copy: (o = {}) => svg('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>', o),
  trash: (o = {}) => svg('<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>', o),
  edit: (o = {}) => svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>', o),
  gear: (o = {}) => svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>', o),
  search: (o = {}) => svg('<circle cx="11" cy="11" r="7"/><path d="m21 21-4-4"/>', { sw: 1.9, ...o }),
  warning: (o = {}) => svg('<path d="M10.3 3.3 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.3a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>', { sw: 1.8, ...o }),
  shield: (o = {}) => svg('<path d="M12 2 4 5v6c0 5 3.4 8.5 8 11 4.6-2.5 8-6 8-11V5l-8-3Z"/><path d="m9 12 2 2 4-4"/>', { sw: 2, ...o }),
  lock: (o = {}) => svg('<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>', { sw: 1.8, ...o }),
  replay: (o = {}) => svg('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>', { sw: 1.9, ...o }),
  compare: (o = {}) => svg('<path d="M9 3v18M4 8h5M4 14h5M20 8h-5M20 14h-5M15 3v18"/>', { sw: 1.8, ...o }),
  download: (o = {}) => svg('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>', { sw: 1.8, ...o }),
  x: (o = {}) => svg('<path d="M18 6 6 18M6 6l12 12"/>', { sw: 1.9, ...o }),
  keyboard: (o = {}) => svg('<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M9 15.5h6"/>', { sw: 1.8, ...o }),
  upload: (o = {}) => svg('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 8l5-5 5 5M12 3v12"/>', { sw: 1.8, ...o }),
  circleInfo: (o = {}) => svg('<circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>', { sw: 2, ...o }),
  collapse: (o = {}) => svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>', o),
  arrowRight: (o = {}) => svg('<path d="M5 12h14M13 6l6 6-6 6"/>', { sw: 1.8, ...o }),
  eye: (o = {}) => svg('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>', { sw: 1.8, ...o }),
  tag: (o = {}) => svg('<path d="M12.59 2.59A2 2 0 0 0 11.17 2H4a2 2 0 0 0-2 2v7.17a2 2 0 0 0 .59 1.41l8 8a2 2 0 0 0 2.82 0l7.17-7.17a2 2 0 0 0 0-2.82Z"/><circle cx="7.5" cy="7.5" r="1.5"/>', { sw: 2, ...o }),
  kebab: (o = {}) => `<svg width="${o.w || 18}" height="${o.h || o.w || 18}" viewBox="0 0 24 24" fill="currentColor" stroke="none" style="${o.style || ''}"><circle cx="12" cy="5" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="12" cy="19" r="1.7"/></svg>`,
};


Object.assign(icons, {
  together: (o = {}) => svg('<rect x="4" y="4" width="6" height="16" rx="2"/><rect x="14" y="4" width="6" height="16" rx="2"/>', { sw: 1.8, ...o }),
  inorder: (o = {}) => svg('<rect x="4" y="4" width="16" height="6" rx="2"/><rect x="4" y="14" width="16" height="6" rx="2"/>', { sw: 1.8, ...o }),
  loop: (o = {}) => svg('<path d="m17 2 4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/>', { sw: 1.8, ...o }),
  rows: (o = {}) => svg('<path d="M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01"/>', { sw: 2, ...o }),
  branch: (o = {}) => svg('<path d="M12 3v5c0 4-6 3-6 8v4M12 8c0 4 6 3 6 8v4"/>', { sw: 1.9, ...o }),
  skip: (o = {}) => svg('<path d="m5 5 9 7-9 7ZM18.5 5v14"/>', { sw: 1.8, ...o }),
  globe: (o = {}) => svg('<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20M12 2a14.5 14.5 0 0 1 0 20M2 12h20"/>', o),
  pin: (o = {}) => svg('<path d="M12 17v5M5 17h14l-2-4V5h1V3H6v2h1v8Z"/>', o),
  play: (o = {}) => svg('<path d="m7 4 12 8-12 8Z"/>', o),
  pause: (o = {}) => svg('<path d="M8 5v14M16 5v14"/>', { sw: 2.4, ...o }),
  move: (o = {}) => svg('<path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>', { sw: 1.8, ...o }),
  flag: (o = {}) => svg('<path d="M5 21V4h13l-3 4.5L18 13H5"/>', { sw: 1.8, ...o }),
  target: (o = {}) => svg('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3"/>', { sw: 1.8, ...o }),
  checks: (o = {}) => svg('<path d="m3 6 2 2 3-4M3 15l2 2 3-4M12 7h9M12 16h9"/>', { sw: 2, ...o }),
  stop: (o = {}) => svg('<rect x="5" y="5" width="14" height="14" rx="2"/>', o),
  up: (o = {}) => svg('<path d="m6 15 6-6 6 6"/>', { sw: 2, ...o }),
  down: (o = {}) => svg('<path d="m6 9 6 6 6-6"/>', { sw: 2, ...o }),
  flask: (o = {}) => svg('<path d="M14 2v6a2 2 0 0 0 .25.96l5.5 10.08A2 2 0 0 1 18 22H6a2 2 0 0 1-1.75-2.96l5.5-10.08A2 2 0 0 0 10 8V2M8.5 2h7M6.8 15h10.4"/>', o),
  clock: (o = {}) => svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>', o),
  send: (o = {}) => svg('<path d="M21 3 10 14M21 3l-7 18-4-7-7-4Z"/>', o),
  inbox: (o = {}) => svg('<path d="M3 13h5l1.5 3h5L16 13h5M5.5 5h13L21 13v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5Z"/>', o),
  chat: (o = {}) => svg('<path d="M4 5h11v8H8l-4 3ZM19 9h1v11l-4-3h-6"/>', o),
  help: (o = {}) => svg('<circle cx="12" cy="12" r="9"/><path d="M9.4 9.4a2.7 2.7 0 1 1 3.9 2.4c-.8.4-1.3 1-1.3 1.9M12 16.8v.1"/>', o),
  minus: (o = {}) => svg('<path d="M6 12h12"/>', { sw: 2, ...o }),
  flow: (o = {}) => svg('<rect x="3" y="3" width="7.5" height="6" rx="1.5"/><rect x="13.5" y="15" width="7.5" height="6" rx="1.5"/><path d="M6.75 9v5a4 4 0 0 0 4 4h2.75"/><path d="M13.5 6h3.75v5.5"/><path d="m15 9.5 2.25 2.25L19.5 9.5"/>', o),
  undo: (o = {}) => svg('<path d="M8 5 3.5 9.5 8 14"/><path d="M4 9.5h10a5.5 5.5 0 0 1 0 11h-3"/>', { sw: 1.9, ...o }),
  redo: (o = {}) => svg('<path d="m16 5 4.5 4.5L16 14"/><path d="M20 9.5H10a5.5 5.5 0 0 0 0 11h3"/>', { sw: 1.9, ...o }),
  fit: (o = {}) => svg('<path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4"/><rect x="8.5" y="8.5" width="7" height="7" rx="1"/>', { sw: 1.8, ...o }),
  tidy: (o = {}) => svg('<rect x="4" y="3.5" width="7" height="5" rx="1"/><rect x="4" y="15.5" width="7" height="5" rx="1"/><rect x="15" y="9.5" width="6" height="5" rx="1"/><path d="M7.5 8.5v7M11 6h3v6M11 18h3v-6h1"/>', { sw: 1.7, ...o }),
  note: (o = {}) => svg('<path d="M20 4H4v16h10l6-6Z"/><path d="M14 20v-6h6M8 9h8M8 13h3"/>', { sw: 1.7, ...o }),
  link: (o = {}) => svg('<path d="M12 3v15"/><path d="m6.5 13 5.5 5.5 5.5-5.5"/>', { sw: 2, ...o }),
  app: (o = {}) => svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M6.5 6.5h.01M9.5 6.5h.01"/>', { sw: 1.8, ...o }),
  panel: (o = {}) => svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>', { sw: 1.8, ...o }),
  wrap: (o = {}) => svg('<path d="M3 6h18M3 12h14.5a3.2 3.2 0 0 1 0 6.4H13M3 18.4h5"/><path d="m15.4 15.8-2.6 2.6 2.6 2.6"/>', { sw: 1.8, ...o }),
  tall: (o = {}) => svg('<path d="M4 3h16M4 21h16M12 7v10M9 9.6 12 7l3 2.6M9 14.4l3 2.6 3-2.6"/>', { sw: 1.8, ...o }),
  command: (o = {}) => svg('<path d="M9 6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3Z"/>', o),
});

export const WORKSPACE_ICONS = Object.keys(WS_ICON_PATHS);
export const WORKSPACE_COLORS = ['#edecec', '#238636', '#d69a3c', '#6ea8fe', '#b79cff', '#f0857d'];
export function workspaceIcon(key, o = {}) {
  const paths = Object.hasOwn(WS_ICON_PATHS, key) ? WS_ICON_PATHS[key] : WS_ICON_PATHS.box;
  return svg(paths.map((d) => `<path d="${d}"/>`).join(''), { w: 16, sw: 1.9, stroke: '#1a0e07', ...o });
}
// Colors reach a style attribute, so only plain hex is accepted.
export const workspaceColor = (value) => (/^#[0-9a-f]{6}$/i.test(String(value)) ? value : WORKSPACE_COLORS[0]);

// Official logos, without a background of their own. The ones that are a single
// colour take the colour of the text, so they stay visible in both themes. The
// name next to a logo is its text.
const ONE_COLOUR = /\/(openai|cline|cursor|devin|zed|goose|mcp)\.svg$/;
const logoMark = (src, size) => (ONE_COLOUR.test(src)
  ? h('span', { class: 'logo mono', 'aria-hidden': 'true', style: `width:${size}px;height:${size}px;-webkit-mask-image:url(${src});mask-image:url(${src})` })
  : h('img', { class: 'logo', src, alt: '', width: size, height: size }));
export function clientLogo(clientId, size = 32) {
  const client = state.agentOptions && state.agentOptions.clients.find((item) => item.id === clientId);
  return logoMark((client && client.logo) || '/logos/mcp.svg', size);
}
export const icon = (name, options = {}) => (name === 'mcp' ? logoMark('/logos/mcp.svg', options.w || 16) : h('span', { html: icons[name]({ w: 16, ...options }), style: 'display:inline-flex', 'aria-hidden': 'true' }));
