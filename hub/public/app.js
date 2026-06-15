/* Janus dashboard — renders the hub's event stream as a live, step-through
   view of two AdCP agents transacting. All UI state derives from one ordered
   event list, so "step mode" is just: reduce events[0..revealed) and render. */

'use strict';

const PHASES = [
  ['brief', 'Brief'], ['discovery', 'Discovery'], ['onboarding', 'Onboarding'],
  ['inventory', 'Inventory'], ['signals', 'Audience'], ['evaluation', 'Evaluation'],
  ['order', 'Order'], ['approval', 'Approval'], ['creatives', 'Creatives'],
  ['delivery', 'Delivery'], ['optimization', 'Optimization'], ['wrapup', 'Wrap-up'],
];

const DEFAULT_BRIEF =
  'Launch campaign for the EcoRide One commuter e-bike. Reach eco-conscious urban commuters in Chicago and New York with streaming CTV video as the lead channel and news-site display for frequency. Awareness goal: maximize quality reach over a 2-week flight. Premium, brand-safe environments only.';

// ───────────────────────────────────────────────────────────── utilities ──
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => '$' + Number(n ?? 0).toLocaleString(undefined, { maximumFractionDigits: 2 });
const num = (n) => Number(n ?? 0).toLocaleString();
const badge = (s) => `<span class="badge ${esc(String(s).toLowerCase().replace(/\s+/g, '_'))}">${esc(s)}</span>`;
const jsonBlock = (label, obj, key, openKeys) => obj === undefined || obj === null
  ? ''
  : `<details data-key="${esc(key)}" ${openKeys.has(key) ? 'open' : ''}><summary>${esc(label)}</summary><pre>${esc(JSON.stringify(obj, null, 2))}</pre></details>`;

// ──────────────────────────────────────────────────────────────── state ──
let allEvents = [];
let revealed = 0;
let stepMode = false;
let running = false;
const openKeys = new Set(); // which <details> the user expanded

function freshState() {
  return {
    phasesSeen: [], currentPhase: null,
    buyerLog: [], sellerLog: [],
    panels: { brief: null, plan: null, discovery: null, signals_buyer: null, eval: null, buy: null, creatives: null, monitor: null, optimizer: null, wrap: null, adagents: null, auth: null, accounts: null, catalog: null, signals: null, orderdesk: null, reporting: null, adserver: null },
    review: {}, // creative_id → review state
    wire: [], wireByRef: new Map(),
    lastNote: 'Waiting…', lastEvent: null,
    done: false, error: null, needsInput: null,
  };
}

function applyEvent(S, evt) {
  S.lastEvent = evt;
  if (evt.note) S.lastNote = evt.note;
  switch (evt.kind) {
    case 'phase':
      if (!S.phasesSeen.includes(evt.phase)) S.phasesSeen.push(evt.phase);
      S.currentPhase = evt.phase;
      S.wire.push({ type: 'sep', title: evt.title, note: evt.note });
      break;
    case 'thought': {
      const log = evt.lane === 'buyer' ? S.buyerLog : S.sellerLog;
      log.push({ title: evt.title, note: evt.note });
      break;
    }
    case 'state': {
      const p = evt.data?.panel;
      if (p === 'review') S.review[evt.data.data.creative_id] = evt.data.data;
      else if (p && p in S.panels) S.panels[p] = evt.data.data;
      break;
    }
    case 'wire.request': {
      const card = { type: 'card', ref: evt.ref, taskName: evt.taskName, dir: 'b2s', note: evt.note, compact: !!evt.compact, request: evt.data, response: null, status: null, ms: null };
      S.wire.push(card);
      S.wireByRef.set(evt.ref, card);
      break;
    }
    case 'wire.response': {
      const card = S.wireByRef.get(evt.ref);
      if (card) { card.response = evt.data; card.status = evt.data?.status || 'ok'; card.ms = evt.ms; }
      else S.wire.push({ type: 'card', ref: evt.ref, taskName: evt.taskName, dir: 's2b', note: evt.note, compact: !!evt.compact, request: null, response: evt.data, status: evt.data?.status || 'ok', ms: evt.ms });
      break;
    }
    case 'wire.webhook':
      S.wire.push({ type: 'card', webhook: true, ref: evt.ref, taskName: evt.taskName, dir: 's2b', note: evt.note, request: null, response: evt.data?.body, status: evt.data?.body?.status || 'completed' });
      break;
    case 'system':
      if (evt.title === 'scenario.complete') S.done = true;
      if (evt.title === 'scenario.error') S.error = evt.note;
      if (evt.title === 'scenario.input_required') S.needsInput = evt.note;
      break;
  }
  return S;
}

