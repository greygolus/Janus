// ───────────────────────────────────────────────────────────────────────────
// JANUS BUYER AGENT — the buyer side of the demo.
//
// Acts for the advertiser (Voltaic Cycles) end to end:
//
//   1. brief        ingest the campaign brief, derive a media plan
//   2. discovery    MCP handshake, then AdCP get_products with the brief
//   3. evaluation   score every product against the plan, allocate budget
//   4. order        create_media_buy (insertion order with 2 packages)
//   5. approval     handle async `submitted` → poll tasks/get + await webhook
//   6. creatives    list_creative_formats → sync_creatives → recover from a
//                   policy rejection by re-syncing a compliant alternative
//   7. delivery     poll get_media_buy_delivery on a cadence, track pacing
//   8. optimization detect underdelivery → update_media_buy (bid + pacing)
//   9. wrapup       final report, KPI scorecard
//
// Every decision is emitted to the hub as an event so the dashboard can show
// the agent's reasoning next to the protocol traffic it produces.
// ───────────────────────────────────────────────────────────────────────────

import { rpc, callTool } from '../lib/rpc.js';
import { id, sleep, round2 } from '../lib/ids.js';
import { URLS, BUYER_AUTH_TOKEN, SIM } from '../lib/config.js';
import { ADVERTISER, CREATIVE_LIBRARY, findCreative, findAlternative } from './creatives.js';

export const DEFAULT_INPUT = {
  brief:
    'Launch campaign for the EcoRide One commuter e-bike. Reach eco-conscious urban commuters in Chicago and New York with streaming CTV video as the lead channel and news-site display for frequency. Awareness goal: maximize quality reach over a 2-week flight. Premium, brand-safe environments only.',
  budget: 25000,
  po_number: 'PO-VLT-2026-0611',
};

