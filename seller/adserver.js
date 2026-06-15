// Meridian's ad server — the publisher-side system of record the sales agent
// integrates with. It checks avails, reserves inventory, and simulates
// delivery on a compressed clock (1 tick = 1 flight day).
//
// The simulation is seeded, so every demo run tells the same story:
// the guaranteed CTV line paces evenly while the auction display line
// underdelivers at a low bid until the buyer optimizes mid-flight.

import { id, seededRng, round2 } from '../lib/ids.js';
import { findProduct } from './catalog.js';

const AUCTION = {
  geoShare: 0.2, // share of a product's daily avails matching a metro-targeted buy
  maxWinRate: 0.93,
  curve: 1.8, // steeper-than-linear: low bids win disproportionately few auctions
};

export function createAdServer({ bus, flightDays: defaultFlightDays, tickMs, onBuyCompleted }) {
  let simDay = 0;
  let timer = null;
  let rng = seededRng(1337);
  const mediaBuys = new Map();
  // Flight length is per media buy (derived from the IO dates by the agent
  // layer); the constructor value is only a fallback.
  const activeFlightDays = () => [...mediaBuys.values()][0]?.flightDays ?? defaultFlightDays;

  // How many auction requests/day this line item can even see, given its
  // product's audience size and whether the buy is metro-targeted.
  function requestsFor(pkg) {
    const product = findProduct(pkg.product_id);
    const ov = pkg.targeting_overlay || {};
    const geoTargeted = (ov.geo_dma || ov.geo_metros || []).length > 0;
    return Math.round(product.daily_avail_impressions * (geoTargeted ? AUCTION.geoShare : 1));
  }

  function winRate(pkg) {
    const floor = pkg.pricing.floor_price;
    const p75 = pkg.pricing.price_guidance?.p75 ?? floor * 1.7;
    const bid = pkg.bid_price ?? floor;
    const x = Math.max(0, Math.min(1, (bid - floor) / (p75 - floor)));
    return Math.max(0.02, AUCTION.maxWinRate * Math.pow(x, AUCTION.curve));
  }

  function clearingPrice(pkg) {
    const floor = pkg.pricing.floor_price;
    return round2(floor + 0.55 * ((pkg.bid_price ?? floor) - floor));
  }

  function checkAvails(pkg, days = defaultFlightDays) {
    const { product_id, pricing, budget } = pkg;
    const product = findProduct(product_id);
    if (product.delivery_type === 'guaranteed') {
      const capacity = product.daily_avail_impressions * days * 0.85;
      const needed = Math.round((budget / pricing.price) * 1000);
      return { ok: needed <= capacity, product_id, requested_impressions: needed, available_impressions: Math.round(capacity) };
    }
    // Auction line: can this targeting realistically absorb the budget at the
    // top of the price guidance?
    const requests = requestsFor(pkg);
    const maxDailySpend = (requests * AUCTION.maxWinRate * (pricing.price_guidance?.p75 ?? pricing.floor_price * 1.7)) / 1000;
    return {
      ok: budget <= maxDailySpend * days,
      product_id,
      requested_impressions: null,
      available_impressions: Math.round(requests * AUCTION.maxWinRate * days),
      estimated_max_spend: Math.round(maxDailySpend * days),
    };
  }

  function createMediaBuy(spec) {
    const record = {
      media_buy_id: id('mb'),
      buyer_account_id: spec.account_id,
      brand: spec.brand,
      po_number: spec.po_number || null,
      status: 'pending_creatives',
      revision: 1,
      flightDays: spec.flightDays || defaultFlightDays,
      created_at: new Date().toISOString(),
      confirmed_at: new Date().toISOString(),
      start_day: null, // sim day the buy went active
      packages: spec.packages.map((p) => ({
        package_id: id('pkg'),
        product_id: p.product_id,
        product_name: findProduct(p.product_id).name,
        kind: p.kind, // 'video' | 'display' | 'audio' — drives metric simulation
        delivery_type: findProduct(p.product_id).delivery_type,
        pricing_option_id: p.pricing_option_id,
        pricing: p.pricing, // { model:'cpm', price } or { model:'cpm', floor_price, ... }
        bid_price: p.bid_price ?? null,
        budget: p.budget,
        pacing: p.pacing || 'even',
        paused: false,
        targeting_overlay: p.targeting_overlay || {},
        format_ids: p.format_ids,
        goal_impressions:
          findProduct(p.product_id).delivery_type === 'guaranteed'
            ? Math.round((p.budget / p.pricing.price) * 1000)
            : null,
        creatives: [], // approved creative ids assigned to this line
        delivered: { impressions: 0, spend: 0, clicks: 0, completed_views: 0 },
        daily: [], // { day, impressions, spend, clicks, completed_views }
        delivery_status: 'reserved',
      })),
    };
    mediaBuys.set(record.media_buy_id, record);
    bus.emit({
      lane: 'seller',
      phase: 'order',
      kind: 'state',
      title: 'Ad server: inventory reserved',
      note: `Ad server created ${record.packages.length} line items for ${record.media_buy_id} and reserved inventory (status: pending_creatives).`,
      data: { panel: 'adserver', data: snapshot() },
    });
    return record;
  }

  function activate(mediaBuyId) {
    const buy = mediaBuys.get(mediaBuyId);
    if (!buy || buy.status !== 'pending_creatives') return buy;
    buy.status = 'active';
    buy.start_day = simDay;
    for (const pkg of buy.packages) pkg.delivery_status = 'delivering';
    startClock();
    return buy;
  }

  function update(mediaBuyId, packageChanges = []) {
    const buy = mediaBuys.get(mediaBuyId);
    if (!buy) return null;
    const applied = [];
    for (const change of packageChanges) {
      const pkg = buy.packages.find((p) => p.package_id === change.package_id);
      if (!pkg) continue;
      const before = { bid_price: pkg.bid_price, budget: pkg.budget, pacing: pkg.pacing, paused: pkg.paused };
      if (change.bid_price !== undefined) pkg.bid_price = change.bid_price;
      if (change.budget !== undefined) {
        pkg.budget = change.budget;
        // A guaranteed line resized mid-flight re-commits its impression goal.
        if (pkg.goal_impressions !== null) pkg.goal_impressions = Math.round((pkg.budget / pkg.pricing.price) * 1000);
      }
      if (change.pacing !== undefined) pkg.pacing = change.pacing;
      if (change.paused !== undefined) pkg.paused = change.paused;
      applied.push({ package_id: pkg.package_id, before, after: { bid_price: pkg.bid_price, budget: pkg.budget, pacing: pkg.pacing, paused: pkg.paused } });
    }
    buy.revision += 1;
    return { buy, applied };
  }

  function assignCreative(mediaBuyId, packageId, creativeId) {
    const buy = mediaBuys.get(mediaBuyId);
    const pkg = buy?.packages.find((p) => p.package_id === packageId);
    if (pkg && !pkg.creatives.includes(creativeId)) pkg.creatives.push(creativeId);
  }

  // ------------------------------------------------------------- simulation

  function jitter() {
    return 0.96 + rng() * 0.08; // ±4%
  }

  function deliverDay(buy) {
    const elapsed = simDay - buy.start_day; // 1-based day of this buy's flight
    const days = buy.flightDays;
    for (const pkg of buy.packages) {
      if (pkg.paused || pkg.delivery_status === 'completed') continue;
      let impressions = 0;
      let price = 0;
      if (pkg.delivery_type === 'guaranteed') {
        price = pkg.pricing.price;
        const dailyGoal = pkg.goal_impressions / days;
        impressions = Math.round(dailyGoal * jitter());
        const remaining = pkg.goal_impressions - pkg.delivered.impressions;
        if (elapsed >= days) impressions = remaining; // make the guarantee exact
        impressions = Math.min(impressions, remaining);
      } else {
        impressions = Math.round(requestsFor(pkg) * winRate(pkg) * jitter());
        price = clearingPrice(pkg); // auction clears between floor and bid
        const remainingBudget = pkg.budget - pkg.delivered.spend;
        if (pkg.pacing === 'even') {
          // Budget pacing throttle: don't let a hot line burn the budget early.
          const remDays = Math.max(1, days - elapsed + 1);
          const dailyCap = (1.15 * remainingBudget) / remDays;
          impressions = Math.min(impressions, Math.floor((dailyCap / price) * 1000));
        }
        impressions = Math.min(impressions, Math.max(0, Math.floor((remainingBudget / price) * 1000)));
      }
      const spend = round2((impressions / 1000) * price);
      const clicks = pkg.kind === 'display' ? Math.round(impressions * 0.0012) : 0;
      const completed_views = pkg.kind === 'video' ? Math.round(impressions * 0.92) : 0;

      pkg.delivered.impressions += impressions;
      pkg.delivered.spend = round2(pkg.delivered.spend + spend);
      pkg.delivered.clicks += clicks;
      pkg.delivered.completed_views += completed_views;
      pkg.daily.push({ day: elapsed, impressions, spend, clicks, completed_views });

      const budgetDone = pkg.delivered.spend >= pkg.budget - 0.01;
      const goalDone = pkg.goal_impressions !== null && pkg.delivered.impressions >= pkg.goal_impressions;
      if (budgetDone || goalDone) pkg.delivery_status = 'completed';
    }

    const flightOver = elapsed >= days;
    const allDone = buy.packages.every((p) => p.delivery_status === 'completed' || p.paused);
    if (flightOver || allDone) {
      buy.status = 'completed';
      for (const pkg of buy.packages) if (pkg.delivery_status === 'delivering') pkg.delivery_status = 'completed';
    }
  }

  function tick() {
    simDay += 1;
    const active = [...mediaBuys.values()].filter((b) => b.status === 'active');
    for (const buy of active) deliverDay(buy);

    const servedToday = active.reduce(
      (sum, b) => sum + b.packages.reduce((s, p) => s + (p.daily.find((d) => d.day === simDay - b.start_day)?.impressions || 0), 0),
      0,
    );
    bus.emit({
      lane: 'seller',
      phase: 'delivery',
      kind: 'state',
      simDay,
      title: `Ad server: day ${Math.min(simDay, activeFlightDays())} of ${activeFlightDays()}`,
      note: `Ad server served ~${servedToday.toLocaleString()} impressions across active line items on simulated day ${simDay}.`,
      data: { panel: 'adserver', data: snapshot() },
    });

    for (const buy of active) {
      if (buy.status === 'completed') {
        bus.emit({
          lane: 'seller',
          phase: 'wrapup',
          kind: 'state',
          simDay,
          title: 'Ad server: flight completed',
          note: `${buy.media_buy_id} finished its flight — guarantees delivered in full, auction line stopped at budget.`,
          data: { panel: 'adserver', data: snapshot() },
        });
        onBuyCompleted?.(buy);
      }
    }
    if (![...mediaBuys.values()].some((b) => b.status === 'active')) stopClock();
  }

  function startClock() {
    if (!timer) timer = setInterval(tick, tickMs);
  }
  function stopClock() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  // -------------------------------------------------------------- reporting

  function pacingIndex(pkg, buy) {
    const elapsed = Math.min(Math.max(simDay - buy.start_day, 1), buy.flightDays);
    const planned = (pkg.budget * elapsed) / buy.flightDays;
    return planned > 0 ? round2(pkg.delivered.spend / planned) : 1;
  }

  function report(mediaBuyId) {
    const buy = mediaBuys.get(mediaBuyId);
    if (!buy) return null;
    const totals = { impressions: 0, spend: 0, clicks: 0, completed_views: 0 };
    const by_package = buy.packages.map((pkg) => {
      totals.impressions += pkg.delivered.impressions;
      totals.spend = round2(totals.spend + pkg.delivered.spend);
      totals.clicks += pkg.delivered.clicks;
      totals.completed_views += pkg.delivered.completed_views;
      return {
        package_id: pkg.package_id,
        product_id: pkg.product_id,
        impressions: pkg.delivered.impressions,
        spend: pkg.delivered.spend,
        clicks: pkg.delivered.clicks,
        completed_views: pkg.delivered.completed_views,
        ctr: pkg.delivered.impressions ? round2((pkg.delivered.clicks / pkg.delivered.impressions) * 10000) / 100 : 0,
        delivery_status: pkg.delivery_status,
        paused: pkg.paused,
        pacing_index: buy.status === 'pending_creatives' ? 0 : pacingIndex(pkg, buy),
        pricing_model: 'cpm',
        rate: pkg.pricing.price ?? pkg.bid_price,
        effective_cpm: pkg.delivered.impressions
          ? round2(pkg.delivered.spend / (pkg.delivered.impressions / 1000))
          : 0,
        budget: pkg.budget,
        currency: 'USD',
      };
    });
    const daily = new Map();
    for (const pkg of buy.packages) {
      for (const d of pkg.daily) {
        const row = daily.get(d.day) || { day: d.day, impressions: 0, spend: 0, clicks: 0 };
        row.impressions += d.impressions;
        row.spend = round2(row.spend + d.spend);
        row.clicks += d.clicks;
        daily.set(d.day, row);
      }
    }
    return {
      media_buy_id: buy.media_buy_id,
      status: buy.status,
      is_final: buy.status === 'completed',
      totals: { ...totals, ctr: totals.impressions ? round2((totals.clicks / totals.impressions) * 10000) / 100 : 0 },
      by_package,
      daily_breakdown: [...daily.values()].sort((a, b) => a.day - b.day),
      days_elapsed: buy.start_day === null ? 0 : Math.min(Math.max(simDay - buy.start_day, 0), buy.flightDays),
      flight_days: buy.flightDays,
    };
  }

  function snapshot() {
    return {
      simDay: Math.min(simDay, activeFlightDays()),
      flightDays: activeFlightDays(),
      buys: [...mediaBuys.values()].map((buy) => ({
        media_buy_id: buy.media_buy_id,
        status: buy.status,
        revision: buy.revision,
        flight_days: buy.flightDays,
        packages: buy.packages.map((pkg) => ({
          package_id: pkg.package_id,
          product_name: pkg.product_name,
          delivery_type: pkg.delivery_type,
          budget: pkg.budget,
          bid_price: pkg.bid_price,
          pacing: pkg.pacing,
          paused: pkg.paused,
          impressions: pkg.delivered.impressions,
          spend: pkg.delivered.spend,
          goal_impressions: pkg.goal_impressions,
          delivery_status: pkg.delivery_status,
          creatives: pkg.creatives.length,
        })),
      })),
    };
  }

  function reset() {
    stopClock();
    mediaBuys.clear();
    simDay = 0;
    rng = seededRng(1337);
  }

  return {
    checkAvails,
    createMediaBuy,
    activate,
    update,
    assignCreative,
    report,
    snapshot,
    reset,
    getBuy: (mbId) => mediaBuys.get(mbId),
    get simDay() {
      return simDay;
    },
  };
}
