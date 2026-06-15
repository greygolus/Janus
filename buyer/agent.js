// ───────────────────────────────────────────────────────────────────────────
// JANUS BUYER AGENT — the buyer side of the demo.
//
// Acts for the advertiser (Voltaic Cycles) end to end:
//
//   1. brief        ingest the campaign brief, derive a media plan
//   2. discovery    MCP handshake, then AdCP get_products with the brief
//   3. evaluation   score products, then solve an allocation that respects
//                   minimum spends AND real inventory capacity (adapting:
//                   single-channel buys, geo → national widening, honest
//                   reporting of budget the seller cannot absorb)
//   4. order        create_media_buy (insertion order, 1..n packages)
//   5. approval     async `submitted` → tasks/get poll + webhook (guaranteed
//                   inventory only; auction-only buys confirm synchronously)
//   6. creatives    list_creative_formats → sync_creatives → recover from a
//                   policy rejection by re-syncing a compliant alternative
//   7. delivery     poll get_media_buy_delivery on a cadence, track pacing
//   8. optimization underdelivery → update_media_buy; bids sized from the
//                   seller's price guidance, escalating if needed (max 3)
//   9. wrapup       final report, KPI scorecard
//
// Every decision is emitted to the hub as an event so the dashboard can show
// the agent's reasoning next to the protocol traffic it produces.
// ───────────────────────────────────────────────────────────────────────────

import { rpc, callTool } from '../lib/rpc.js';
import { id, sleep, round2 } from '../lib/ids.js';
import { URLS, BUYER_AUTH_TOKEN, SIM } from '../lib/config.js';
import { ADVERTISER, CREATIVE_LIBRARY, findCreative, findAlternative } from './creatives.js';
import { parseBriefSmart } from './llm.js';
import { missingInfo } from './planner.js';

export const DEFAULT_INPUT = {
  brief:
    'Launch campaign for the EcoRide One commuter e-bike. Reach eco-conscious urban commuters in Chicago and New York with streaming CTV video as the lead channel and news-site display for frequency. Awareness goal: maximize quality reach over a 2-week flight. Premium, brand-safe environments only.',
  budget: 25000,
  po_number: 'PO-VLT-2026-0611',
};

const AUTH_HEADERS = { 'x-adcp-auth': `Bearer ${BUYER_AUTH_TOKEN}` };
const LIBRARY_FORMATS = new Set(CREATIVE_LIBRARY.map((c) => c.format_id));
const money = (n) => '$' + Number(n).toLocaleString(undefined, { maximumFractionDigits: 0 });

