// Boots the whole demo: hub (dashboard), seller agent, buyer agent.
// One process for convenience — but the agents still talk to each other
// over real localhost HTTP, so everything on the dashboard's "wire" column
// is genuine network traffic.
//
//   node start.js          start and print the dashboard URL
//   node start.js --open   also open the dashboard in your browser

import { spawn } from 'node:child_process';
import { PORTS, URLS } from './lib/config.js';
import { startHub } from './hub/server.js';
import { startSeller } from './seller/server.js';
import { startBuyer } from './buyer/server.js';

const banner = String.raw`
     ◑  J A N U S   —  AdCP buyer ⇄ seller demo
`;

try {
  await startHub({ port: PORTS.hub });
  await startSeller({ port: PORTS.seller });
  await startBuyer({ port: PORTS.buyer });
} catch (err) {
  if (err.code === 'EADDRINUSE') {
    console.error(`\nPort ${err.port} is already in use — is another start.js still running?`);
    process.exit(1);
  }
  throw err;
}

console.log(banner);
console.log(`  Dashboard      ${URLS.hub}            ← open this`);
console.log(`  Seller agent   ${URLS.sellerMcp}    (AdCP over MCP/JSON-RPC)`);
console.log(`  Buyer agent    ${URLS.buyer}            (run API + AdCP webhook receiver)`);
console.log('\n  Press the dashboard’s ▶ Run scenario button, or POST to /api/run.');
console.log('  Ctrl+C stops all three services.\n');

if (process.argv.includes('--open')) {
  spawn('cmd', ['/c', 'start', '', URLS.hub], { detached: true, stdio: 'ignore' }).unref();
}
