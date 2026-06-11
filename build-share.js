// Builds the zero-dependency shareable artifact:
//   dist/Janus-AdCP-Demo.html — dashboard + recorded run in ONE file.
// Anyone can double-click it (no Node, no servers) and replay the whole
// agent-to-agent transaction, including step mode.
//
//   node build-share.js        (needs hub/public/events.json — see record.js)

import { readFile, writeFile, mkdir } from 'node:fs/promises';

const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');

const [html, css, js, eventsRaw] = await Promise.all([
  read('./hub/public/index.html'),
  read('./hub/public/style.css'),
  read('./hub/public/app.js'),
  read('./hub/public/events.json'),
]);

if (js.includes('</script')) {
  console.error('app.js contains "</script" — inline embedding would break.');
  process.exit(1);
}

// JSON payloads may contain anything; make them <script>-safe.
const eventsJson = JSON.stringify(JSON.parse(eventsRaw).events)
  .replaceAll('</script', '<\\/script')
  .replaceAll('<!--', '<\\!--');

const out = html
  .replace('<link rel="stylesheet" href="/style.css" />', () => `<style>\n${css}\n</style>`)
  .replace(
    '<script src="/app.js"></script>',
    () => `<script>window.__JANUS_EVENTS__ = ${eventsJson};</script>\n<script>\n${js}\n</script>`,
  );

if (out === html) {
  console.error('Template markers not found — index.html changed?');
  process.exit(1);
}

await mkdir(new URL('./dist/', import.meta.url), { recursive: true });
const target = new URL('./dist/Janus-AdCP-Demo.html', import.meta.url);
await writeFile(target, out);
console.log(`Built dist/Janus-AdCP-Demo.html (${(out.length / 1024).toFixed(0)} KB) — share this single file.`);
