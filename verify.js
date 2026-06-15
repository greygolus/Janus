// Headless end-to-end check: runs the full scenario against a live stack
// (start.js must already be running) and asserts the protocol story played
// out — discovery, async approval, creative rejection + recovery,
// optimization, and final delivery.
//
//   node start.js     (terminal 1)
//   node verify.js    (terminal 2)

import { URLS } from './lib/config.js';

const fail = (msg) => {
  console.error(`  ✗ ${msg}`);
  process.exitCode = 1;
};
const ok = (msg) => console.log(`  ✓ ${msg}`);

console.log('Janus AdCP demo — end-to-end verification\n');

// 1. all services up
for (const [name, url] of Object.entries({ hub: URLS.hub, seller: URLS.seller, buyer: URLS.buyer })) {
  const res = await fetch(`${url}/healthz`).catch(() => null);
  if (!res?.ok) {
    console.error(`  ✗ ${name} not reachable at ${url} — run "node start.js" first`);
    process.exit(1);
  }
}
ok('hub, seller, and buyer are all up');

// 2. kick off a run
const run = await fetch(`${URLS.hub}/api/run`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({}),
});
if (run.status !== 202) {
  console.error(`  ✗ /api/run returned ${run.status}: ${await run.text()}`);
  process.exit(1);
}
ok('scenario started');

// 3. wait for completion (the full flight takes ~45s at demo speed)
const deadline = Date.now() + 120000;
let events = [];
let done = false;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 1500));
  events = (await (await fetch(`${URLS.hub}/api/events`)).json()).events;
  if (events.some((e) => e.kind === 'system' && e.title === 'scenario.error')) {
    fail(`scenario errored: ${events.find((e) => e.title === 'scenario.error').note}`);
    break;
  }
  if (events.some((e) => e.kind === 'system' && e.title === 'scenario.complete')) {
    done = true;
    break;
  }
}
if (!done && process.exitCode !== 1) fail('scenario did not complete within 120s');
if (done) ok(`scenario completed with ${events.length} events`);

// 4. assert the story
const wireTasks = events.filter((e) => e.kind === 'wire.request').map((e) => e.taskName);
const responses = events.filter((e) => e.kind === 'wire.response');
const expectTask = (t) => (wireTasks.includes(t) ? ok(`wire saw ${t}`) : fail(`missing wire task ${t}`));
['initialize', 'tools/list', 'sync_accounts', 'get_products', 'get_signals', 'list_creative_formats', 'create_media_buy', 'tasks/get', 'sync_creatives', 'get_media_buy_delivery', 'update_media_buy'].forEach(expectTask);

// full handshake: discovery file + onboarding + refine + signals
wireTasks.some((t) => t.includes('adagents'))
  ? ok('buyer fetched /.well-known/adagents.json (discovery)')
  : fail('no adagents.json discovery fetch');
const phaseKeys = events.filter((e) => e.kind === 'phase').map((e) => e.phase);
['discovery', 'onboarding', 'inventory', 'signals'].every((p) => phaseKeys.includes(p))
  ? ok('phases present: discovery → onboarding → inventory → signals')
  : fail(`missing handshake phases (saw: ${phaseKeys.join(', ')})`);
events.filter((e) => e.kind === 'wire.request' && e.taskName === 'get_products').length >= 2
  ? ok('get_products called in brief + refine modes')
  : fail('expected a refine pass (≥2 get_products calls)');
const sig = responses.find((e) => e.taskName === 'get_signals');
(sig?.data?.signals || []).length > 0
  ? ok(`get_signals returned ${sig.data.signals.length} first-party audience segments`)
  : fail('get_signals returned no segments');

const created = responses.find((e) => e.taskName === 'create_media_buy');
created?.data?.status === 'submitted'
  ? ok('create_media_buy returned status=submitted (async approval path)')
  : fail(`create_media_buy status was ${created?.data?.status}, expected submitted`);

events.some((e) => e.kind === 'wire.webhook')
  ? ok('seller pushed a task_status_changed webhook')
  : fail('no webhook event found');

const syncs = responses.filter((e) => e.taskName === 'sync_creatives');
const rejectedOnce = syncs.some((e) => (e.data.creatives || []).some((c) => c.status === 'rejected'));
const recoveredLater = syncs.some((e) => (e.data.creatives || []).every((c) => c.status === 'approved') && e.data.media_buy_status === 'active');
rejectedOnce ? ok('a creative was rejected by policy review') : fail('expected one creative rejection');
recoveredLater ? ok('buyer re-synced a compliant creative and the buy went active') : fail('media buy never went active after re-sync');

const updates = responses.filter((e) => e.taskName === 'update_media_buy');
updates.length === 1 && updates[0].data.status === 'completed'
  ? ok('buyer made exactly one mid-flight optimization (update_media_buy)')
  : fail(`expected 1 successful update_media_buy, saw ${updates.length}`);

const finalRep = [...responses].reverse().find((e) => e.taskName === 'get_media_buy_delivery');
const fd = finalRep?.data?.media_buy_deliveries?.[0];
if (!fd) fail('no final delivery report');
else {
  fd.status === 'completed' && fd.is_final ? ok('final delivery report is_final + completed') : fail(`final report status=${fd.status} is_final=${fd.is_final}`);
  const summaryEvt = events.find((e) => e.title === 'scenario.complete');
  const s = summaryEvt?.data?.summary;
  if (s) {
    const spentPct = (s.total_spend / 25000) * 100;
    spentPct > 95 ? ok(`delivered ${s.delivered_impressions.toLocaleString()} imps, spent ${spentPct.toFixed(1)}% of budget, blended eCPM $${s.blended_ecpm}`) : fail(`only ${spentPct.toFixed(1)}% of budget spent`);
    parseInt(s.goal_attainment) >= 100 ? ok(`goal attainment ${s.goal_attainment}`) : fail(`goal attainment only ${s.goal_attainment}`);
  }
  const display = fd.by_package?.find((p) => p.product_id === 'sr_display_companion');
  display && display.pacing_index >= 0.9 ? ok(`display recovered after optimization (final pacing ${display.pacing_index})`) : fail(`display pacing ended at ${display?.pacing_index}`);
}

console.log(process.exitCode === 1 ? '\nRESULT: FAIL' : '\nRESULT: PASS — full AdCP lifecycle verified');
