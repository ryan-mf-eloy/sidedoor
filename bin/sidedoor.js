#!/usr/bin/env node
// Command-line entry point. Kept free of static imports so that an old Node
// version gets a readable message instead of a syntax or module error.
const [major, minor] = process.versions.node.split('.').map(Number);
// The MCP bridge only relays messages and also runs on the older Node that some
// agents bring along.
const bridge = process.argv[2] === 'mcp' && !/^[a-z]/.test(process.argv[3] || '') && major >= 20;
if (!bridge && (major < 24 || (major === 24 && minor < 2))) {
  console.error(`Sidedoor needs Node.js 24.2 or newer. This is ${process.versions.node}.`);
  process.exit(1);
}
if (bridge) {
  const { runBridge } = await import('../src/mcp/bridge.js');
  const option = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
  await runBridge({ client: option('--client'), name: option('--name'), autostart: !process.argv.includes('--no-autostart') });
} else {
  const { main } = await import('../src/cli.js');
  await main(process.argv.slice(2));
}
