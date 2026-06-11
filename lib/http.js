// Minimal zero-dependency HTTP toolkit: exact-match router, JSON helpers,
// SSE, and a static file server. Built on node:http only.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export function sendJson(res, statusCode, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

export async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('Request body is not valid JSON');
    err.statusCode = 400;
    throw err;
  }
}

// Server-sent events: set headers, return a writer.
export function openSse(req, res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.write(':ok\n\n');
  const send = (event, data) => {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      return true;
    } catch {
      return false;
    }
  };
  return { send, raw: res };
}

async function serveStatic(res, staticDir, urlPath) {
  let rel = decodeURIComponent(urlPath);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.normalize(path.join(staticDir, rel));
  if (!filePath.startsWith(path.normalize(staticDir))) {
    sendJson(res, 403, { error: 'forbidden' });
    return;
  }
  try {
    const data = await readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: 'not found' });
  }
}

export function createApp({ name, staticDir } = {}) {
  const routes = new Map();
  const app = {
    name: name || 'app',
    route(method, pathname, handler) {
      routes.set(`${method} ${pathname}`, handler);
      return app;
    },
    listen(port, host = '127.0.0.1') {
      const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
        const handler = routes.get(`${req.method} ${url.pathname}`);
        try {
          if (handler) {
            await handler(req, res, url);
            // Handlers that streamed (SSE) keep the response open; only
            // backfill a response if nothing was written at all.
            if (!res.headersSent) sendJson(res, 204, {});
          } else if (staticDir && req.method === 'GET') {
            await serveStatic(res, staticDir, url.pathname);
          } else {
            sendJson(res, 404, { error: `no route for ${req.method} ${url.pathname}` });
          }
        } catch (err) {
          const code = err.statusCode || 500;
          if (!res.headersSent) {
            sendJson(res, code, { error: err.message || 'internal error' });
          } else {
            try { res.end(); } catch { /* already gone */ }
          }
          if (code >= 500) console.error(`[${app.name}]`, err);
        }
      });
      return new Promise((resolve, reject) => {
        server.on('error', reject);
        server.listen(port, host, () => resolve(server));
      });
    },
  };
  return app;
}