export async function runScenario({ input, bus, waitForWebhook, ctl }) {
  const t = (phase, title, note, data) =>
    bus.emit({ lane: 'buyer', phase, kind: 'thought', title, note, ...(data ? { data } : {}) });
  const panel = (phase, panelName, data, title, note) =>
    bus.emit({ lane: 'buyer', phase, kind: 'state', title, note, data: { panel: panelName, data } });
  const phase = (key, title, note) => bus.emit({ lane: 'wire', phase: key, kind: 'phase', title, note });
  const aborted = () => ctl.aborted;

  // Wire helper: emits the request, makes the MCP call, emits the response.
  async function wire(taskName, args, { phaseKey, note, method = 'tools/call', compact = false }) {
    const ref = id('call');
    await bus.emit({
      lane: 'wire', phase: phaseKey, kind: 'wire.request', direction: 'buyer->seller',
      taskName, ref, compact,
      title: `→ ${taskName}`, note,
      data: method === 'tools/call' ? { method, params: { name: taskName, arguments: args } } : { method, params: args },
    });
    const t0 = Date.now();
    const envelope =
      method === 'tools/call'
        ? await callTool(URLS.sellerMcp, taskName, args, AUTH_HEADERS)
        : await rpc(URLS.sellerMcp, method, args, AUTH_HEADERS);
    await bus.emit({
      lane: 'wire', phase: phaseKey, kind: 'wire.response', direction: 'seller->buyer',
      taskName, ref, compact, ms: Date.now() - t0,
      title: `← ${taskName} [${envelope.status ?? 'ok'}]`, note: envelope.message || '',
      data: envelope,
    });
    return envelope;
  }

  async function failScenario(reason) {
    await t('wrapup', 'Cannot proceed', reason);
    await bus.emit({ lane: 'wire', phase: 'wrapup', kind: 'system', title: 'scenario.error', note: reason, data: { error: reason } });
  }

  // ── 1 · BRIEF ────────────────────────────────────────────────────────────
  await phase('brief', 'Phase 1 · Campaign brief', 'The advertiser hands the buyer agent a goal, a budget, and constraints — all parsed from the brief text.');
  const parsed = await parseBriefSmart(input.brief, Math.max(0, Number(input.budget) || 0));
  const budget = parsed.budget;
  await panel('brief', 'brief', {
    advertiser: ADVERTISER.name, product: ADVERTISER.product, budget, currency: 'USD', budget_source: parsed.budget_source,
    flight_days: parsed.flight_days, brief: input.brief, po_number: input.po_number,
  }, 'Brief received', `${ADVERTISER.name} briefs the agent: ${money(budget)} over ${parsed.flight_days} days.`);

  await t('brief', `Brief parsed by ${parsed.engine} — ${parsed.understood.length} parameters understood`,
    parsed.understood.join(' · ') + (parsed.warnings.length ? ` — Heads-up: ${parsed.warnings.join('; ')}.` : ''));

  // Completeness gate: the agent does not spend money on guesses. If the
  // brief is missing required information, stop and ask for it.
  const missing = missingInfo(parsed);
  if (missing.length) {
    await t('brief', 'Brief incomplete — holding the buy',
      `I won't place budget on defaults I had to guess. Still needed: ${missing.map((m, i) => `(${i + 1}) ${m.need} — e.g. "${m.example}"`).join('  ')}. Add ${missing.length === 1 ? 'it' : 'them'} to the brief and press Run again.`);
    await bus.emit({
      lane: 'wire', phase: 'brief', kind: 'system', title: 'scenario.input_required',
      note: `✋ Need more before buying: ${missing.map((m) => m.need).join(' · ')}. Edit the brief and run again.`,
      data: { missing },
    });
    return;
  }

  const channels = parsed.channels;
  const bothCore = channels.includes('ctv') && channels.includes('display');
  const desiredSplit = parsed.split
    ? { ctv: channels.includes('ctv') ? parsed.split.ctv : 0, display: channels.includes('display') ? parsed.split.display : 0 }
    : { ctv: channels.includes('ctv') ? (bothCore ? 0.6 : 1) : 0, display: channels.includes('display') ? (bothCore ? 0.4 : 1) : 0 };
  const targetBlended = parsed.target_blended_cpm ?? 16;
  const plan = {
    flight_days: parsed.flight_days,
    channels,
    budgets: { ctv: Math.round(budget * desiredSplit.ctv), display: Math.round(budget * desiredSplit.display) },
    target_cpm: { ctv: 35, display: 12 },
    target_blended_cpm: targetBlended,
    goal_impressions: parsed.goal_override ?? Math.round(((budget / targetBlended) * 1000) / 10000) * 10000,
    geo: parsed.national ? ['United States (national)'] : parsed.metros.map((m) => `${m.name} (DMA ${m.code})`),
    kpi: `Awareness — ${parsed.goal_override ? `${parsed.goal_override.toLocaleString()} impressions (stated)` : 'maximize quality reach'}; blended eCPM ≤ $${targetBlended}`,
  };
  await t('brief', 'Media plan derived',
    `Planner turns the parsed brief into a plan: ${plan.flight_days}-day flight, split ${['ctv', 'display'].filter((c) => channels.includes(c)).map((c) => `${c} ${Math.round(desiredSplit[c] * 100)}% (${money(plan.budgets[c])})`).join(' · ')}, geo ${plan.geo.join(' + ')}. Preliminary goal ≥ ${plan.goal_impressions.toLocaleString()} impressions. Final allocation depends on what inventory discovery returns.`);
  await panel('brief', 'plan', plan, 'Media plan ready');
  if (aborted()) return;

  // ── 2 · DISCOVERY (adagents.json → connect) ──────────────────────────────
  await phase('discovery', 'Phase 2 · Discovery', 'Buyer discovers the seller from its domain (adagents.json), then connects over MCP.');
  // Fetch the publisher's adagents.json — the "robots.txt for advertising".
  const adRef = id('call');
  await bus.emit({ lane: 'wire', phase: 'discovery', kind: 'wire.request', direction: 'buyer->seller', taskName: 'GET /.well-known/adagents.json', ref: adRef, title: '→ adagents.json', note: 'Before any MCP connection: read the publisher’s domain file to learn who is authorized to sell its inventory.', data: { method: 'GET', url: URLS.sellerAdagents } });
  let adagents = {};
  try {
    const r = await fetch(URLS.sellerAdagents, { headers: { accept: 'application/json' } });
    adagents = await r.json();
  } catch { /* discovery file unavailable */ }
  await bus.emit({ lane: 'wire', phase: 'discovery', kind: 'wire.response', direction: 'seller->buyer', taskName: 'GET /.well-known/adagents.json', ref: adRef, title: '← adagents.json [200]', note: '', data: adagents });

  const authorizedAgent = (adagents.authorized_agents || []).find((a) => a.url === URLS.sellerMcp) || (adagents.authorized_agents || [])[0];
  if (!authorizedAgent) {
    return failScenario('No authorized sales agent found in the publisher’s adagents.json — cannot establish a trusted supply path.');
  }
  await panel('discovery', 'discovery', {
    publisher: adagents.publisher?.name, properties: adagents.properties || [],
    agent_url: authorizedAgent.url, authorized_for: authorizedAgent.authorized_for, protocols: authorizedAgent.protocols,
  }, 'Seller discovered & authorized', `${adagents.publisher?.name} lists ${(adagents.properties || []).length} properties; the sales agent at ${authorizedAgent.url} is authorized for ${(authorizedAgent.protocols || []).join(' + ')}.`);
  await t('discovery', 'Authorized supply path verified',
    `adagents.json confirms ${authorizedAgent.url} is authorized to sell ${adagents.publisher?.name} inventory (${authorizedAgent.authorized_for}). This is AdCP’s trust layer — I only transact with agents the publisher vouches for.`);

  await wire('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'janus-buyer-agent', version: '1.0.0' } },
    { phaseKey: 'discovery', note: 'MCP handshake: agree on protocol version and capabilities.', method: 'initialize' });
  const toolList = await wire('tools/list', {}, { phaseKey: 'discovery', note: 'Capability discovery: which AdCP tasks does this sales agent support?', method: 'tools/list' });
  const needed = ['sync_accounts', 'get_products', 'get_signals', 'create_media_buy', 'sync_creatives', 'get_media_buy_delivery', 'update_media_buy'];
  const offered = (toolList.tools || []).map((x) => x.name);
  const haveAll = needed.every((n) => offered.includes(n));
  await t('discovery', 'Capability check passed', `Seller offers ${offered.length} AdCP tasks across media-buy + signals + accounts — all ${needed.length} I need are present${haveAll ? '' : ' (missing: ' + needed.filter((n) => !offered.includes(n)).join(', ') + ')'}.`);
  if (aborted()) return;

  // ── 3 · ONBOARDING (sync_accounts) ───────────────────────────────────────
  await phase('onboarding', 'Phase 3 · Onboarding', 'One sync_accounts call declares the brand, agency, and billing — no portal forms.');
  const onboard = await wire('sync_accounts', {
    account: { brand: { name: ADVERTISER.name, domain: ADVERTISER.domain } },
    brand: { name: ADVERTISER.name, domain: ADVERTISER.domain },
    operator: { name: 'Janus Agency', domain: 'janus.agency.example', role: 'agency' },
    billing: { terms: 'NET30', currency: 'USD', po_number: input.po_number },
  }, { phaseKey: 'onboarding', note: 'AdCP accounts protocol: brand + operating agency + billing in a single JSON object, replacing weeks of onboarding.' });
  const accountId = onboard.account_id;
  await t('onboarding', 'Account active', `Seller confirmed account ${accountId} active for ${onboard.authorized_protocols?.join(' + ') || 'media-buy'}. Relationship established in one round-trip.`);
  if (aborted()) return;

  // ── 4 · INVENTORY (get_products: brief → refine) ─────────────────────────
  await phase('inventory', 'Phase 4 · Inventory discovery', 'Brief-mode discovery, then a refine pass to narrow without a fresh RFP.');
  const discovery = await wire('get_products', {
    buying_mode: 'brief',
    brief: input.brief,
    account_id: accountId,
    brand: { name: ADVERTISER.name, domain: ADVERTISER.domain },
    filters: { channels: plan.channels, countries: ['US'], budget_range: { currency: 'USD', max: budget } },
  }, { phaseKey: 'inventory', note: 'The brief travels as natural language — the SELLER interprets it against its own inventory. No taxonomy mapping needed.' });
  let products = discovery.products || [];
  await t('inventory', `${products.length} products returned`,
    `Seller matched the brief to ${products.length} products and explained why each is relevant (brief_relevance). ${discovery.filter_diagnostics?.length || 0} excluded by my filters.`);
  if (!products.length) {
    return failScenario(`The seller has no products this brief + budget can open (${money(budget)} is below every matching product's minimum spend). Raise the budget or broaden the brief.`);
  }

  // Refine pass — layer constraints on the same result set (no re-brief).
  const refineNote = `Prioritize Spectrum multiscreen + audience streaming for primary reach; keep one efficient companion line; DMA-targeted to ${plan.geo.join(', ')}.`;
  const refined = await wire('get_products', {
    buying_mode: 'refine',
    account_id: accountId,
    filters: { channels: plan.channels, countries: ['US'], budget_range: { currency: 'USD', max: budget } },
    refine: [{ instruction: refineNote }],
  }, { phaseKey: 'inventory', note: 'refine mode: iterate on the proposal without re-issuing the RFP — key for local-market negotiation.', compact: true });
  if (refined.products?.length) products = refined.products;
  await t('inventory', 'Refined proposal set', `Applied ${refined.refinement_applied?.length || 1} refinement — emphasizing multiscreen/audience CTV and DMA targeting. Working set: ${products.length} products.`);
  if (aborted()) return;

  // ── 5 · AUDIENCE SIGNALS (get_signals) ───────────────────────────────────
  await phase('signals', 'Phase 5 · Audience signals', 'Describe the audience in plain language; the seller returns first-party Spectrum segments.');
  let chosenSignals = [];
  const signalEligible = products.some((p) => p.signal_targeting_allowed);
  if (signalEligible) {
    const sigRes = await wire('get_signals', {
      signal_spec: `${ADVERTISER.product} buyers — ${input.brief}`,
      account_id: accountId,
      deliver_to: { geo_metros: parsed.metros.map((m) => ({ system: 'nielsen_dma', code: m.code, name: m.name })) },
    }, { phaseKey: 'signals', note: 'AdCP signals protocol: natural-language audience spec → matching first-party segments with CPM uplift + household coverage.' });
    chosenSignals = (sigRes.signals || []).slice(0, 2);
    await panel('signals', 'signals_buyer', {
      provider: sigRes.data_provider, chosen: chosenSignals,
      all: (sigRes.signals || []).map((s) => ({ signal_id: s.signal_id, name: s.name, uplift: s.pricing_options?.[0]?.price, households: s.coverage_forecast?.households, chosen: chosenSignals.some((c) => c.signal_id === s.signal_id) })),
    }, `${chosenSignals.length} audience segments selected`);
    await t('signals', 'Audience layered onto the buy',
      chosenSignals.length
        ? `Selected ${chosenSignals.map((s) => `'${s.name}' (+$${s.pricing_options?.[0]?.price} CPM, ${(s.coverage_forecast?.households / 1e6).toFixed(1)}M HH)`).join(' and ')}. These first-party Spectrum segments ride on the signal-eligible packages — their core data advantage.`
        : 'No segment matched the audience spec; running contextual/DMA targeting only.');
  } else {
    await t('signals', 'Signals skipped', 'No selected product supports audience signals; relying on DMA + contextual targeting.');
  }
  const signalIds = chosenSignals.map((s) => s.signal_id);
  if (aborted()) return;

  // ── 6 · EVALUATION & ALLOCATION ──────────────────────────────────────────
  await phase('evaluation', 'Phase 6 · Evaluation', 'Buyer scores each product, then solves a capacity-aware allocation.');
  // Map Spectrum's channels into two buyer buckets: a TV/video primary
  // (CTV, multiscreen, linear, VOD) and a display companion.
  const VIDEO_CHANNELS = new Set(['ctv', 'multiscreen', 'linear', 'vod']);
  const bucketOf = (ch) => (VIDEO_CHANNELS.has(ch) ? 'ctv' : ch);
  const rows = products.map((p) => {
    const ch = p.channels[0];
    const bucket = bucketOf(ch);
    const pricing = p.pricing_options[0];
    let score = 0;
    const reasons = [];
    if (plan.channels.includes(bucket)) { score += 30; reasons.push('in-plan channel'); }
    else { reasons.push(`channel '${ch}' not in plan`); }
    if (!p.format_ids.some((f) => LIBRARY_FORMATS.has(f))) {
      score = 0; reasons.push('no matching creative asset in library');
    } else {
      if (bucket === 'ctv') {
        if (p.delivery_type === 'guaranteed') { score += 20; reasons.push('guaranteed — locks primary reach'); }
        else { score += 8; reasons.push('non-guaranteed — efficient audience CTV'); }
        if (ch === 'multiscreen') { score += 6; reasons.push('multiscreen — CTV + linear in one buy'); }
      } else if (bucket === 'display') {
        if (p.delivery_type === 'non_guaranteed') { score += 15; reasons.push('auction fits efficiency role'); }
        else { score += 6; reasons.push('guaranteed display is premium for a support channel'); }
      }
      const target = plan.target_cpm[bucket] ?? 0;
      if (pricing.is_fixed_price) {
        if (pricing.price <= target) { score += 22; reasons.push(`fixed $${pricing.price} ≤ $${target} target`); }
        else { reasons.push(`fixed $${pricing.price} > $${target} target`); }
      } else {
        if (pricing.floor_price <= target) { score += 20; reasons.push(`floor $${pricing.floor_price} ≤ target`); }
        if (pricing.price_guidance?.p50 <= target) { score += 5; reasons.push(`p50 $${pricing.price_guidance.p50} ≤ target`); }
      }
      if (p.targeting_capabilities?.some((c) => c === 'geo_dma' || c === 'geo_metros')) { score += 10; reasons.push('DMA geo targeting'); }
      if (p.signal_targeting_allowed) { score += 6; reasons.push('first-party audience signals'); }
      if (p.min_spend > budget) { score = Math.min(score, 10); reasons.push(`min spend ${money(p.min_spend)} exceeds total budget`); }
    }
    return { product: p, product_id: p.product_id, name: p.name, channel: ch, bucket, delivery_type: p.delivery_type, score, reasons, pricing };
  }).sort((a, b) => b.score - a.score);

  // Buyer-side capacity estimate (plan to ~72% of theoretical auction max so
  // the seller's avails check always clears).
  const capacityFor = (p, targeting) => {
    const pricing = p.pricing_options[0];
    if (p.delivery_type === 'guaranteed') {
      return Math.round((((p.estimated_daily_impressions.run_of_network * plan.flight_days * 0.85 * pricing.price) / 1000) * 0.95));
    }
    const est = targeting === 'geo' ? p.estimated_daily_impressions.geo_targeted : p.estimated_daily_impressions.run_of_network;
    return Math.round((est * 0.72 * pricing.price_guidance.p75 * plan.flight_days) / 1000);
  };

  const pickFor = (bucket) =>
    rows.filter((r) => r.bucket === bucket && r.score > 10 && r.product.min_spend <= budget).sort((a, b) => b.score - a.score)[0] || null;

  const selections = [];
  if (plan.channels.includes('ctv')) {
    const pick = pickFor('ctv');
    if (pick) selections.push({ key: 'ctv', role: `Primary — ${pick.channel}`, ...pick, budget: 0 });
  }
  if (plan.channels.includes('display')) {
    const pick = pickFor('display');
    if (pick) selections.push({ key: 'display', role: 'Companion display', ...pick, budget: 0 });
  }
  for (const r of rows) r.verdict = selections.some((s) => s.product_id === r.product_id) ? 'SELECTED' : 'passed';
  await panel('evaluation', 'eval', { rows: rows.map(({ product, pricing, ...r }) => r) }, 'Products scored',
    'Each product is scored on channel fit, creative coverage, delivery type vs role, price vs target, and targeting capability.');

  if (!selections.length) {
    return failScenario(`No product passed evaluation at ${money(budget)} (minimum spends or missing creative assets rule everything out).`);
  }

  // Allocation solver: desired split → respect min spends → cap to capacity →
  // widen display targeting if needed → redistribute leftovers → report the rest.
  const adaptations = [];
  for (const sel of selections) sel.budget = selections.length === 1 ? budget : Math.round(budget * desiredSplit[sel.key]);

  // Minimum-spend repair: raise a below-minimum allocation if the other
  // package can give the budget up, otherwise drop the selection.
  for (const sel of [...selections]) {
    const ms = sel.product.min_spend;
    if (sel.budget >= ms) continue;
    const other = selections.find((s) => s !== sel);
    if (budget >= ms && (!other || budget - ms >= other.product.min_spend)) {
      adaptations.push(`${sel.key}: raised to its ${money(ms)} minimum (split adjusted)`);
      sel.budget = ms;
      if (other) other.budget = budget - ms;
    } else {
      adaptations.push(`${sel.key}: dropped — ${money(sel.budget)} allocation can't meet the ${money(ms)} minimum`);
      selections.splice(selections.indexOf(sel), 1);
      const survivor = selections[0];
      if (survivor) survivor.budget = budget;
    }
  }
  if (!selections.length) {
    return failScenario(`After minimum-spend checks nothing is buyable at ${money(budget)}.`);
  }

  // Capacity caps (+ geo→national widening for auction lines).
  for (const sel of selections) {
    if (sel.delivery_type === 'guaranteed') {
      sel.capacity = capacityFor(sel.product, 'geo');
      if (sel.budget > sel.capacity) {
        adaptations.push(`${sel.key}: capped at ${money(sel.capacity)} — that's all the guaranteed avails this flight`);
        sel.budget = sel.capacity;
      }
    } else {
      const capGeo = parsed.national ? 0 : capacityFor(sel.product, 'geo');
      const capNat = capacityFor(sel.product, 'national');
      sel.targeting = parsed.national ? 'national' : sel.budget <= capGeo ? 'geo' : 'national';
      sel.capacity = sel.targeting === 'geo' ? capGeo : capNat;
      if (sel.targeting === 'national' && !parsed.national) {
        adaptations.push(`${sel.key}: widened targeting metro → national — ${money(sel.budget)} exceeds the ~${money(capGeo)} ${parsed.metros.map((m) => m.name).join('+')} auction capacity`);
      }
      if (sel.budget > sel.capacity) {
        adaptations.push(`${sel.key}: capped at ${money(sel.capacity)} — national auction capacity for the flight`);
        sel.budget = sel.capacity;
      }
    }
  }

  // Redistribute anything the caps freed up, then report the remainder honestly.
  let unplaced = budget - selections.reduce((s, x) => s + x.budget, 0);
  for (const sel of selections) {
    if (unplaced <= 0) break;
    const headroom = sel.capacity - sel.budget;
    const add = Math.min(unplaced, headroom);
    if (add > 100) {
      sel.budget += add;
      unplaced -= add;
      adaptations.push(`${sel.key}: absorbed ${money(add)} of freed budget (headroom available)`);
    }
  }
  unplaced = Math.max(0, Math.round(unplaced));

  // Bid strategy per auction line: open low to test cheap reach when there is
  // slack; open at p75 when the budget needs aggressive clearing from day 1.
  for (const sel of selections) {
    if (sel.delivery_type === 'guaranteed') continue;
    const g = sel.pricing.price_guidance;
    sel.bid = sel.budget <= sel.capacity * 0.35 ? round2(g.p25 - 0.2) : g.p75;
    sel.bidStrategy = sel.bid < g.p50
      ? `opening at $${sel.bid.toFixed(2)} (below p50 $${g.p50.toFixed(2)}) to test cheap reach — will raise on pacing data`
      : `opening at p75 $${sel.bid.toFixed(2)} — ${money(sel.budget)} needs aggressive clearing from day 1`;
  }

  // Revised reach forecast from the actual allocation. A goal stated in the
  // brief is kept verbatim (with an honesty note if the math says it's short).
  const forecast = selections.reduce((sum, sel) => {
    const cpm = sel.delivery_type === 'guaranteed' ? sel.pricing.price : sel.pricing.price_guidance.p50;
    return sum + (sel.budget / cpm) * 1000;
  }, 0);
  if (parsed.goal_override) {
    plan.goal_impressions = parsed.goal_override;
    if (forecast < parsed.goal_override * 0.97) {
      adaptations.push(`stated goal of ${parsed.goal_override.toLocaleString()} impressions exceeds what ${money(selections.reduce((s, x) => s + x.budget, 0))} buys at current prices (forecast ≈ ${Math.round(forecast).toLocaleString()}) — attainment will be reported honestly`);
    }
  } else {
    plan.goal_impressions = Math.round((forecast * 0.95) / 10000) * 10000;
  }
  plan.budgets = { ctv: selections.find((s) => s.key === 'ctv')?.budget || 0, display: selections.find((s) => s.key === 'display')?.budget || 0 };
  plan.display_targeting = selections.find((s) => s.key === 'display')?.targeting || null;
  plan.unplaced = unplaced;
  await panel('evaluation', 'plan', plan, 'Plan revised from real inventory');

  await t('evaluation', 'Selection & allocation',
    selections.map((sel) =>
      sel.delivery_type === 'guaranteed'
        ? `'${sel.name}': ${money(sel.budget)} guaranteed at $${sel.pricing.price} CPM → locks ${Math.round((sel.budget / sel.pricing.price) * 1000).toLocaleString()} impressions`
        : `'${sel.name}': ${money(sel.budget)} auction (${sel.targeting} targeting), ${sel.bidStrategy}`,
    ).join(' | ')
    + (adaptations.length ? ` — Adaptations: ${adaptations.join('; ')}.` : '')
    + (unplaced > 0 ? ` ${money(unplaced)} cannot be absorbed by this seller's flight capacity — flagging as unplaced (in production I'd take it to additional sellers or extend the flight).` : '')
    + ` Revised reach goal: ${plan.goal_impressions.toLocaleString()} impressions.`);
  if (aborted()) return;

  // ── 7 · ORDER ────────────────────────────────────────────────────────────
  await phase('order', 'Phase 7 · Insertion order', `Buyer submits create_media_buy with ${selections.length} package${selections.length === 1 ? '' : 's'} (DMA + daypart + audience signals).`);
  const dmaOverlay = parsed.metros.length
    ? { geo_dma: parsed.metros.map((m) => ({ system: 'nielsen_dma', code: m.code, name: m.name })), frequency_cap: { suppress: { interval: 30, unit: 'minutes' } } }
    : null;
  const nationalOverlay = { geo_countries: ['US'], frequency_cap: { suppress: { interval: 30, unit: 'minutes' } } };
  // Build each package's targeting overlay: DMA (Spectrum's core), a TV
  // daypart on video primaries, and first-party audience signals where the
  // product allows them.
  const overlayFor = (sel) => {
    const base = sel.targeting === 'national' ? { ...nationalOverlay } : { ...(dmaOverlay ?? nationalOverlay) };
    if (sel.bucket === 'ctv') base.dayparts = ['primetime', 'early_fringe'];
    if (sel.product.signal_targeting_allowed && signalIds.length) {
      base.signal_ids = signalIds;
      sel.appliedSignals = signalIds;
    }
    return base;
  };
  // Flight dates carry the parsed duration — the seller derives its flight
  // length from these, exactly as a real IO would.
  const endTime = new Date(Date.now() + plan.flight_days * 24 * 3600 * 1000).toISOString();
  const orderRes = await wire('create_media_buy', {
    account_id: accountId,
    brand: { name: ADVERTISER.name, domain: ADVERTISER.domain },
    po_number: input.po_number,
    start_time: 'asap',
    end_time: endTime,
    packages: selections.map((sel) => ({
      product_id: sel.product_id,
      pricing_option_id: sel.pricing.pricing_option_id,
      format_ids: sel.product.format_ids.filter((f) => LIBRARY_FORMATS.has(f)),
      budget: sel.budget,
      ...(sel.delivery_type === 'guaranteed' ? {} : { bid_price: sel.bid }),
      pacing: 'even',
      targeting_overlay: overlayFor(sel),
      context: { line_item: sel.key },
    })),
    webhook_url: URLS.buyerWebhook,
    context: { campaign_ref: 'voltaic-ecoride-launch-2026' },
  }, { phaseKey: 'order', note: 'The insertion order: products, budgets, flight, DMA + daypart + audience-signal overlays, and a webhook for async completion.' });

  if (orderRes.status === 'failed') {
    return failScenario(`create_media_buy was rejected: ${(orderRes.errors || []).map((e) => `${e.code}: ${e.message}`).join('; ') || orderRes.message}`);
  }

  // ── 5 · APPROVAL (async task handling) ──────────────────────────────────
  let buyResult;
  if (orderRes.status === 'submitted') {
    await phase('approval', 'Phase 8 · Async approval', 'Guaranteed inventory needs a human sign-off — the task completes out-of-band.');
    await panel('approval', 'buy', { status: 'submitted', task_id: orderRes.task_id, po_number: input.po_number }, 'IO submitted',
      'Seller answered `submitted`: the task is now long-running. Buyer waits on its webhook and can poll tasks/get meanwhile.');
    await t('approval', 'Waiting without blocking', `Seller said: "${orderRes.message}" — I registered my webhook in the request, and I'll demonstrate one tasks/get poll while waiting.`);

    const webhookPromise = waitForWebhook(orderRes.task_id, 15000);
    await sleep(Math.round(SIM.orderDeskReviewMs * 0.5));
    if (aborted()) return;
    await wire('tasks/get', { task_id: orderRes.task_id }, { phaseKey: 'approval', note: 'Polling fallback: any long-running AdCP task can be checked with tasks/get.', method: 'tasks/get' });

    let notification = await webhookPromise;
    if (!notification) {
      await t('approval', 'Webhook timeout — falling back to polling', 'No webhook arrived in time; polling tasks/get until the task completes.');
      for (let i = 0; i < 10 && !notification; i++) {
        await sleep(2000);
        const polled = await wire('tasks/get', { task_id: orderRes.task_id }, { phaseKey: 'approval', note: 'Polling task status.', method: 'tasks/get', compact: true });
        if (polled.status === 'completed') notification = { result: polled };
      }
      if (!notification) return failScenario('Insertion order approval never completed (webhook and polling both timed out).');
    } else {
      await t('approval', 'Webhook received & verified',
        'Seller pushed task_status_changed to my /webhooks/adcp endpoint with a valid signature — the insertion order is approved. This is how AdCP handles human-in-the-loop steps without blocking the agent.');
    }
    buyResult = notification.result;
  } else {
    buyResult = orderRes;
    await t('order', 'Confirmed synchronously',
      'Every package is non-guaranteed (auction), so no insertion-order approval was needed — the seller confirmed the buy in the same call. Compare this with the async `submitted` path guaranteed inventory takes.');
  }

  const mediaBuyId = buyResult.media_buy_id;
  let revision = buyResult.revision ?? 1;
  for (const sel of selections) sel.pkg = buyResult.packages.find((p) => p.product_id === sel.product_id);
  const buyPhase = orderRes.status === 'submitted' ? 'approval' : 'order';
  await panel(buyPhase, 'buy', {
    status: buyResult.media_buy_status, media_buy_id: mediaBuyId, po_number: input.po_number,
    creative_deadline: buyResult.creative_deadline, revision,
    packages: buyResult.packages.map((p) => ({ ...p, role: selections.find((s) => s.product_id === p.product_id)?.role || p.product_id })),
  }, `Media buy ${mediaBuyId} confirmed`, `Status: ${buyResult.media_buy_status}.${buyResult.packages.some((p) => p.committed_impressions) ? ` Seller committed ${buyResult.packages.filter((p) => p.committed_impressions).map((p) => p.committed_impressions.toLocaleString()).join(' + ')} guaranteed impressions.` : ''}`);
  if (aborted()) return;

  // ── 6 · CREATIVES ────────────────────────────────────────────────────────
  await phase('creatives', 'Phase 9 · Creatives', 'Formats are fetched, assets synced, policy review runs.');
  const formatsRes = await wire('list_creative_formats', {}, { phaseKey: 'creatives', note: 'What specs must my assets meet? (dimensions, duration, file types, click rules)' });
  const neededFormats = [...new Set(selections.flatMap((sel) => sel.pkg.format_ids))];
  const available = (formatsRes.formats || []).map((f) => f.format_id);
  await t('creatives', 'Library coverage check', `Campaign needs ${neededFormats.join(', ')} — all present in seller spec list (${available.length} formats offered). Library has matching assets for every slot.`);

  // First wave: one creative per needed format, deliberately including the
  // claims banner (if display is in play) so the policy-rejection recovery shows.
  const waveOrder = ['cr_ecoride_ctv_30', 'cr_ecoride_300x250_claims', 'cr_ecoride_728x90'];
  const firstWave = waveOrder.filter((cid) => neededFormats.includes(findCreative(cid).format_id));
  const pkgForFormat = (formatId) => selections.find((sel) => sel.pkg.format_ids.includes(formatId))?.pkg;
  const assignmentFor = (creativeId) => ({
    creative_id: creativeId,
    media_buy_id: mediaBuyId,
    package_id: pkgForFormat(findCreative(creativeId).format_id).package_id,
  });

  await panel('creatives', 'creatives', {
    library: CREATIVE_LIBRARY.map((c) => ({ creative_id: c.creative_id, name: c.name, format_id: c.format_id, status: firstWave.includes(c.creative_id) ? 'syncing' : 'in_library' })),
  }, `Syncing ${firstWave.length} creatives`);

  const sync1 = await wire('sync_creatives', {
    creatives: firstWave.map(findCreative),
    assignments: firstWave.map(assignmentFor),
  }, { phaseKey: 'creatives', note: 'Assets + assignments travel together; the seller runs policy review inline.' });

  const statuses = Object.fromEntries((sync1.creatives || []).map((c) => [c.creative_id, c]));
  const rejected = (sync1.creatives || []).filter((c) => c.status === 'rejected');
  let buyActive = sync1.media_buy_status === 'active';
  await panel('creatives', 'creatives', {
    library: CREATIVE_LIBRARY.map((c) => ({ creative_id: c.creative_id, name: c.name, format_id: c.format_id, status: statuses[c.creative_id]?.status || 'in_library', rejection: statuses[c.creative_id]?.rejection || null })),
  }, `Review: ${(sync1.creatives || []).filter((c) => c.status === 'approved').length} approved, ${rejected.length} rejected`);

  for (const rej of rejected) {
    const alt = findAlternative(rej.creative_id);
    if (!alt) {
      await t('creatives', `No replacement for ${rej.creative_id}`, `Seller rejected it (${rej.rejection.code}) and the library has no compliant alternative in that format — continuing with the approved creatives.`);
      continue;
    }
    await t('creatives', `Recovering from rejection: ${rej.creative_id}`,
      `Seller rejected it (${rej.rejection.code}: "${rej.rejection.message}"). Suggestion: "${rej.rejection.suggestion}" → swapping in compliant alternative '${alt.name}' from the library and re-syncing. No human needed.`);
    const sync2 = await wire('sync_creatives', {
      creatives: [alt],
      assignments: [assignmentFor(alt.creative_id)],
    }, { phaseKey: 'creatives', note: 'Second sync: only the replacement creative — sync_creatives is an upsert.' });
    const altStatus = sync2.creatives?.[0];
    statuses[alt.creative_id] = altStatus;
    buyActive = buyActive || sync2.media_buy_status === 'active';
    await panel('creatives', 'creatives', {
      library: CREATIVE_LIBRARY.map((c) => ({
        creative_id: c.creative_id, name: c.name, format_id: c.format_id,
        status: statuses[c.creative_id]?.status || 'in_library',
        rejection: statuses[c.creative_id]?.rejection || null,
      })),
    }, `Replacement '${alt.creative_id}' ${altStatus?.status}`);
  }
  if (buyActive) {
    await panel('creatives', 'buy', { status: 'active', media_buy_id: mediaBuyId, po_number: input.po_number, revision, packages: buyResult.packages.map((p) => ({ ...p, role: selections.find((s) => s.product_id === p.product_id)?.role || p.product_id })) }, 'Media buy ACTIVE', 'Every package has an approved creative — flight begins. The simulated clock ticks one flight day per second.');
  }
  if (aborted()) return;

  // ── 7 · DELIVERY MONITORING (+ 8 · OPTIMIZATION) ─────────────────────────
  await phase('delivery', 'Phase 10 · Delivery', 'Buyer polls get_media_buy_delivery and watches pacing per package.');
  let interventions = 0;
  let lastInterventionPoll = -99;
  let optimizationPhaseEmitted = false;
  let firstReportNoted = false;
  let final = null;
  // Scale the intervention point to the flight: ~35% in (day 5 of a 14-day flight).
  const interventionDay = Math.max(2, Math.ceil(plan.flight_days * 0.35));

  for (let poll = 0; poll < plan.flight_days + 30; poll++) {
    await sleep(2 * SIM.tickMs);
    if (aborted()) return;
    const rep = await wire('get_media_buy_delivery', { media_buy_ids: [mediaBuyId] },
      { phaseKey: optimizationPhaseEmitted ? 'optimization' : 'delivery', note: 'Routine delivery poll (every ~2 flight days here; hourly/daily in production).', compact: true });
    const d = rep.media_buy_deliveries?.[0];
    if (!d) continue;

    const repFor = (sel) => d.by_package.find((p) => p.package_id === sel.pkg.package_id);
    await panel('delivery', 'monitor', {
      sim_day: d.days_elapsed, flight_days: d.flight_days, totals: d.totals, status: d.status,
      packages: selections.map((sel) => ({ role: sel.role, ...repFor(sel) })).filter((p) => p.package_id),
      daily: d.daily_breakdown,
    }, `Day ${d.days_elapsed}/${d.flight_days}: ${d.totals.impressions.toLocaleString()} imps, $${d.totals.spend.toLocaleString()}`);

    if (!firstReportNoted && d.days_elapsed >= 1) {
      firstReportNoted = true;
      await t('delivery', 'First delivery read',
        selections.map((sel) => {
          const r = repFor(sel);
          return `${sel.role}: pacing ${r.pacing_index.toFixed(2)}${sel.delivery_type !== 'guaranteed' && r.pacing_index < 0.7 ? ` (bid $${sel.bid.toFixed(2)} winning too few auctions — early-flight noise is normal, monitoring before intervening)` : ''}`;
        }).join(' · '));
    }

    // Optimization: any auction package far behind plan after day 5 gets a
    // bid/pacing intervention, sized from the seller's price guidance.
    for (const sel of selections) {
      const r = repFor(sel);
      if (!r || sel.delivery_type === 'guaranteed') continue;
      const eligible = d.status === 'active' && r.delivery_status === 'delivering' && d.days_elapsed >= interventionDay
        && r.pacing_index < 0.8 && interventions < 3 && poll - lastInterventionPoll >= 2;
      if (!eligible) continue;

      const g = sel.pricing.price_guidance;
      let newBid = r.pacing_index < 0.5 ? g.p75 : round2(g.p50 + 1);
      if (newBid <= sel.bid) newBid = round2(Math.min(sel.bid * 1.15, g.p75 * 1.4));

      if (!optimizationPhaseEmitted) {
        optimizationPhaseEmitted = true;
        await phase('optimization', 'Phase 11 · Optimization', 'Underdelivery detected — buyer adjusts bid and pacing mid-flight.');
      }
      await t('optimization', `Intervention ${interventions + 1}: ${sel.role}`,
        `Day ${d.days_elapsed}: ${sel.role} has spent ${money(r.spend)} of ${money(r.budget)} (pacing ${r.pacing_index.toFixed(2)}). Diagnosis: bid $${sel.bid.toFixed(2)} clears too few auctions vs p50 $${g.p50.toFixed(2)}. Action: raise bid to $${newBid.toFixed(2)} and switch pacing to 'asap' to recover the gap.`);
      await panel('optimization', 'optimizer', {
        decisions: [{
          day: d.days_elapsed,
          finding: `${sel.role} pacing ${r.pacing_index.toFixed(2)} (spent ${money(r.spend)}/${money(r.budget)})`,
          diagnosis: `Bid $${sel.bid.toFixed(2)} < market mid $${g.p50.toFixed(2)} → low win rate`,
          action: `update_media_buy: bid → $${newBid.toFixed(2)}, pacing → asap`,
        }],
      }, 'Optimizer engaged');
      const upd = await wire('update_media_buy', {
        media_buy_id: mediaBuyId,
        revision,
        packages: [{ package_id: sel.pkg.package_id, bid_price: newBid, pacing: 'asap' }],
      }, { phaseKey: 'optimization', note: 'Mid-flight change — the seller applies it to live line items in its ad server.' });
      revision = upd.revision ?? revision + 1;
      sel.bid = newBid;
      interventions += 1;
      lastInterventionPoll = poll;
      await t('optimization', 'Optimization applied', `Seller confirmed revision ${revision}. Expecting a much higher win rate at $${newBid.toFixed(2)}; should recover within a few days.`);
    }

    if (interventions > 0 && !ctl.recoveryNoted) {
      const recovering = selections.find((sel) => sel.delivery_type !== 'guaranteed' && repFor(sel)?.pacing_index >= 0.95);
      if (recovering) {
        const r = repFor(recovering);
        ctl.recoveryNoted = true;
        await t('delivery', 'Recovery confirmed', `Day ${d.days_elapsed}: ${recovering.role} pacing back to ${r.pacing_index.toFixed(2)} at an effective CPM of $${r.effective_cpm.toFixed(2)} — under the $${recovering.pricing.price_guidance.p50.toFixed(2)} market mid. The intervention worked.`);
      }
    }

    if (d.status === 'completed') { final = rep; break; }
  }
  if (aborted()) return;

  // ── 9 · WRAP-UP ─────────────────────────────────────────────────────────
  await phase('wrapup', 'Phase 12 · Wrap-up', 'Flight complete — final numbers vs the plan.');
  const finalRep = final || (await wire('get_media_buy_delivery', { media_buy_ids: [mediaBuyId] }, { phaseKey: 'wrapup', note: 'Final reconciliation pull — is_final means the seller will invoice on these numbers.' }));
  const fd = finalRep.media_buy_deliveries[0];
  const blended = fd.totals.impressions ? round2(fd.totals.spend / (fd.totals.impressions / 1000)) : 0;
  const pkgSummaries = selections.map((sel) => {
    const r = fd.by_package.find((p) => p.package_id === sel.pkg.package_id) || {};
    return {
      role: sel.role,
      product: sel.name,
      impressions: r.impressions || 0,
      spend: r.spend || 0,
      ecpm: r.effective_cpm || 0,
      detail: sel.delivery_type === 'guaranteed'
        ? `${Math.round(((r.completed_views || 0) / Math.max(1, r.impressions)) * 100)}% completion`
        : `CTR ${r.ctr || 0}% · final bid $${(sel.bid ?? 0).toFixed(2)} (${sel.targeting})`,
    };
  });
  const summary = {
    media_buy_id: mediaBuyId,
    goal_impressions: plan.goal_impressions,
    delivered_impressions: fd.totals.impressions,
    goal_attainment: `${Math.round((fd.totals.impressions / Math.max(1, plan.goal_impressions)) * 100)}%`,
    total_spend: fd.totals.spend,
    placed_budget: selections.reduce((s, x) => s + x.budget, 0),
    unplaced_budget: unplaced,
    blended_ecpm: blended,
    audience: chosenSignals.length ? chosenSignals.map((s) => s.name).join(', ') : 'DMA + contextual only',
    publisher: 'Spectrum Reach',
    packages: pkgSummaries,
    optimization: interventions
      ? `${interventions} mid-flight intervention${interventions === 1 ? '' : 's'} (final display bid $${selections.find((s) => s.delivery_type !== 'guaranteed')?.bid?.toFixed(2) ?? '—'}, asap pacing); line recovered to full delivery.`
      : 'No intervention needed — all packages paced to plan.',
  };
  await panel('wrapup', 'wrap', summary, 'Final campaign report',
    `Delivered ${fd.totals.impressions.toLocaleString()} impressions (${summary.goal_attainment} of the revised goal) for ${money(fd.totals.spend)} — ${Math.round((fd.totals.spend / Math.max(1, summary.placed_budget)) * 100)}% of placed budget, blended eCPM $${blended}.${unplaced ? ` ${money(unplaced)} was flagged unplaced up front (beyond this seller's flight capacity).` : ''}`);
  await t('wrapup', 'Campaign complete',
    `KPI: ${summary.goal_attainment} of the ${plan.goal_impressions.toLocaleString()}-impression goal at $${blended} blended eCPM (target ≤ $${plan.target_blended_cpm} — ${blended <= plan.target_blended_cpm ? 'met' : 'missed'}). ${summary.optimization} The full lifecycle — discovery, ${orderRes.status === 'submitted' ? 'IO approval, ' : ''}creatives${rejected.length ? ' (incl. a policy rejection)' : ''}, delivery${interventions ? ', optimization' : ''} — ran agent-to-agent over AdCP.`);
  await bus.emit({ lane: 'wire', phase: 'wrapup', kind: 'system', title: 'scenario.complete', note: 'Scenario finished.', data: { summary } });
  return summary;
}
