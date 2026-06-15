// ───────────────────────────────────────────────────────────────────────────
// SPECTRUM REACH SALES AGENT — the seller side of the demo.
//
// An AdCP (Ad Context Protocol) sales agent fronting Spectrum Reach (the
// advertising sales business of Charter Communications — ILLUSTRATIVE
// SIMULATION; not real inventory, rates, or data).
//
// Discovery file (served from the publisher domain, no auth):
//   GET /.well-known/adagents.json   authorized agents + properties
//
// MCP-flavored JSON-RPC over HTTP POST at /mcp:
//   initialize            MCP handshake
//   tools/list            advertise the AdCP tasks this agent offers
//   tools/call            run a task: sync_accounts, get_products (brief +
//                         refine), get_signals, list_creative_formats,
//                         create_media_buy, sync_creatives,
//                         update_media_buy, get_media_buy_delivery
//   tasks/get             A2A-style polling for long-running task status
//
// Guaranteed inventory returns `status: "submitted"` and completes later via
// webhook push — the AdCP async task lifecycle.
//
// Internal systems orchestrated: account directory, product catalog, audience
// (first-party signals), ad server, creative review, and the order desk.
// ───────────────────────────────────────────────────────────────────────────

import { createApp, sendJson, readJson } from '../lib/http.js';
import { createBus } from '../lib/bus.js';
import { id, nowIso } from '../lib/ids.js';
import { ADCP_VERSION, BUYER_AUTH_TOKEN, WEBHOOK_SECRET, SIM, URLS } from '../lib/config.js';
import { PRODUCTS, FORMATS, findProduct, findFormat, matchProducts, toWireProduct, PUBLISHER } from './catalog.js';
import { matchSignals, findSignal, SIGNAL_PROVIDER } from './audiences.js';
import { buildAdagents } from './adagents.js';
import { createAdServer } from './adserver.js';
import { reviewCreative } from './creativeReview.js';

// Principals this sales agent recognizes (bearer token → principal). The
// account RELATIONSHIP (brand, agency, billing) is established/confirmed by
// sync_accounts; the token is the credential that carries it.
const ACCOUNTS = {
  [BUYER_AUTH_TOKEN]: {
    account_id: 'acct_voltaic_cycles',
    advertiser: 'Voltaic Cycles',
    advertiser_domain: 'voltaiccycles.example',
    agent: 'Janus Buyer Agent',
  },
};