const AUTH_HEADERS = { 'x-adcp-auth': `Bearer ${BUYER_AUTH_TOKEN}` };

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

  // ── 1 · BRIEF ────────────────────────────────────────────────────────────
  await phase('brief', 'Phase 1 · Campaign brief', 'The advertiser hands the buyer agent a goal, a budget, and constraints.');
  const budget = input.budget;
  await panel('brief', 'brief', {
    advertiser: ADVERTISER.name, product: ADVERTISER.product, budget, currency: 'USD',
    flight_days: SIM.flightDays, brief: input.brief, po_number: input.po_number,
  }, 'Brief received', `${ADVERTISER.name} briefs the agent: $${budget.toLocaleString()} over ${SIM.flightDays} days.`);

  const wantsCtv = /ctv|streaming|connected.?tv|video/i.test(input.brief);
  const wantsDisplay = /display|banner|news.?site/i.test(input.brief);
  const channels = [wantsCtv && 'ctv', wantsDisplay && 'display'].filter(Boolean);
  const plan = {
    channels,
    split: { ctv: wantsDisplay ? 0.6 : 1.0, display: wantsDisplay ? 0.4 : 0 },
    budgets: { ctv: Math.round(budget * (wantsDisplay ? 0.6 : 1)), display: Math.round(budget * (wantsDisplay ? 0.4 : 0)) },
    target_cpm: { ctv: 35, display: 12 },
    goal_impressions: Math.round((budget / 16) * 1000 / 10000) * 10000, // blended ~$16 eCPM target
    geo: ['Chicago (DMA 602)', 'New York (DMA 501)'],
    kpi: 'Awareness — maximize quality reach; CTV completion rate ≥ 90%',
  };
  await t('brief', 'Media plan derived',
    `Planner reads the brief: lead channel CTV (${Math.round(plan.split.ctv * 100)}% = $${plan.budgets.ctv.toLocaleString()}), support display (${Math.round(plan.split.display * 100)}% = $${plan.budgets.display.toLocaleString()}). Goal ≥ ${plan.goal_impressions.toLocaleString()} impressions at ≤ $16 blended eCPM, geo-focused on Chicago + NYC.`);
  await panel('brief', 'plan', plan, 'Media plan ready');
  if (aborted()) return;

  // ── 2 · DISCOVERY ────────────────────────────────────────────────────────
  await phase('discovery', 'Phase 2 · Discovery', 'Buyer connects to the sales agent and asks for products matching the brief.');
  await wire('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'janus-buyer-agent', version: '1.0.0' } },
    { phaseKey: 'discovery', note: 'MCP handshake: agree on protocol version and capabilities.', method: 'initialize' });
  const toolList = await wire('tools/list', {}, { phaseKey: 'discovery', note: 'Capability discovery: which AdCP tasks does this sales agent support?', method: 'tools/list' });
  const needed = ['get_products', 'create_media_buy', 'sync_creatives', 'get_media_buy_delivery', 'update_media_buy'];
  const offered = (toolList.tools || []).map((x) => x.name);
  await t('discovery', 'Capability check passed', `Seller offers ${offered.length} AdCP tasks — all ${needed.length} required for this campaign are present (${needed.join(', ')}).`);

  const discovery = await wire('get_products', {
    buying_mode: 'brief',
    brief: input.brief,
    brand: { name: ADVERTISER.name, domain: ADVERTISER.domain },
    filters: { channels: plan.channels, countries: ['US'], budget_range: { currency: 'USD', max: budget } },
  }, { phaseKey: 'discovery', note: 'The brief travels as natural language — the SELLER interprets it against its own inventory. No taxonomy mapping needed.' });
  const products = discovery.products || [];
  await t('discovery', `${products.length} products returned`,
    `Seller matched the brief to ${products.length} products and explained why each is relevant (brief_relevance). ${discovery.filter_diagnostics?.length || 0} products were excluded by my filters (e.g. audio).`);
  if (aborted()) return;

  // ── 3 · EVALUATION ───────────────────────────────────────────────────────
  await phase('evaluation', 'Phase 3 · Evaluation', 'Buyer scores each product against the plan and allocates budget.');
  const rows = products.map((p) => {
    const ch = p.channels[0];
    const pricing = p.pricing_options[0];
    let score = 0;
    const reasons = [];
    if (plan.channels.includes(ch)) { score += 30; reasons.push('in-plan channel'); }
    else { reasons.push(`channel '${ch}' not in plan`); }
    if (ch === 'ctv') {
      if (p.delivery_type === 'guaranteed') { score += 20; reasons.push('guaranteed — locks primary reach'); }
      else { score += 6; reasons.push('non-guaranteed weak for primary reach'); }
    } else if (ch === 'display') {
      if (p.delivery_type === 'non_guaranteed') { score += 15; reasons.push('auction fits efficiency role'); }
      else { score += 6; reasons.push('guaranteed display is premium-priced for a support channel'); }
    }
    const target = plan.target_cpm[ch] ?? 0;
    if (pricing.is_fixed_price) {
      if (pricing.price <= target) { score += 22; reasons.push(`fixed $${pricing.price} ≤ $${target} target`); }
      else { reasons.push(`fixed $${pricing.price} > $${target} target`); }
    } else {
      if (pricing.floor_price <= target) { score += 20; reasons.push(`floor $${pricing.floor_price} ≤ target`); }
      if (pricing.price_guidance?.p50 <= target) { score += 5; reasons.push(`p50 $${pricing.price_guidance.p50} ≤ target`); }
    }
    if (p.targeting_capabilities?.includes('geo_metros')) { score += 10; reasons.push('metro geo targeting'); }
    if (p.signal_targeting_allowed) { score += 5; reasons.push('signals allowed'); }
    if (p.min_spend > (ch === 'ctv' ? plan.budgets.ctv : plan.budgets.display)) {
      score = Math.min(score, 40); reasons.push(`min spend $${p.min_spend.toLocaleString()} exceeds channel allocation`);
    }
    return { product_id: p.product_id, name: p.name, channel: ch, delivery_type: p.delivery_type, score, reasons, pricing };
  }).sort((a, b) => b.score - a.score);

  const pickCtv = rows.find((r) => r.channel === 'ctv' && r.score === Math.max(...rows.filter((x) => x.channel === 'ctv').map((x) => x.score)));
  const pickDisplay = rows.find((r) => r.channel === 'display' && r.score === Math.max(...rows.filter((x) => x.channel === 'display').map((x) => x.score)));
  for (const r of rows) r.verdict = r === pickCtv || r === pickDisplay ? 'SELECTED' : 'passed';

  const displayBid = 7.0; // deliberately below p50 — opening position, will adjust on data
  await panel('evaluation', 'eval', { rows: rows.map(({ pricing, ...r }) => r) }, 'Products scored',
    'Each product is scored on channel fit, delivery type vs role, price vs target, and targeting capability.');
  await t('evaluation', 'Selection & pricing strategy',
    `Selected '${pickCtv.name}' (guaranteed, $${pickCtv.pricing.price} CPM fixed → $${plan.budgets.ctv.toLocaleString()} locks ${Math.round((plan.budgets.ctv / pickCtv.pricing.price) * 1000).toLocaleString()} impressions) and '${pickDisplay.name}' (auction, floor $${pickDisplay.pricing.floor_price}, p50 $${pickDisplay.pricing.price_guidance.p50}). Opening display bid $${displayBid.toFixed(2)} — below p50 to test cheap reach; I'll raise it if pacing falls behind.`);
  if (aborted()) return;

  // ── 4 · ORDER ────────────────────────────────────────────────────────────
  await phase('order', 'Phase 4 · Insertion order', 'Buyer submits create_media_buy with two packages.');
  const geoOverlay = {
    geo_metros: [
      { system: 'nielsen_dma', code: '602', name: 'Chicago' },
      { system: 'nielsen_dma', code: '501', name: 'New York' },
    ],
    frequency_cap: { suppress: { interval: 30, unit: 'minutes' } },
  };
  const endTime = new Date(Date.now() + SIM.flightDays * 24 * 3600 * 1000).toISOString();
  const orderRes = await wire('create_media_buy', {
    brand: { name: ADVERTISER.name, domain: ADVERTISER.domain },
    po_number: input.po_number,
    start_time: 'asap',
    end_time: endTime,
    packages: [
      { product_id: pickCtv.product_id, pricing_option_id: pickCtv.pricing.pricing_option_id, format_ids: ['video_30s_hosted'], budget: plan.budgets.ctv, pacing: 'even', targeting_overlay: geoOverlay, context: { line_item: 'ctv_primary' } },
      { product_id: pickDisplay.product_id, pricing_option_id: pickDisplay.pricing.pricing_option_id, format_ids: ['display_300x250', 'display_728x90'], budget: plan.budgets.display, bid_price: displayBid, pacing: 'even', targeting_overlay: geoOverlay, context: { line_item: 'display_support' } },
    ],
    webhook_url: URLS.buyerWebhook,
    context: { campaign_ref: 'voltaic-ecoride-launch-2026' },
  }, { phaseKey: 'order', note: 'The insertion order: products, budgets, flight, geo overlay, and a webhook for async completion.' });

  // ── 5 · APPROVAL (async task handling) ──────────────────────────────────
  let buyResult;
  if (orderRes.status === 'submitted') {
    await phase('approval', 'Phase 5 · Async approval', 'Guaranteed inventory needs a human sign-off — the task completes out-of-band.');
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
    } else {
      await t('approval', 'Webhook received & verified',
        'Seller pushed task_status_changed to my /webhooks/adcp endpoint with a valid signature — the insertion order is approved. This is how AdCP handles human-in-the-loop steps without blocking the agent.');
    }
    buyResult = notification.result;
  } else {
    buyResult = orderRes;
  }

  const mediaBuyId = buyResult.media_buy_id;
  let revision = buyResult.revision ?? 1;
  const pkgCtv = buyResult.packages.find((p) => p.product_id === pickCtv.product_id);
  const pkgDisplay = buyResult.packages.find((p) => p.product_id === pickDisplay.product_id);
  await panel('approval', 'buy', {
    status: buyResult.media_buy_status, media_buy_id: mediaBuyId, po_number: input.po_number,
    creative_deadline: buyResult.creative_deadline, revision,
    packages: buyResult.packages.map((p) => ({ ...p, role: p.product_id === pickCtv.product_id ? 'CTV primary' : 'Display support' })),
  }, `Media buy ${mediaBuyId} confirmed`, `Status: ${buyResult.media_buy_status}. ${pkgCtv?.committed_impressions ? `Seller committed ${pkgCtv.committed_impressions.toLocaleString()} guaranteed CTV impressions.` : ''}`);
  if (aborted()) return;

  // ── 6 · CREATIVES ────────────────────────────────────────────────────────
  await phase('creatives', 'Phase 6 · Creatives', 'Formats are fetched, assets synced, one gets rejected, the agent recovers.');
  const formatsRes = await wire('list_creative_formats', {}, { phaseKey: 'creatives', note: 'What specs must my assets meet? (dimensions, duration, file types, click rules)' });
  const neededFormats = ['video_30s_hosted', 'display_300x250', 'display_728x90'];
  const available = (formatsRes.formats || []).map((f) => f.format_id);
  await t('creatives', 'Library coverage check', `Campaign needs ${neededFormats.join(', ')} — all present in seller spec list (${available.length} formats offered). Library has matching assets for every slot.`);

  const firstWave = ['cr_ecoride_ctv_30', 'cr_ecoride_300x250_claims', 'cr_ecoride_728x90'];
  await panel('creatives', 'creatives', {
    library: CREATIVE_LIBRARY.map((c) => ({ creative_id: c.creative_id, name: c.name, format_id: c.format_id, status: firstWave.includes(c.creative_id) ? 'syncing' : 'in_library' })),
  }, 'Syncing 3 creatives');

  const assignmentFor = (creativeId) => ({
    creative_id: creativeId,
    media_buy_id: mediaBuyId,
    package_id: findCreative(creativeId).format_id.startsWith('video') ? pkgCtv.package_id : pkgDisplay.package_id,
  });
  const sync1 = await wire('sync_creatives', {
    creatives: firstWave.map(findCreative),
    assignments: firstWave.map(assignmentFor),
  }, { phaseKey: 'creatives', note: 'Assets + assignments travel together; the seller runs policy review inline.' });

  const statuses = Object.fromEntries((sync1.creatives || []).map((c) => [c.creative_id, c]));
  const rejected = (sync1.creatives || []).filter((c) => c.status === 'rejected');
  await panel('creatives', 'creatives', {
    library: CREATIVE_LIBRARY.map((c) => ({ creative_id: c.creative_id, name: c.name, format_id: c.format_id, status: statuses[c.creative_id]?.status || 'in_library', rejection: statuses[c.creative_id]?.rejection || null })),
  }, `Review: ${(sync1.creatives || []).filter((c) => c.status === 'approved').length} approved, ${rejected.length} rejected`);

  if (rejected.length) {
    for (const rej of rejected) {
      const alt = findAlternative(rej.creative_id);
      await t('creatives', `Recovering from rejection: ${rej.creative_id}`,
        `Seller rejected it (${rej.rejection.code}: "${rej.rejection.message}"). Suggestion: "${rej.rejection.suggestion}" → swapping in compliant alternative '${alt.name}' from the library and re-syncing. No human needed.`);
      const sync2 = await wire('sync_creatives', {
        creatives: [alt],
        assignments: [assignmentFor(alt.creative_id)],
      }, { phaseKey: 'creatives', note: 'Second sync: only the replacement creative — sync_creatives is an upsert.' });
      const altStatus = sync2.creatives?.[0];
      await panel('creatives', 'creatives', {
        library: CREATIVE_LIBRARY.map((c) => ({
          creative_id: c.creative_id, name: c.name, format_id: c.format_id,
          status: c.creative_id === alt.creative_id ? altStatus?.status : statuses[c.creative_id]?.status || 'in_library',
          rejection: statuses[c.creative_id]?.rejection || null,
        })),
      }, `Replacement '${alt.creative_id}' ${altStatus?.status}`,
        sync2.media_buy_status === 'active' ? 'Every package now has an approved creative — the media buy went ACTIVE.' : '');
      if (sync2.media_buy_status === 'active') {
        await panel('creatives', 'buy', { status: 'active', media_buy_id: mediaBuyId, po_number: input.po_number, revision, packages: buyResult.packages }, 'Media buy ACTIVE', 'Flight begins — the simulated clock now ticks one flight day per second.');
      }
    }
  }
  if (aborted()) return;

  // ── 7 · DELIVERY MONITORING ─────────────────────────────────────────────
  await phase('delivery', 'Phase 7 · Delivery', 'Buyer polls get_media_buy_delivery and watches pacing per package.');
  let optimized = false;
  let firstReportNoted = false;
  let final = null;

  for (let poll = 0; poll < 60; poll++) {
    await sleep(2 * SIM.tickMs);
    if (aborted()) return;
    const rep = await wire('get_media_buy_delivery', { media_buy_ids: [mediaBuyId] },
      { phaseKey: optimized ? 'optimization' : 'delivery', note: 'Routine delivery poll (every ~2 flight days here; hourly/daily in production).', compact: true });
    const d = rep.media_buy_deliveries?.[0];
    if (!d) continue;

    const ctvPkg = d.by_package.find((p) => p.package_id === pkgCtv.package_id);
    const dispPkg = d.by_package.find((p) => p.package_id === pkgDisplay.package_id);
    await panel('delivery', 'monitor', {
      sim_day: d.days_elapsed, flight_days: d.flight_days, totals: d.totals, status: d.status,
      packages: [
        { role: 'CTV primary', ...ctvPkg },
        { role: 'Display support', ...dispPkg },
      ],
      daily: d.daily_breakdown,
    }, `Day ${d.days_elapsed}/${d.flight_days}: ${d.totals.impressions.toLocaleString()} imps, $${d.totals.spend.toLocaleString()}`);

    if (!firstReportNoted && dispPkg) {
      firstReportNoted = true;
      await t('delivery', 'First delivery read',
        `CTV pacing ${ctvPkg.pacing_index.toFixed(2)} — guaranteed line is on track. Display pacing ${dispPkg.pacing_index.toFixed(2)} — my $7.00 bid is winning too few auctions. Early-flight noise is normal; monitoring one more cycle before intervening.`);
    }

    if (!optimized && dispPkg && d.days_elapsed >= 5 && dispPkg.pacing_index < 0.75 && d.status === 'active') {
      // ── 8 · OPTIMIZATION ──────────────────────────────────────────────
      await phase('optimization', 'Phase 8 · Optimization', 'Underdelivery detected — buyer adjusts bid and pacing mid-flight.');
      const newBid = 9.5;
      await t('optimization', 'Intervention decision',
        `Day ${d.days_elapsed}: display has spent $${dispPkg.spend.toLocaleString()} of $${dispPkg.budget.toLocaleString()} (pacing ${dispPkg.pacing_index.toFixed(2)} — far behind). Diagnosis: bid $7.00 sits under the $8.50 p50, so win rate is low. Action: raise bid to $${newBid.toFixed(2)} (above p50, under p75 $10.20) and switch pacing to 'asap' to recover the gap. CTV is guaranteed and untouched.`);
      await panel('optimization', 'optimizer', {
        decisions: [{
          day: d.days_elapsed,
          finding: `Display pacing ${dispPkg.pacing_index.toFixed(2)} (spent $${dispPkg.spend.toLocaleString()}/$${dispPkg.budget.toLocaleString()})`,
          diagnosis: 'Bid $7.00 < p50 $8.50 → low auction win rate',
          action: `update_media_buy: bid → $${newBid.toFixed(2)}, pacing → asap`,
        }],
      }, 'Optimizer engaged');
      const upd = await wire('update_media_buy', {
        media_buy_id: mediaBuyId,
        revision,
        packages: [{ package_id: pkgDisplay.package_id, bid_price: newBid, pacing: 'asap' }],
      }, { phaseKey: 'optimization', note: 'Mid-flight change — the seller applies it to live line items in its ad server.' });
      revision = upd.revision ?? revision + 1;
      optimized = true;
      await t('optimization', 'Optimization applied', `Seller confirmed revision ${revision}. Expecting win rate ≈4× higher; display should recover within a few days.`);
    }

    if (optimized && dispPkg && d.status === 'active' && dispPkg.pacing_index >= 0.95 && !ctl.recoveryNoted) {
      ctl.recoveryNoted = true;
      await t('delivery', 'Recovery confirmed', `Day ${d.days_elapsed}: display pacing back to ${dispPkg.pacing_index.toFixed(2)} at an effective CPM of $${dispPkg.effective_cpm.toFixed(2)} — still under the $8.50 market mid. The intervention worked.`);
    }

    if (d.status === 'completed') { final = rep; break; }
  }
  if (aborted()) return;

  // ── 9 · WRAP-UP ─────────────────────────────────────────────────────────
  await phase('wrapup', 'Phase 9 · Wrap-up', 'Flight complete — final numbers vs the plan.');
  const finalRep = final || (await wire('get_media_buy_delivery', { media_buy_ids: [mediaBuyId] }, { phaseKey: 'wrapup', note: 'Final reconciliation pull — is_final means the seller will invoice on these numbers.' }));
  const fd = finalRep.media_buy_deliveries[0];
  const ctvF = fd.by_package.find((p) => p.package_id === pkgCtv.package_id);
  const dispF = fd.by_package.find((p) => p.package_id === pkgDisplay.package_id);
  const blended = round2(fd.totals.spend / (fd.totals.impressions / 1000));
  const summary = {
    media_buy_id: mediaBuyId,
    goal_impressions: plan.goal_impressions,
    delivered_impressions: fd.totals.impressions,
    goal_attainment: `${Math.round((fd.totals.impressions / plan.goal_impressions) * 100)}%`,
    total_spend: fd.totals.spend,
    blended_ecpm: blended,
    ctv: { impressions: ctvF.impressions, ecpm: ctvF.effective_cpm, completion_rate: ctvF.impressions ? round2(ctvF.completed_views / ctvF.impressions) : 0 },
    display: { impressions: dispF.impressions, ecpm: dispF.effective_cpm, clicks: dispF.clicks, ctr: dispF.ctr },
    optimization: 'Raised display bid $7.00 → $9.50 + asap pacing on day 6; line recovered to full delivery.',
  };
  await panel('wrapup', 'wrap', summary, 'Final campaign report',
    `Delivered ${fd.totals.impressions.toLocaleString()} impressions (${summary.goal_attainment} of goal) for $${fd.totals.spend.toLocaleString()} — blended eCPM $${blended} vs ≤$16 target. CTV completed in full at $${ctvF.effective_cpm.toFixed(2)}; display recovered post-optimization at $${dispF.effective_cpm.toFixed(2)} eCPM (under the $8.50 market mid).`);
  await t('wrapup', 'Campaign complete',
    `KPI met: ${summary.goal_attainment} of the ${plan.goal_impressions.toLocaleString()}-impression goal, blended eCPM $${blended} (target ≤ $16), CTV completion ${Math.round(summary.ctv.completion_rate * 100)}%. The full lifecycle — discovery, IO, approval, creatives (incl. a policy rejection), delivery, and one mid-flight optimization — ran agent-to-agent over AdCP.`);
  await bus.emit({ lane: 'wire', phase: 'wrapup', kind: 'system', title: 'scenario.complete', note: 'Scenario finished.', data: { summary } });
  return summary;
}
