// Janus buyer agent host: exposes a small REST surface to kick off campaigns
// and the AdCP webhook receiver the seller pushes async task completions to.

import { createApp, sendJson, readJson } from '../lib/http.js';
import { createBus } from '../lib/bus.js';
import { URLS, WEBHOOK_SECRET } from '../lib/config.js';
import { runScenario, DEFAULT_INPUT } from './agent.js';
import { warmUpLlm } from './llm.js';

export async function startBuyer({ port }) {
  const bus = createBus({ actor: 'buyer', hubUrl: URLS.hub });
  warmUpLlm(); // load Gemma into RAM in the background so the first Run is fast

  const state = {
    running: false,
    ctl: null, // abort flag for the in-flight scenario
    webhookWaiters: new Map(), // task_id → resolve()
    webhookResults: new Map(), // task_id → notification (if it arrived before the wait)
  };

  function waitForWebhook(taskId, timeoutMs) {
    if (state.webhookResults.has(taskId)) {
      return Promise.resolve(state.webhookResults.get(taskId));
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        state.webhookWaiters.delete(taskId);
        resolve(null);
      }, timeoutMs);
      state.webhookWaiters.set(taskId, (notification) => {
        clearTimeout(timer);
        resolve(notification);
      });
    });
  }

  const app = createApp({ name: 'buyer' });

  // The AdCP push-notification endpoint registered in create_media_buy.
  app.route('POST', '/webhooks/adcp', async (req, res) => {
    const notification = await readJson(req);
    if (req.headers['x-adcp-webhook-secret'] !== WEBHOOK_SECRET) {
      bus.emit({
        lane: 'buyer', phase: 'approval', kind: 'thought',
        title: 'Webhook REJECTED — bad signature',
        note: 'A webhook arrived with an invalid secret; ignoring it.',
      });
      return sendJson(res, 401, { error: 'invalid webhook secret' });
    }
    const waiter = state.webhookWaiters.get(notification.task_id);
    if (waiter) {
      state.webhookWaiters.delete(notification.task_id);
      waiter(notification);
    } else {
      state.webhookResults.set(notification.task_id, notification);
    }
    sendJson(res, 200, { ok: true });
  });

  // Kick off the buyer agent. Responds immediately; progress streams via hub.
  app.route('POST', '/api/run', async (req, res) => {
    if (state.running) return sendJson(res, 409, { error: 'a scenario is already running — reset first' });
    const body = await readJson(req);
    const input = {
      ...DEFAULT_INPUT,
      ...(body.brief ? { brief: body.brief } : {}),
      ...(body.budget ? { budget: Number(body.budget) } : {}),
    };
    state.running = true;
    state.ctl = { aborted: false, recoveryNoted: false };
    const ctl = state.ctl;

    runScenario({ input, bus, waitForWebhook, ctl })
      .catch((err) => {
        if (!ctl.aborted) {
          console.error('[buyer] scenario failed:', err);
          bus.emit({
            lane: 'wire', phase: 'wrapup', kind: 'system',
            title: 'scenario.error',
            note: `Scenario aborted with an error: ${err.message}`,
            data: { error: err.message },
          });
        }
      })
      .finally(() => {
        if (state.ctl === ctl) state.running = false;
      });

    sendJson(res, 202, { ok: true, input });
  });

  app.route('POST', '/reset', async (req, res) => {
    if (state.ctl) state.ctl.aborted = true;
    state.running = false;
    state.webhookWaiters.clear();
    state.webhookResults.clear();
    sendJson(res, 200, { ok: true });
  });

  app.route('GET', '/healthz', async (req, res) =>
    sendJson(res, 200, { ok: true, agent: 'janus-buyer-agent', running: state.running }));

  const server = await app.listen(port);
  return { server };
}