export async function startSeller({ port }) {
  const bus = createBus({ actor: 'seller', hubUrl: URLS.hub });

  const state = {
    contextId: null,
    tasks: new Map(), // task_id → { status, result, message, created_at }
    creatives: new Map(), // creative_id → { creative, review, action }
    accounts: new Map(), // account_id → { brand, operator, billing } from sync_accounts
    deskTimers: new Set(),
    authAnnounced: false,
  };

  const adserver = createAdServer({
    bus,
    flightDays: SIM.flightDays,
    tickMs: SIM.tickMs,
    onBuyCompleted: () => {},
  });

  const env = (status, payload = {}, extra = {}) => ({
    adcp_version: ADCP_VERSION,
    context_id: state.contextId,
    task_id: extra.task_id || id('task'),
    status,
    message: extra.message || null,
    ...payload,
  });

  const thought = (phase, title, note) =>
    bus.emit({ lane: 'seller', phase, kind: 'thought', title, note });

  // ────────────────────────────────────────────────── AdCP task handlers ──

  const tools = {
    // Account onboarding (AdCP accounts protocol). Declares the brand, the
    // operating agency, and the billing relationship in one call — replacing
    // portal forms and weeks of sales-rep back-and-forth.
    sync_accounts(args, account) {
      const record = {
        account_id: account.account_id,
        brand: args.brand || args.account?.brand || null,
        operator: args.operator || null,
        billing: args.billing || null,
        status: 'active',
        authorized_protocols: ['media-buy', 'signals'],
        synced_at: nowIso(),
      };
      state.accounts.set(account.account_id, record);
      bus.emit({
        lane: 'seller',
        phase: 'onboarding',
        kind: 'state',
        title: 'Account directory: relationship established',
        note: `sync_accounts linked brand '${record.brand?.name || record.brand?.domain || '—'}' under operator '${record.operator?.name || '—'}'. Account ${record.account_id} is active for media-buy + signals.`,
        data: { panel: 'accounts', data: record },
      });
      return env('completed', record, { message: `Account ${record.account_id} active — onboarding complete in one call.` });
    },

    get_products(args, account) {
      const isRefine = args.buying_mode === 'refine' || (args.refine && args.refine.length);
      thought(
        'inventory',
        isRefine ? 'Refining proposal set' : 'Interpreting buyer brief',
        isRefine
          ? `Buyer layered ${args.refine.length} constraint(s) on the prior result set — narrowing without a fresh RFP.`
          : `Sales agent parses the natural-language brief against ${PRODUCTS.length} catalog products, applying structured filters (channels, budget).`,
      );
      const { matches, diagnostics } = matchProducts({ brief: args.brief, filters: args.filters || {}, refine: args.refine || [] });
      bus.emit({
        lane: 'seller',
        phase: 'inventory',
        kind: 'state',
        title: isRefine ? 'Catalog re-queried (refine)' : 'Catalog queried',
        note: `${matches.length} of ${PRODUCTS.length} products matched${isRefine ? ' after refine' : ''}; ${diagnostics.length} excluded by filters.`,
        data: {
          panel: 'catalog',
          data: {
            publisher: PUBLISHER.name,
            refine: isRefine ? args.refine : null,
            products: PRODUCTS.map((p) => ({
              product_id: p.product_id,
              name: p.name,
              channel: p.channel,
              delivery_type: p.delivery_type,
              price:
                p.pricing_options[0].is_fixed_price
                  ? `$${p.pricing_options[0].price.toFixed(2)} CPM fixed`
                  : `$${p.pricing_options[0].floor_price.toFixed(2)} floor / p50 $${p.pricing_options[0].price_guidance.p50.toFixed(2)}`,
              matched: matches.some((m) => m.product.product_id === p.product_id),
            })),
            diagnostics,
          },
        },
      });
      return env(
        'completed',
        {
          products: matches.map((m) => toWireProduct(m.product, m.relevance)),
          filter_diagnostics: diagnostics,
          ...(isRefine ? { refinement_applied: args.refine.map((r) => ({ instruction: typeof r === 'string' ? r : r.instruction, status: 'applied' })) } : {}),
        },
        { message: `Returning ${matches.length} products${isRefine ? ' after applying refinements' : ` relevant to the brief for ${account.advertiser}`}.` },
      );
    },

    // Audience discovery (AdCP signals protocol). The buyer describes the
    // audience in plain language; the sales agent returns matching first-party
    // Spectrum segments with a CPM uplift and household coverage.
    get_signals(args) {
      const metroCount = args.deliver_to?.geo_metros?.length || args.geo_metros?.length || 0;
      const signals = matchSignals(args.signal_spec || '', metroCount);
      bus.emit({
        lane: 'seller',
        phase: 'signals',
        kind: 'state',
        title: 'Audience platform: segments returned',
        note: `Matched ${signals.length} first-party Spectrum segments to "${(args.signal_spec || '').slice(0, 60)}…".`,
        data: { panel: 'signals', data: { provider: SIGNAL_PROVIDER.name, signal_spec: args.signal_spec, signals } },
      });
      return env('completed', { signals, data_provider: SIGNAL_PROVIDER.domain }, { message: `${signals.length} first-party audience segments available for this spec.` });
    },

    list_creative_formats() {
      thought('creatives', 'Serving format specs', 'Buyer asked for the creative format specs its assets must satisfy.');
      return env('completed', { formats: FORMATS }, { message: `${FORMATS.length} formats: CTV/streaming video, broadcast-ready linear, and companion display.` });
    },

    create_media_buy(args, account) {
      // ---- validation ----
      const errors = [];
      const packages = [];
      for (const [i, p] of (args.packages || []).entries()) {
        const product = findProduct(p.product_id);
        if (!product) {
          errors.push({ code: 'UNKNOWN_PRODUCT', message: `No product '${p.product_id}'`, field: `packages[${i}].product_id` });
          continue;
        }
        const pricing = product.pricing_options.find((o) => o.pricing_option_id === p.pricing_option_id);
        if (!pricing) {
          errors.push({ code: 'UNKNOWN_PRICING_OPTION', message: `Product ${p.product_id} has no pricing option '${p.pricing_option_id}'`, field: `packages[${i}].pricing_option_id` });
          continue;
        }
        const badFormats = (p.format_ids || []).filter((f) => !product.format_ids.includes(f));
        if (badFormats.length) {
          errors.push({ code: 'UNSUPPORTED_FEATURE', message: `Product does not support format(s) ${badFormats.join(', ')}`, field: `packages[${i}].format_ids`, suggestion: `Use: ${product.format_ids.join(', ')}` });
        }
        if (!pricing.is_fixed_price) {
          if (typeof p.bid_price !== 'number' || p.bid_price < pricing.floor_price) {
            errors.push({ code: 'BID_BELOW_FLOOR', message: `bid_price must be ≥ floor $${pricing.floor_price}`, field: `packages[${i}].bid_price` });
          }
        }
        if ((p.budget || 0) < product.min_spend) {
          errors.push({ code: 'BELOW_MIN_SPEND', message: `Budget $${p.budget} below product minimum $${product.min_spend}`, field: `packages[${i}].budget` });
        }
        packages.push({
          product_id: p.product_id,
          pricing_option_id: p.pricing_option_id,
          pricing,
          bid_price: p.bid_price,
          budget: p.budget,
          pacing: p.pacing,
          targeting_overlay: p.targeting_overlay,
          format_ids: p.format_ids,
          kind: findFormat(p.format_ids[0])?.type || 'display',
        });
      }
      // Flight length comes from the IO dates, like a real insertion order.
      const startMs = !args.start_time || args.start_time === 'asap' ? Date.now() : Date.parse(args.start_time);
      const endMs = Date.parse(args.end_time);
      if (!Number.isFinite(endMs) || endMs <= startMs) {
        errors.push({ code: 'INVALID_FLIGHT', message: 'end_time must be a valid ISO date after start_time', field: 'end_time' });
      }
      if (errors.length) return env('failed', { errors }, { message: 'create_media_buy rejected — fix the listed fields and retry.' });
      const flightDays = Math.min(60, Math.max(1, Math.round((endMs - startMs) / 86400000)));

      // ---- avails check against the ad server ----
      const avails = packages.map((p) => adserver.checkAvails(p, flightDays));
      bus.emit({
        lane: 'seller',
        phase: 'order',
        kind: 'state',
        title: 'Avails check',
        note: 'Sales agent asked the ad server whether the requested inventory is actually available before committing.',
        data: { panel: 'orderdesk', data: { stage: 'avails', avails } },
      });
      const blocked = avails.filter((a) => !a.ok);
      if (blocked.length) {
        return env('failed', { errors: blocked.map((b) => ({ code: 'INSUFFICIENT_AVAILS', message: `Only ${b.available_impressions.toLocaleString()} impressions available for ${b.product_id}` })) });
      }

      const spec = {
        account_id: account.account_id,
        brand: args.brand,
        po_number: args.po_number,
        flightDays,
        packages,
        webhook_url: args.webhook_url,
      };
      const requiresApproval = packages.some((p) => findProduct(p.product_id).delivery_type === 'guaranteed');

      if (!requiresApproval) {
        const buy = adserver.createMediaBuy(spec);
        return env('completed', buyPayload(buy), { message: 'Media buy created — upload creatives to activate.' });
      }

      // Guaranteed inventory ⇒ insertion-order approval. Return `submitted`,
      // finish asynchronously, notify the buyer's webhook.
      const taskId = id('task');
      const totalBudget = packages.reduce((s, p) => s + p.budget, 0);
      state.tasks.set(taskId, { status: 'submitted', result: null, message: 'Queued for sales-desk review', created_at: nowIso() });
      bus.emit({
        lane: 'seller',
        phase: 'approval',
        kind: 'state',
        title: 'Order desk: IO queued for approval',
        note: `Guaranteed inventory requires a human sign-off on the insertion order. Queued as ${taskId} (auto-approves in ~${Math.round(SIM.orderDeskReviewMs / 1000)}s in this demo).`,
        data: { panel: 'orderdesk', data: { stage: 'queued', task_id: taskId, po_number: args.po_number, total_budget: totalBudget, status: 'submitted' } },
      });

      const t1 = setTimeout(() => {
        const task = state.tasks.get(taskId);
        if (!task) return;
        task.status = 'working';
        task.message = 'Sales planner reviewing rates and availability';
        bus.emit({
          lane: 'seller',
          phase: 'approval',
          kind: 'state',
          title: 'Order desk: under review',
          note: 'A (simulated) sales planner is checking rate-card compliance and inventory holds.',
          data: { panel: 'orderdesk', data: { stage: 'reviewing', task_id: taskId, po_number: args.po_number, total_budget: totalBudget, status: 'working' } },
        });
      }, Math.round(SIM.orderDeskReviewMs * 0.35));

      const t2 = setTimeout(async () => {
        const task = state.tasks.get(taskId);
        if (!task) return;
        const buy = adserver.createMediaBuy(spec);
        task.status = 'completed';
        task.message = 'Insertion order approved';
        task.result = buyPayload(buy);
        bus.emit({
          lane: 'seller',
          phase: 'approval',
          kind: 'state',
          title: 'Order desk: IO approved ✔',
          note: `Order desk approved the insertion order. Media buy ${buy.media_buy_id} created in the ad server (pending creatives). Notifying buyer via webhook.`,
          data: { panel: 'orderdesk', data: { stage: 'approved', task_id: taskId, po_number: args.po_number, total_budget: totalBudget, status: 'completed', media_buy_id: buy.media_buy_id } },
        });
        await pushWebhook(spec.webhook_url, taskId, task);
      }, SIM.orderDeskReviewMs);
      state.deskTimers.add(t1).add(t2);

      return env(
        'submitted',
        {},
        {
          task_id: taskId,
          message: `Guaranteed inventory — insertion order pending sales approval. Track via tasks/get or wait for the webhook (≈${Math.round(SIM.orderDeskReviewMs / 1000)}s in this demo).`,
        },
      );
    },

    sync_creatives(args) {
      const results = [];
      for (const creative of args.creatives || []) {
        const existing = state.creatives.get(creative.creative_id);
        const review = reviewCreative(creative);
        const action = existing ? 'updated' : 'created';
        state.creatives.set(creative.creative_id, { creative, review, action });
        bus.emit({
          lane: 'seller',
          phase: 'creatives',
          kind: 'state',
          title: `Creative review: ${creative.creative_id} → ${review.status}`,
          note:
            review.status === 'approved'
              ? `'${creative.name}' passed all ${review.checks.length} policy checks.`
              : `'${creative.name}' rejected — ${review.rejection.code}: ${review.rejection.message}`,
          data: { panel: 'review', data: { creative_id: creative.creative_id, name: creative.name, format_id: creative.format_id, status: review.status, checks: review.checks, rejection: review.rejection } },
        });
        results.push({
          creative_id: creative.creative_id,
          name: creative.name,
          format_id: creative.format_id,
          action,
          status: review.status,
          ...(review.rejection ? { rejection: review.rejection } : {}),
        });
      }

      // Assign approved creatives to packages.
      const assigned = [];
      for (const a of args.assignments || []) {
        const stored = state.creatives.get(a.creative_id);
        if (stored?.review.status !== 'approved') continue;
        const buy = adserver.getBuy(a.media_buy_id);
        if (!buy) continue;
        adserver.assignCreative(a.media_buy_id, a.package_id, a.creative_id);
        assigned.push(a);
      }

      // Activate any media buy that now has creative coverage on every package.
      let mediaBuyStatus = null;
      const buyIds = new Set((args.assignments || []).map((a) => a.media_buy_id));
      for (const mbId of buyIds) {
        const buy = adserver.getBuy(mbId);
        if (!buy) continue;
        mediaBuyStatus = buy.status;
        if (buy.status === 'pending_creatives' && buy.packages.every((p) => p.creatives.length > 0)) {
          adserver.activate(mbId);
          mediaBuyStatus = buy.status;
          bus.emit({
            lane: 'seller',
            phase: 'delivery',
            kind: 'state',
            title: `Media buy ${mbId} ACTIVATED`,
            note: 'Every package now has an approved creative — the ad server flipped the buy to active and the flight clock started.',
            data: { panel: 'adserver', data: adserver.snapshot() },
          });
        }
      }

      const approvedCount = results.filter((r) => r.status === 'approved').length;
      const rejectedCount = results.filter((r) => r.status === 'rejected').length;
      return env(
        'completed',
        { creatives: results, assignments_processed: assigned, media_buy_status: mediaBuyStatus },
        { message: `${approvedCount} approved, ${rejectedCount} rejected.${rejectedCount ? ' See rejection details — fix and re-sync.' : ''}${mediaBuyStatus === 'active' ? ' Media buy is now ACTIVE.' : ''}` },
      );
    },

    update_media_buy(args) {
      const result = adserver.update(args.media_buy_id, args.packages || []);
      if (!result) return env('failed', { errors: [{ code: 'UNKNOWN_MEDIA_BUY', message: `No media buy '${args.media_buy_id}'` }] });
      const summary = result.applied
        .map((a) => {
          const deltas = [];
          if (a.before.bid_price !== a.after.bid_price) deltas.push(`bid $${a.before.bid_price} → $${a.after.bid_price}`);
          if (a.before.pacing !== a.after.pacing) deltas.push(`pacing ${a.before.pacing} → ${a.after.pacing}`);
          if (a.before.budget !== a.after.budget) deltas.push(`budget $${a.before.budget} → $${a.after.budget}`);
          if (a.before.paused !== a.after.paused) deltas.push(a.after.paused ? 'paused' : 'resumed');
          return `${a.package_id}: ${deltas.join(', ')}`;
        })
        .join(' | ');
      bus.emit({
        lane: 'seller',
        phase: 'optimization',
        kind: 'state',
        title: 'Ad server: line items updated',
        note: `Buyer optimization applied in the ad server — ${summary}. Takes effect next simulated day.`,
        data: { panel: 'adserver', data: adserver.snapshot() },
      });
      return env(
        'completed',
        { media_buy_id: args.media_buy_id, media_buy_status: result.buy.status, revision: result.buy.revision, packages_updated: result.applied },
        { message: `Update applied (revision ${result.buy.revision}). ${summary}` },
      );
    },

    get_media_buy_delivery(args) {
      const ids = args.media_buy_ids || [];
      const deliveries = ids.map((mbId) => adserver.report(mbId)).filter(Boolean);
      const agg = { impressions: 0, spend: 0, clicks: 0, completed_views: 0 };
      for (const d of deliveries) {
        agg.impressions += d.totals.impressions;
        agg.spend = Math.round((agg.spend + d.totals.spend) * 100) / 100;
        agg.clicks += d.totals.clicks;
        agg.completed_views += d.totals.completed_views;
      }
      bus.emit({
        lane: 'seller',
        phase: 'delivery',
        kind: 'state',
        title: 'Reporting: delivery snapshot served',
        note: `Reporting system aggregated ${deliveries.length} media buy(s): ${agg.impressions.toLocaleString()} impressions, $${agg.spend.toLocaleString()} spend to date.`,
        data: { panel: 'reporting', data: { aggregated_totals: agg, media_buy_count: deliveries.length, sim_day: adserver.snapshot().simDay, flight_days: SIM.flightDays } },
      });
      return env('completed', {
        currency: 'USD',
        aggregated_totals: { ...agg, media_buy_count: deliveries.length },
        media_buy_deliveries: deliveries,
      });
    },
  };

  function buyPayload(buy) {
    return {
      media_buy_id: buy.media_buy_id,
      media_buy_status: buy.status,
      confirmed_at: buy.confirmed_at,
      creative_deadline: new Date(Date.now() + 48 * 3600 * 1000).toISOString(),
      revision: buy.revision,
      packages: buy.packages.map((p) => ({
        package_id: p.package_id,
        product_id: p.product_id,
        format_ids: p.format_ids,
        budget: p.budget,
        bid_price: p.bid_price,
        pricing_option_id: p.pricing_option_id,
        ...(p.goal_impressions ? { committed_impressions: p.goal_impressions } : {}),
      })),
    };
  }

  async function pushWebhook(url, taskId, task) {
    if (!url) return;
    const body = {
      adcp_version: ADCP_VERSION,
      notification_type: 'task_status_changed',
      task_id: taskId,
      context_id: state.contextId,
      status: task.status,
      message: task.message,
      result: task.result,
    };
    bus.emit({
      lane: 'wire',
      phase: 'approval',
      kind: 'wire.webhook',
      direction: 'seller->buyer',
      taskName: 'task_status_changed (webhook)',
      ref: taskId,
      title: 'Webhook push: insertion order approved',
      note: 'The seller proactively notifies the buyer that the async create_media_buy task completed — no polling needed.',
      data: { webhook_url: url, body },
    });
    try {
      await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-adcp-webhook-secret': WEBHOOK_SECRET },
        body: JSON.stringify(body),
      });
    } catch {
      /* buyer offline — it will fall back to polling tasks/get */
    }
  }

  // ───────────────────────────────────────────── MCP / JSON-RPC plumbing ──

  const TOOL_DEFS = [
    { name: 'sync_accounts', description: 'Onboard/confirm the account relationship (brand, operating agency, billing) in one call. AdCP accounts protocol.' },
    { name: 'get_products', description: 'Discover inventory from a natural-language brief plus filters. Supports buying_mode "brief" and "refine" (layer constraints without a fresh RFP).' },
    { name: 'get_signals', description: 'Discover first-party Spectrum audience segments from a natural-language audience spec. AdCP signals protocol.' },
    { name: 'list_creative_formats', description: 'List creative format specs this publisher accepts (CTV video, linear spot, companion display).' },
    { name: 'create_media_buy', description: 'Submit an insertion order (packages, budgets, flight, DMA/daypart/signal targeting). Guaranteed inventory returns status=submitted and completes via webhook after sales approval.' },
    { name: 'sync_creatives', description: 'Upload creatives, run policy review, and assign approved creatives to packages.' },
    { name: 'update_media_buy', description: 'Mid-flight changes: bid, budget, pacing, pause/resume per package.' },
    { name: 'get_media_buy_delivery', description: 'Delivery metrics: impressions, spend, pacing, per-package and daily breakdowns.' },
  ].map((t) => ({ ...t, inputSchema: { type: 'object' } }));

  function authenticate(req) {
    const token = (req.headers['x-adcp-auth'] || '').replace(/^Bearer\s+/i, '');
    const account = ACCOUNTS[token];
    if (account && !state.authAnnounced) {
      state.authAnnounced = true;
      if (!state.contextId) state.contextId = id('ctx');
      bus.emit({
        lane: 'seller',
        phase: 'discovery',
        kind: 'state',
        title: 'Principal authenticated',
        note: `Token verified → principal '${account.agent}' buying on behalf of ${account.advertiser}. Context ${state.contextId} opened.`,
        data: { panel: 'auth', data: { ...account, token_masked: `…${token.slice(-6)}`, context_id: state.contextId } },
      });
    }
    return account;
  }

  const app = createApp({ name: 'seller' });

  // AdCP discovery file — the "robots.txt for advertising". Public, no auth:
  // a buyer fetches this from the publisher domain to learn which sales agents
  // are authorized and what properties exist, before connecting to /mcp.
  const serveAdagents = async (req, res) => {
    bus.emit({
      lane: 'seller',
      phase: 'discovery',
      kind: 'state',
      title: 'adagents.json served',
      note: 'Buyer fetched /.well-known/adagents.json from the publisher domain — discovering authorized agents and properties.',
      data: { panel: 'adagents', data: buildAdagents() },
    });
    sendJson(res, 200, buildAdagents());
  };
  app.route('GET', '/.well-known/adagents.json', serveAdagents);
  app.route('GET', '/adagents.json', serveAdagents);

  app.route('POST', '/mcp', async (req, res) => {
    const rpcBody = await readJson(req);
    const { id: rpcId, method, params } = rpcBody;
    const reply = (result) => sendJson(res, 200, { jsonrpc: '2.0', id: rpcId, result });
    const replyErr = (code, message) => sendJson(res, 200, { jsonrpc: '2.0', id: rpcId, error: { code, message } });

    if (method === 'initialize') {
      return reply({
        protocolVersion: '2025-06-18',
        serverInfo: { name: 'spectrum-reach-sales-agent', version: '1.0.0', publisher: PUBLISHER.name },
        capabilities: { tools: {}, protocols: ['media-buy', 'signals', 'accounts'] },
      });
    }
    if (method === 'tools/list') return reply({ tools: TOOL_DEFS });

    const account = authenticate(req);
    if (!account) return replyErr(-32001, 'Unauthorized: unknown or missing x-adcp-auth token');

    if (method === 'tasks/get') {
      const task = state.tasks.get(params?.task_id);
      if (!task) return replyErr(-32004, `Unknown task ${params?.task_id}`);
      return reply(env(task.status, task.result || {}, { task_id: params.task_id, message: task.message }));
    }
    if (method === 'tools/call') {
      const tool = tools[params?.name];
      if (!tool) return replyErr(-32601, `Unknown tool ${params?.name}`);
      const envelope = await tool(params.arguments || {}, account);
      return reply({
        content: [{ type: 'text', text: JSON.stringify(envelope) }],
        structuredContent: envelope,
        isError: envelope.status === 'failed',
      });
    }
    return replyErr(-32601, `Unknown method ${method}`);
  });

  app.route('POST', '/reset', async (req, res) => {
    for (const t of state.deskTimers) clearTimeout(t);
    state.deskTimers.clear();
    state.tasks.clear();
    state.creatives.clear();
    state.accounts.clear();
    state.contextId = null;
    state.authAnnounced = false;
    adserver.reset();
    sendJson(res, 200, { ok: true });
  });

  app.route('GET', '/healthz', async (req, res) => sendJson(res, 200, { ok: true, agent: 'spectrum-reach-sales-agent' }));

  const server = await app.listen(port);
  return { server, adserver };
}
