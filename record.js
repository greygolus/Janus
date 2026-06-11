// Records a full scenario run into hub/public/events.json — the recording that
// powers replay mode (static hosting / the single-file share build).
//
//   node start.js     (terminal 1)
//   node record.js    (terminal 2) → hub/public/events.json

import { writeFile } from 'node:fs/promises';
import { URLS } from './lib/config.js';

const health = await fetch(`${URLS.hub}/healthz`).catch(() => null);
if (!health?.ok) {
  console.error('Hub not reachable — run "node start.js" first.');
  process.exit(1);
}

console.log('Starting a fresh scenario run…');
const run = await fetch(`${URLS.hub}/api/run`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({}),
});
if (run.status !== 202) {
  console.error(`/api/run returned ${run.status}: ${await run.text()}`);
  process.exit(1);
}

const deadline = Date.now() + 120000;
let events = [];
process.stdout.write('Recording');
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 1500));
  process.stdout.write('.');
  events = (await (await fetch(`${URLS.hub}/api/events`)).json()).events;
  if (events.some((e) => e.kind === 'system' && (e.title === 'scenario.complete' || e.title === 'scenario.error'))) break;
}
console.log('');

if (!events.some((e) => e.title === 'scenario.complete')) {
  console.error('Run did not complete cleanly — recording aborted.');
  process.exit(1);
}

const out = new URL('./hub/public/events.json', import.meta.url);
await writeFile(out, JSON.stringify({ recorded_at: new Date().toISOString(), events }, null, 1));
console.log(`Saved ${events.length} events → hub/public/events.json`);
console.log('Rebuild the single-file demo with: node build-share.js');