const reduceUpTo = (n) => allEvents.slice(0, n).reduce(applyEvent, freshState());

// ──────────────────────────────────────────────────────────── renderers ──
function renderPhaseStrip(S) {
  $('#phase-strip').innerHTML = PHASES.map(([key, label]) => {
    const cls = key === S.currentPhase && !S.done ? 'now' : S.phasesSeen.includes(key) ? 'done' : '';
    return `<span class="phase-chip ${cls}">${esc(label)}</span>`;
  }).join('');
}

function renderLog(el, lines, idleText) {
  el.innerHTML = lines.length
    ? lines.slice(-60).map((l) => `<div class="log-line"><b>${esc(l.title)}</b><span>${esc(l.note)}</span></div>`).join('')
    : `<em>${idleText}</em>`;
  el.scrollTop = el.scrollHeight;
}

const kv = (pairs) => `<dl class="kv">${pairs.filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;

function pacingBar(spend, budget, pacing) {
  const pct = Math.min(100, (spend / budget) * 100);
  const cls = pacing >= 0.9 ? '' : pacing >= 0.7 ? 'warn' : 'bad';
  return `<div class="bar"><i class="${cls}" style="width:${pct}%"></i></div>`;
}
const pacingBadge = (p) => `<span class="badge ${p >= 0.9 ? 'ok' : p >= 0.7 ? 'working' : 'failed'}">pace ${Number(p).toFixed(2)}</span>`;

function renderPanels(S) {
  const P = S.panels;

  $('#brief-out').innerHTML = P.brief ? kv([
    ['Advertiser', esc(P.brief.advertiser)], ['Product', esc(P.brief.product)],
    ['Budget', `${money(P.brief.budget)} <span style="color:var(--dim)">(${esc(P.brief.budget_source || 'form field')})</span>`],
    ['Flight', `${P.brief.flight_days} days`], ['PO', esc(P.brief.po_number)],
  ]) : '';

  $('#panel-plan .body').innerHTML = P.plan ? kv([
    ['Channels', P.plan.channels.map(esc).join(' + ')],
    ['Split', `CTV ${money(P.plan.budgets.ctv)} · Display ${money(P.plan.budgets.display)}`],
    ['CPM targets', `CTV ≤ $${P.plan.target_cpm.ctv} · Display ≤ $${P.plan.target_cpm.display}`],
    ['Goal', `≥ ${num(P.plan.goal_impressions)} impressions`],
    ['Geo', P.plan.geo.map(esc).join(', ')],
    ['Display targeting', P.plan.display_targeting ? badge(P.plan.display_targeting === 'national' ? 'national' : 'geo') : undefined],
    ['Unplaced', P.plan.unplaced > 0 ? `<span style="color:var(--warn)">${money(P.plan.unplaced)} beyond seller capacity</span>` : undefined],
    ['KPI', esc(P.plan.kpi)],
  ]) : '<em>—</em>';

  $('#panel-eval .body').innerHTML = P.eval ? `<table><tr><th>Product</th><th>Score</th><th>Verdict</th></tr>${P.eval.rows.map((r) => `
    <tr><td><b>${esc(r.name)}</b><br/><span style="color:var(--dim);font-size:10.5px">${esc(r.reasons.slice(0, 3).join(' · '))}</span></td>
    <td style="font-family:var(--mono)">${r.score}</td><td>${badge(r.verdict)}</td></tr>`).join('')}</table>` : '<em>—</em>';

  $('#panel-buy .body').innerHTML = P.buy ? kv([
    ['Status', badge(P.buy.status)], ['Media buy', `<code>${esc(P.buy.media_buy_id || '—')}</code>`],
    ['Task', P.buy.task_id ? `<code>${esc(P.buy.task_id)}</code>` : undefined],
    ['PO', esc(P.buy.po_number)], ['Revision', P.buy.revision],
    ['Creative deadline', P.buy.creative_deadline ? esc(P.buy.creative_deadline.slice(0, 16).replace('T', ' ')) : undefined],
  ]) + (P.buy.packages ? `<table><tr><th>Package</th><th>Budget</th><th>Bid</th></tr>${P.buy.packages.map((p) => `
    <tr><td>${esc(p.role || p.product_id)}<br/><code style="font-size:10px">${esc(p.package_id)}</code></td>
    <td style="font-family:var(--mono)">${money(p.budget)}</td>
    <td style="font-family:var(--mono)">${p.bid_price ? money(p.bid_price) : 'fixed'}</td></tr>`).join('')}</table>` : '') : '<em>—</em>';

  $('#panel-creatives .body').innerHTML = P.creatives ? P.creatives.library.map((c) => `
    <div style="margin-bottom:7px">
      <b style="font-size:12px">${esc(c.name)}</b><br/>
      <code style="font-size:10px">${esc(c.format_id)}</code> ${badge(c.status)}
      ${c.rejection ? `<div style="color:var(--bad);font-size:11px;margin-top:2px">✗ ${esc(c.rejection.code)}: ${esc(c.rejection.message)}</div>` : ''}
    </div>`).join('') : '<em>—</em>';

  $('#panel-monitor .body').innerHTML = P.monitor ? `
    <div class="metric-row">
      <div class="metric"><b>${P.monitor.sim_day}/${P.monitor.flight_days}</b><span>flight day</span></div>
      <div class="metric"><b>${num(P.monitor.totals.impressions)}</b><span>impressions</span></div>
      <div class="metric"><b>${money(P.monitor.totals.spend)}</b><span>spend</span></div>
      <div class="metric"><b>${badge(P.monitor.status)}</b><span>status</span></div>
    </div>
    ${P.monitor.packages.map((p) => `
      <div style="margin-top:6px"><b style="font-size:12px">${esc(p.role)}</b> ${pacingBadge(p.pacing_index)}
        <span style="float:right;font-family:var(--mono);font-size:11px">${money(p.spend)} / ${money(p.budget)}</span>
        ${pacingBar(p.spend, p.budget, p.pacing_index)}
        <span style="color:var(--dim);font-size:10.5px">${num(p.impressions)} imps · eCPM ${money(p.effective_cpm)}${p.clicks ? ` · ${num(p.clicks)} clicks` : ''}</span>
      </div>`).join('')}` : '<em>—</em>';

  $('#panel-optimizer .body').innerHTML = P.optimizer ? P.optimizer.decisions.map((d) => kv([
    ['Day', d.day], ['Finding', esc(d.finding)], ['Diagnosis', esc(d.diagnosis)], ['Action', `<code>${esc(d.action)}</code>`],
  ])).join('<hr style="border-color:var(--line)"/>') : '<em>— no intervention needed yet</em>';

  $('#panel-wrap .body').innerHTML = P.wrap ? `
    <div class="metric-row">
      <div class="metric"><b>${num(P.wrap.delivered_impressions)}</b><span>impressions</span></div>
      <div class="metric"><b>${esc(P.wrap.goal_attainment)}</b><span>of goal</span></div>
      <div class="metric"><b>${money(P.wrap.total_spend)}</b><span>spend</span></div>
      <div class="metric"><b>${money(P.wrap.blended_ecpm)}</b><span>blended eCPM</span></div>
    </div>
    ${kv([
      ...(P.wrap.packages || []).map((p) => [p.role, `${num(p.impressions)} imps · eCPM ${money(p.ecpm)} · ${esc(p.detail)}`]),
      ['Audience', esc(P.wrap.audience)],
      ['Optimization', esc(P.wrap.optimization)],
      ['Unplaced', P.wrap.unplaced_budget > 0 ? `<span style="color:var(--warn)">${money(P.wrap.unplaced_budget)} (beyond seller capacity — flagged up front)</span>` : undefined],
    ])}` : '<em>—</em>';

  // Buyer · seller discovery (adagents.json)
  $('#panel-discovery .body').innerHTML = P.discovery ? kv([
    ['Publisher', esc(P.discovery.publisher)],
    ['Authorized agent', `<code>${esc(P.discovery.agent_url)}</code>`],
    ['Authorized for', esc(P.discovery.authorized_for)],
    ['Protocols', (P.discovery.protocols || []).map((x) => badge(x)).join(' ')],
    ['Properties', (P.discovery.properties || []).map((p) => `${esc(p.name)} <span style="color:var(--dim)">(${esc(p.property_type)})</span>`).join('<br/>')],
  ]) : '<em>—</em>';

  // Buyer · chosen audience signals
  $('#panel-signals-buyer .body').innerHTML = P.signals_buyer ? `
    <div style="color:var(--dim);font-size:11px;margin-bottom:4px">Provider: ${esc(P.signals_buyer.provider)}</div>
    ${(P.signals_buyer.all || []).map((s) => `
      <div style="margin-bottom:5px;${s.chosen ? '' : 'opacity:0.5'}">
        <b style="font-size:12px">${esc(s.name)}</b> ${s.chosen ? badge('selected') : badge('available')}<br/>
        <span style="color:var(--dim);font-size:10.5px">+$${esc(s.uplift)} CPM · ${num(Math.round((s.households || 0) / 1e6 * 10) / 10)}M households</span>
      </div>`).join('')}` : '<em>—</em>';

  $('#panel-auth .body').innerHTML = P.auth ? kv([
    ['Principal', esc(P.auth.agent)], ['On behalf of', esc(P.auth.advertiser)],
    ['Account', `<code>${esc(P.auth.account_id)}</code>`], ['Token', `<code>${esc(P.auth.token_masked)}</code>`],
    ['Context', `<code>${esc(P.auth.context_id)}</code>`],
  ]) : '<em>—</em>';

  // Seller · adagents.json
  $('#panel-adagents .body').innerHTML = P.adagents ? kv([
    ['Publisher', esc(P.adagents.publisher?.name)],
    ['Authorized agents', (P.adagents.authorized_agents || []).map((a) => `<code style="font-size:10px">${esc(a.url)}</code> ${(a.protocols || []).map(badge).join(' ')}`).join('<br/>')],
    ['Properties', (P.adagents.properties || []).map((p) => `${esc(p.name)} <span style="color:var(--dim)">(${esc(p.property_type)})</span>`).join('<br/>')],
    ['Updated', P.adagents.last_updated ? esc(P.adagents.last_updated.slice(0, 10)) : undefined],
  ]) : '<em>—</em>';

  // Seller · account onboarding
  $('#panel-accounts .body').innerHTML = P.accounts ? kv([
    ['Account', `<code>${esc(P.accounts.account_id)}</code>`], ['Status', badge(P.accounts.status)],
    ['Brand', esc(P.accounts.brand?.name || P.accounts.brand?.domain)],
    ['Operator', esc(P.accounts.operator?.name)],
    ['Billing', P.accounts.billing ? `${esc(P.accounts.billing.terms)} · ${esc(P.accounts.billing.currency)}` : undefined],
    ['Protocols', (P.accounts.authorized_protocols || []).map(badge).join(' ')],
  ]) : '<em>—</em>';

  // Seller · audience platform (first-party signals)
  $('#panel-signals .body').innerHTML = P.signals ? `
    <div style="color:var(--dim);font-size:11px;margin-bottom:4px">${esc(P.signals.provider)} · spec: “${esc((P.signals.signal_spec || '').slice(0, 50))}…”</div>
    ${(P.signals.signals || []).map((s) => `
      <div style="margin-bottom:6px">
        <b style="font-size:12px">${esc(s.name)}</b><br/>
        <span style="color:var(--dim);font-size:10.5px">${esc(s.relevance)} · +$${esc(s.pricing_options?.[0]?.price)} CPM · ${num(s.coverage_forecast?.households)} HH</span>
      </div>`).join('') || '<em>no segment matched</em>'}` : '<em>—</em>';

  $('#panel-catalog .body').innerHTML = P.catalog ? P.catalog.products.map((p) => `
    <div style="margin-bottom:6px;${p.matched ? '' : 'opacity:0.45'}">
      <b style="font-size:12px">${esc(p.name)}</b> ${p.matched ? badge('matched') : badge('filtered')}<br/>
      <span style="color:var(--dim);font-size:11px">${esc(p.channel)} · ${esc(p.delivery_type)} · ${esc(p.price)}</span>
    </div>`).join('')
    + (P.catalog.refine?.length ? `<div style="color:var(--wire);font-size:10.5px;margin-top:4px">↻ refine applied: ${esc(P.catalog.refine.map((r) => (typeof r === 'string' ? r : r.instruction)).join('; ')).slice(0, 160)}</div>` : '')
    + (P.catalog.diagnostics?.length ? `<div style="color:var(--dim);font-size:10.5px;margin-top:4px">${P.catalog.diagnostics.map(esc).join('<br/>')}</div>` : '') : '<em>—</em>';

  $('#panel-orderdesk .body').innerHTML = P.orderdesk ? (P.orderdesk.stage === 'avails'
    ? `<b style="font-size:12px">Avails check</b><table><tr><th>Product</th><th>Requested</th><th>Available</th></tr>${P.orderdesk.avails.map((a) => `
        <tr><td><code style="font-size:10px">${esc(a.product_id)}</code></td>
        <td style="font-family:var(--mono)">${a.requested_impressions ? num(a.requested_impressions) : 'auction'}</td>
        <td style="font-family:var(--mono)">${num(a.available_impressions)} ${a.ok ? '✓' : '✗'}</td></tr>`).join('')}</table>`
    : kv([
        ['Stage', badge(P.orderdesk.stage)], ['Task', `<code>${esc(P.orderdesk.task_id)}</code>`],
        ['PO', esc(P.orderdesk.po_number)], ['Total', money(P.orderdesk.total_budget)],
        ['Media buy', P.orderdesk.media_buy_id ? `<code>${esc(P.orderdesk.media_buy_id)}</code>` : undefined],
      ])) : '<em>— no orders pending</em>';

  const reviews = Object.values(S.review);
  $('#panel-review .body').innerHTML = reviews.length ? reviews.map((r) => `
    <div style="margin-bottom:8px">
      <b style="font-size:12px">${esc(r.name)}</b> ${badge(r.status)}<br/>
      <span style="font-size:10.5px;color:var(--dim)">${r.checks.map((c) => `${c.pass ? '✓' : '<span style="color:var(--bad)">✗</span>'} ${esc(c.check)}`).join(' · ')}</span>
      ${r.rejection ? `<div style="color:var(--bad);font-size:11px;margin-top:2px">${esc(r.rejection.code)} — ${esc(r.rejection.message)}</div>` : ''}
    </div>`).join('') : '<em>—</em>';

  $('#panel-adserver .body').innerHTML = P.adserver ? `
    <div class="metric-row">
      <div class="metric"><b>${P.adserver.simDay}/${P.adserver.flightDays}</b><span>sim day</span></div>
      <div class="metric"><b>${P.adserver.buys.length}</b><span>media buys</span></div>
    </div>
    ${P.adserver.buys.map((b) => `
      <div style="margin-top:4px"><code style="font-size:10.5px">${esc(b.media_buy_id)}</code> ${badge(b.status)} <span style="color:var(--dim);font-size:10.5px">rev ${b.revision}</span></div>
      ${b.packages.map((p) => `
        <div style="margin:5px 0 0 6px">
          <span style="font-size:11.5px"><b>${esc(p.product_name)}</b></span>
          <span style="float:right;font-family:var(--mono);font-size:10.5px">${money(p.spend)} / ${money(p.budget)}</span>
          ${pacingBar(p.spend, p.budget, 1)}
          <span style="color:var(--dim);font-size:10.5px">
            ${num(p.impressions)}${p.goal_impressions ? ` / ${num(p.goal_impressions)} goal` : ''} imps
            · ${esc(p.delivery_type)} ${p.bid_price ? `· bid ${money(p.bid_price)}` : ''} · ${esc(p.pacing)} ${badge(p.delivery_status)}
            · ${p.creatives} creative${p.creatives === 1 ? '' : 's'}
          </span>
        </div>`).join('')}`).join('')}` : '<em>— no line items yet</em>';

  $('#panel-reporting .body').innerHTML = P.reporting ? kv([
    ['Media buys', P.reporting.media_buy_count],
    ['Impressions', num(P.reporting.aggregated_totals.impressions)],
    ['Spend', money(P.reporting.aggregated_totals.spend)],
    ['Clicks', num(P.reporting.aggregated_totals.clicks)],
    ['As of sim day', `${P.reporting.sim_day}/${P.reporting.flight_days}`],
  ]) : '<em>—</em>';
}

function renderWire(S) {
  const feed = $('#wire-feed');
  if (!S.wire.length) {
    feed.innerHTML = '<p class="wire-empty">Protocol traffic will appear here.<br/>Buyer → seller calls, seller → buyer responses &amp; webhooks.</p>';
    return;
  }
  feed.innerHTML = S.wire.map((item, i) => {
    if (item.type === 'sep') return `<div class="phase-sep">${esc(item.title)}</div>`;
    const key = item.ref || `w${i}`;
    const dirLabel = item.webhook
      ? '<span class="dir s2b">SELLER ⇒ BUYER · HTTP POST</span>'
      : item.dir === 'b2s'
        ? '<span class="dir b2s">BUYER → SELLER</span>'
        : '<span class="dir s2b">SELLER → BUYER</span>';
    const status = item.status
      ? badge(item.status)
      : '<span class="spinner" title="awaiting response"></span>';
    return `<div class="wire-card ${item.webhook ? 'webhook' : item.dir} ${item.compact ? 'compact' : ''}">
      <div class="wire-top">${dirLabel}<span class="task-name">${esc(item.taskName)}</span>${status}${item.ms ? `<span class="lat">${item.ms} ms</span>` : ''}</div>
      ${item.note && !item.compact ? `<div class="wire-note">${esc(item.note)}</div>` : ''}
      ${jsonBlock(item.webhook ? 'webhook payload' : 'request', item.webhook ? item.response : item.request, key + ':req', openKeys)}
      ${item.webhook ? '' : jsonBlock('response', item.response, key + ':res', openKeys)}
    </div>`;
  }).join('');
}

function highlightActive(S) {
  document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
  const evt = S.lastEvent;
  if (!evt) return;
  const map = { brief: 'panel-brief', plan: 'panel-plan', discovery: 'panel-discovery', signals_buyer: 'panel-signals-buyer', eval: 'panel-eval', buy: 'panel-buy', creatives: 'panel-creatives', monitor: 'panel-monitor', optimizer: 'panel-optimizer', wrap: 'panel-wrap', adagents: 'panel-adagents', auth: 'panel-auth', accounts: 'panel-accounts', catalog: 'panel-catalog', signals: 'panel-signals', orderdesk: 'panel-orderdesk', review: 'panel-review', adserver: 'panel-adserver', reporting: 'panel-reporting' };
  let target = null;
  if (evt.kind === 'state') target = map[evt.data?.panel];
  else if (evt.kind === 'thought') target = evt.lane === 'buyer' ? 'panel-buyer-log' : 'panel-seller-log';
  if (target) document.getElementById(target)?.classList.add('active');
}

function render() {
  const S = reduceUpTo(revealed);
  renderPhaseStrip(S);
  renderLog($('#panel-buyer-log .body'), S.buyerLog, 'idle — run the scenario');
  renderLog($('#panel-seller-log .body'), S.sellerLog, 'idle — waiting for a buyer');
  renderPanels(S);
  renderWire(S);
  highlightActive(S);

  $('#step-pos').textContent = `${revealed}/${allEvents.length}`;
  $('#btn-prev').disabled = revealed === 0;
  $('#btn-start').disabled = revealed === 0;
  $('#btn-next').disabled = revealed >= allEvents.length;
  $('#btn-end').disabled = revealed >= allEvents.length;

  if (!allEvents.length) {
    $('#explain-text').innerHTML = mode === 'replay'
      ? 'Recorded run of two AdCP agents transacting a $25k campaign. Press <b>▶ Replay recorded run</b> — or check <b>Step mode</b> first to advance every message yourself (←/→ keys).'
      : 'Press <b>▶ Run scenario</b> to watch two agents transact a $25k campaign over AdCP — or enable <b>Step mode</b> first to walk through every message yourself.';
  } else {
    const note = S.error
      ? `⚠ ${S.error}`
      : S.needsInput
        ? S.needsInput
        : S.done && revealed === allEvents.length
          ? `✅ Scenario complete — ${S.lastNote}`
          : S.lastNote;
    $('#explain-text').textContent = note;
  }
  $('#explain-bar .tag').style.color = S.error ? 'var(--bad)' : S.needsInput ? 'var(--warn)' : S.done ? 'var(--ok)' : 'var(--wire)';

  if (S.done || S.error || S.needsInput) setRunning(false);

  // keep the wire pinned to the latest message
  const wireCol = $('#col-wire');
  wireCol.scrollTop = wireCol.scrollHeight;
}

// ─────────────────────────────────────────────────────────────── events ──
function setRunning(on) {
  running = on;
  const btn = $('#btn-run');
  btn.disabled = on;
  btn.textContent = on
    ? (mode === 'replay' ? '⏳ Replaying…' : '⏳ Running…')
    : (mode === 'replay' ? '▶ Replay recorded run' : '▶ Run scenario');
}

function onNewEvent(evt) {
  allEvents.push(evt);
  if (!stepMode) revealed = allEvents.length;
  render();
}

function resetLocal() {
  allEvents = [];
  revealed = 0;
  openKeys.clear();
  setRunning(false);
  render();
}

// ── mode bootstrap ────────────────────────────────────────────────────────
// 'live'   — local start.js stack: SSE from the hub, Run actually runs agents.
// 'replay' — static hosting (Vercel/GitHub Pages) or the single-file build:
//            no servers, so we replay a recorded run (window.__JANUS_EVENTS__
//            if embedded, otherwise events.json) with its original cadence.
let mode = 'live';
let recorded = [];
let replayTimer = null;

function initLive() {
  const es = new EventSource('/events');
  es.addEventListener('backlog', (e) => {
    allEvents = JSON.parse(e.data).events || [];
    revealed = stepMode ? Math.min(revealed, allEvents.length) : allEvents.length;
    const S = reduceUpTo(allEvents.length);
    if (S.phasesSeen.length && !S.done && !S.error) setRunning(true);
    render();
  });
  es.addEventListener('evt', (e) => onNewEvent(JSON.parse(e.data)));
  es.addEventListener('reset', () => resetLocal());
  es.onerror = () => { $('#explain-text').textContent = '⚠ Lost connection to the hub — is start.js still running? Retrying…'; };
}

function enterReplayUi(sourceLabel) {
  document.querySelector('.brand p').textContent = `AdCP programmatic · buyer ⇄ seller · recorded replay (${sourceLabel})`;
  $('#btn-run').textContent = '▶ Replay recorded run';
  $('#inp-brief').disabled = true;
  $('#inp-budget').disabled = true;
  const hint = document.querySelector('.hint');
  if (hint) hint.innerHTML = 'This is a <b>recording of a real run</b> (brief locked). To run it live with your own brief: clone the project and <code>node start.js</code>.';
  $('#explain-text').innerHTML = 'Recorded run of two AdCP agents transacting a $25k campaign. Press <b>▶ Replay recorded run</b> — or check <b>Step mode</b> first to advance every message yourself (←/→ keys).';
}

function stopReplay() {
  if (replayTimer) clearTimeout(replayTimer);
  replayTimer = null;
}

// Step-mode replay: load the whole recording at once and let the user walk it.
function loadAllRecorded() {
  stopReplay();
  allEvents = recorded.slice();
  revealed = 0;
  openKeys.clear();
  setRunning(false);
  render();
}

function startReplay() {
  stopReplay();
  allEvents = [];
  revealed = 0;
  openKeys.clear();
  setRunning(true);
  render();
  let i = 0;
  const tick = () => {
    if (i >= recorded.length) { replayTimer = null; return; }
    const evt = recorded[i];
    const next = recorded[i + 1];
    onNewEvent(evt);
    i += 1;
    // keep the original rhythm, but cap long waits (order-desk approval etc.)
    if (next) replayTimer = setTimeout(tick, Math.min(Math.max(next.ts - evt.ts, 40), 1400));
  };
  tick();
}

async function bootstrap() {
  $('#inp-brief').value = DEFAULT_BRIEF;
  if (Array.isArray(window.__JANUS_EVENTS__)) {
    mode = 'replay';
    recorded = window.__JANUS_EVENTS__;
    enterReplayUi('single-file demo');
    return;
  }
  const forcedReplay = new URLSearchParams(location.search).has('replay');
  if (!forcedReplay) {
    try {
      const r = await fetch('/healthz', { cache: 'no-store' });
      if (r.ok && (await r.json()).ok) { initLive(); return; }
    } catch { /* no live hub — fall through to replay */ }
  }
  mode = 'replay';
  try {
    const r = await fetch('events.json', { cache: 'no-store' });
    if (!r.ok) throw new Error('no recording');
    recorded = (await r.json()).events || [];
    enterReplayUi('hosted demo');
  } catch {
    $('#explain-text').textContent = '⚠ No live hub and no events.json recording found. Locally: node start.js. To refresh the recording: node record.js.';
  }
}

// ───────────────────────────────────────────────────────────── controls ──
$('#btn-run').addEventListener('click', async () => {
  if (mode === 'replay') {
    if (stepMode) loadAllRecorded();
    else startReplay();
    return;
  }
  setRunning(true);
  resetLocalKeepRunning();
  const res = await fetch('/api/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ brief: $('#inp-brief').value.trim(), budget: Number($('#inp-budget').value) || 25000 }),
  }).catch(() => null);
  if (!res || !res.ok) {
    $('#explain-text').textContent = '⚠ Could not start the scenario — check that all three services are up.';
    setRunning(false);
  }
});
function resetLocalKeepRunning() {
  allEvents = [];
  revealed = 0;
  openKeys.clear();
  render();
}

$('#btn-reset').addEventListener('click', async () => {
  if (mode === 'replay') { stopReplay(); resetLocal(); enterReplayUi('ready'); return; }
  await fetch('/api/reset', { method: 'POST' }).catch(() => {});
  resetLocal();
});

$('#chk-step').addEventListener('change', (e) => {
  stepMode = e.target.checked;
  $('#step-controls').classList.toggle('hidden', !stepMode);
  if (stepMode && mode === 'replay' && !allEvents.length && recorded.length) loadAllRecorded();
  else if (!stepMode) { revealed = allEvents.length; render(); }
});
$('#btn-next').addEventListener('click', () => { revealed = Math.min(revealed + 1, allEvents.length); render(); });
$('#btn-prev').addEventListener('click', () => { revealed = Math.max(revealed - 1, 0); render(); });
$('#btn-start').addEventListener('click', () => { revealed = 0; render(); });
$('#btn-end').addEventListener('click', () => { revealed = allEvents.length; render(); });
document.addEventListener('keydown', (e) => {
  if (!stepMode || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT') return;
  if (e.key === 'ArrowRight') $('#btn-next').click();
  if (e.key === 'ArrowLeft') $('#btn-prev').click();
});

$('#btn-how').addEventListener('click', () => $('#how-dialog').showModal());

// remember which JSON <details> the user opened across re-renders
$('#wire-feed').addEventListener('toggle', (e) => {
  const key = e.target.dataset?.key;
  if (!key) return;
  if (e.target.open) openKeys.add(key);
  else openKeys.delete(key);
}, true);

bootstrap().then(render);
