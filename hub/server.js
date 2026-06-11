// Demo hub: collects telemetry events from both agents, streams them to the
// dashboard over SSE, and proxies run/reset so the browser only ever talks
// to one origin. The hub is observability only — no AdCP traffic flows
// through it; buyer and seller talk to each other directly.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, sendJson, readJson, openSse } from '../lib/http.js';
import { URLS } from '../lib/config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function startHub({ port }) {
  let events = [];
  let seq = 0;
  const clients = new Set();

  function broadcast(eventName, data) {
    for (const client of clients) {
      if (!client.send(eventName, data)) clients.delete(client);
    }
  }

  const app = createApp({ name: 'hub', staticDir: path.join(__dirname, 'public') });

  app.route('POST', '/ingest', async (req, res) => {
    const evt = await readJson(req);
    evt.seq = ++seq;
    events.push(evt);
    broadcast('evt', evt);
    sendJson(res, 200, { ok: true, seq: evt.seq });
  });

  app.route('GET', '/events', async (req, res) => {
    const sse = openSse(req, res);
    sse.send('backlog', { events });
    clients.add(sse);
    req.on('close', () => clients.delete(sse));
  });

  app.route('GET', '/api/events', async (req, res) => sendJson(res, 200, { events }));

  app.route('POST', '/api/run', async (req, res) => {
    const body = await readJson(req);
    // Fresh run: reset both agents and clear the log so each run reads clean.
    await fetch(`${URLS.buyer}/reset`, { method: 'POST' }).catch(() => {});
    await fetch(`${URLS.seller}/reset`, { method: 'POST' }).catch(() => {});
    events = [];
    seq = 0;
    broadcast('reset', {});
    const upstream = await fetch(`${URLS.buyer}/api/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    sendJson(res, upstream.status, await upstream.json());
  });

  app.route('POST', '/api/reset', async (req, res) => {
    await fetch(`${URLS.buyer}/reset`, { method: 'POST' }).catch(() => {});
    await fetch(`${URLS.seller}/reset`, { method: 'POST' }).catch(() => {});
    events = [];
    seq = 0;
    broadcast('reset', {});
    sendJson(res, 200, { ok: true });
  });

  app.route('GET', '/healthz', async (req, res) => sendJson(res, 200, { ok: true, events: events.length, clients: clients.size }));

  // Keep SSE connections alive through proxies.
  setInterval(() => {
    for (const client of clients) {
      try {
        client.raw.write(':ping\n\n');
      } catch {
        clients.delete(client);
      }
    }
  }, 15000).unref();

  const server = await app.listen(port);
  return { server };
}
