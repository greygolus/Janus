# Janus — AdCP Buyer ⇄ Seller Agents

Two autonomous programmatic-advertising agents that transact with each other over
**AdCP (Ad Context Protocol)** — plus a live dashboard that shows every message,
every internal system, and every decision, step by step.

- **Janus Buyer Agent** (`:4002`) — works for the advertiser *Voltaic Cycles*. Plans a
  campaign from a natural-language brief, discovers inventory, negotiates an insertion
  order, manages creatives, monitors delivery, and optimizes mid-flight.
- **Meridian Sales Agent** (`:4001`) — works for the publisher *Meridian Media Group*.
  Exposes the AdCP media-buy tasks, interprets briefs against its catalog, runs avails
  checks, routes guaranteed orders through a human-approval desk, reviews creatives
  against ad policy, and serves the flight from a simulated ad server.
- **Hub / Dashboard** (`:4000`) — pure observability. Both agents report telemetry to
  it; the browser renders the conversation as a three-column live view with a
  **step mode** that walks the entire transaction one event at a time.

No npm dependencies. Everything is plain Node (≥18) and vanilla browser JS.

> **Is there an AI model inside?** Optionally — **Gemma 3 (local, free) parses the
> brief** when an [Ollama](https://ollama.com) server is running (`buyer/llm.js`,
> constrained JSON-schema decoding, so it can't return malformed plans). Without
> Ollama the agents fall back to deterministic rules automatically, and everything
> else (scoring matrix, policy checks, seeded delivery sim) stays rule-based and
> reproducible. The buyer's log always names the engine: "Brief parsed by Gemma
> (gemma3:4b, local via Ollama)" vs "…by rules parser". Setup: install Ollama, then
> `ollama pull gemma3:4b`. Config: `LLM_BASE_URL`, `LLM_MODEL`, `LLM_DISABLE=1`.
> AdCP itself is model-agnostic — the other seam (product ranking, optimization
> rationale) is marked in `buyer/agent.js` and `seller/catalog.js` (`matchProducts`).

## Quickstart

```powershell
node start.js          # boots seller, buyer, and dashboard
# open http://127.0.0.1:4000  → press “▶ Run scenario”
# (or check “Step mode” first to advance every message yourself, ←/→ keys work)

node verify.js         # optional: headless end-to-end check of the whole lifecycle
```

The default scenario: **$25,000, 14-day flight** (1 simulated day ≈ 1.1 s, so a full
run takes ~45 s). The brief is editable in the dashboard before you press Run — it
travels verbatim inside `get_products`.

**The brief is the steering wheel** — the buyer agent parses the brief text itself
([buyer/planner.js](buyer/planner.js)), so you drive the whole buy by typing:

| You write… | The agent does… |
|---|---|
| `3 weeks`, `10 days`, `one month` | sets the IO flight dates (seller derives its flight from them) |
| `$40k budget`, `$1.2m` | budget from text — overrides the form field |
| `Los Angeles and Seattle` | metro targeting overlays (Nielsen DMA codes, 16 metros known) |
| `nationwide` / no city named | national targeting |
| `display only`, `no display`, `70% ctv` | channel selection and split |
| `keep CPM under $14` | efficiency KPI, tracked in the wrap-up |
| `2 million impressions` | explicit reach goal, with an honesty note if the budget can't buy it |

Every extracted parameter is shown in the buyer's reasoning log ("Brief parsed by
&lt;engine&gt; — N parameters understood"). With Ollama running, Gemma does the parsing and
also handles phrasings the rules can't ("a fortnight in the Windy City"); otherwise
the deterministic rules parser takes over seamlessly.

**Any budget works** — the buyer adapts its plan to what the inventory can actually
absorb: below CTV minimums it goes display-only ($2k); mid budgets trigger
minimum-spend repair ($12k → CTV raised to its $10k floor); large display budgets
widen targeting metro → national ($250k); and beyond the seller's total flight
capacity it places the maximum and flags the remainder as **unplaced**,
explaining that production buyers would split across additional sellers. Budgets
under every product minimum (< $1k) are declined with a clear message.

**The brief is the steering wheel.** The agent parses the text and everything it
finds drives the actual buy — the flight length lands on the insertion order as
`start_time`/`end_time` (the seller derives its flight from those dates), cities
become DMA targeting overlays, and budgets written in the brief override the form
field. Phase 1 shows a "Brief parsed — N parameters understood" line listing
exactly what it read. Supported phrases:

| You write… | The agent does… |
|---|---|
| `3 weeks`, `10 days`, `two-week flight`, `1 month` | sets the flight (3–56 days; IO dates carry it) |
| `$40k`, `budget of 30,000`, `$1.2m` | sets the budget (overrides the form field) |
| `Los Angeles and Seattle`, `NYC`, `Miami`… (~16 metros) | metro DMA targeting overlays |
| `nationwide` / no cities mentioned | national (US) targeting |
| `display only`, `ctv only`, `no display`, `podcast` | channel selection (audio surfaces a no-asset warning) |
| `70/30`, `70% ctv`, `30% display` | budget split |
| `keep CPM under $14`, `max $20 cpm` | blended eCPM target (KPI scored against it) |
| `2 million impressions`, `500k impressions` | explicit reach goal (attainment reported against it, with an honesty note if the budget can't buy it) |

The parser is deliberately rule-based (`buyer/planner.js`) so the demo stays free,
offline, and reproducible — it's the exact seam where an LLM would slot in for
open-ended understanding, with the same output contract.

## Sharing the demo

The dashboard has two modes. **Live mode** (local `start.js`) runs the real agents.
**Replay mode** kicks in automatically wherever there are no servers — static hosting
or the single-file build — and plays back a recorded run with the original cadence,
including full step mode. Three ways to share:

| Artifact | How | Needs |
|---|---|---|
| `dist/Janus-AdCP-Demo.html` | `node build-share.js` → send the one file | nothing — double-click, any browser |
| Static hosting (Vercel etc.) | deploy repo; `vercel.json` serves `hub/public` | a browser |
| Full live demo | clone repo → `Run-Janus.bat` (or `node start.js`) | Node 18+ |

To refresh the recording after changing the scenario: `node start.js`, then
`node record.js` (writes `hub/public/events.json`), then `node build-share.js`.

## Architecture

```
 BUYER SIDE (:4002)                    THE WIRE                     SELLER SIDE (:4001)
┌───────────────────────┐                                       ┌───────────────────────┐
│  Janus Buyer Agent    │   AdCP tasks over MCP (JSON-RPC/HTTP) │  Meridian Sales Agent │
│  ┌─────────────────┐  │                                       │  ┌─────────────────┐  │
│  │ Planner         │  │  ── initialize / tools/list ──────▶   │  │ Gateway (auth)  │  │
│  │ Evaluator       │  │  ── get_products ─────────────────▶   │  │ Product catalog │  │
│  │ Buy manager     │  │  ── create_media_buy ─────────────▶   │  │ Order desk      │  │
│  │ Creative library│  │  ── tasks/get (poll) ─────────────▶   │  │ Creative review │  │
│  │ Delivery monitor│  │  ◀─ webhook: task_status_changed ──   │  │ Ad server       │  │
│  │ Optimizer       │  │  ── sync_creatives ───────────────▶   │  │ Reporting       │  │
│  └─────────────────┘  │  ── get_media_buy_delivery ───────▶   │  └─────────────────┘  │
│  /webhooks/adcp       │  ── update_media_buy ─────────────▶   │  /mcp                 │
└───────────┬───────────┘                                       └───────────┬───────────┘
            │                 telemetry (fire-and-forget)                   │
            └───────────────────────▶  HUB :4000  ◀─────────────────────────┘
                                  SSE → dashboard
```

Three processes' worth of services run in one `node start.js` for convenience, but the
agents talk to each other over **real localhost HTTP** — everything in the dashboard's
wire column is genuine network traffic, not a mock.

## The scenario, step by step

This is exactly what the dashboard plays back (step mode shows the same sequence one
event at a time). Phase numbers match the panel numbers in the UI.

### 1 · Brief (buyer-internal)
The advertiser hands the buyer agent a goal: *"Launch the EcoRide One e-bike to urban
commuters in Chicago + NYC, CTV lead + display support, awareness, premium only."*
The planner derives a media plan: **60/40 CTV-display split ($15k/$10k), ≥1.56M
impressions at ≤$16 blended eCPM, DMAs 602 + 501.**

### 2 · Discovery (first wire contact)
1. `initialize` — MCP handshake.
2. `tools/list` — capability discovery: does this seller support the tasks I need?
3. `get_products` — the brief travels **as natural language**, plus structured filters:

```json
{ "buying_mode": "brief",
  "brief": "Launch campaign for the EcoRide One commuter e-bike. Reach eco-conscious urban commuters…",
  "brand": { "name": "Voltaic Cycles", "domain": "voltaiccycles.example" },
  "filters": { "channels": ["ctv", "display"], "countries": ["US"],
               "budget_range": { "currency": "USD", "max": 25000 } } }
```

The **seller** interprets the brief against its own catalog (the buyer never needs the
publisher's taxonomy) and returns 4 matching products with `brief_relevance`
explanations, pricing options (fixed CPM or auction floor + `price_guidance`), and
excludes the podcast product via `filter_diagnostics`.

### 3 · Evaluation (buyer-internal)
The evaluator scores every product on channel fit, delivery type vs role, price vs
target, and targeting capability:

| Product | Score | Verdict |
|---|---|---|
| Meridian+ CTV — Primetime (guaranteed, $34 fixed) | 87 | **SELECTED** — locks 441,176 impressions |
| MeridianPost Run-of-Site Display (auction, $6 floor, p50 $8.50) | 85 | **SELECTED** — opening bid **$7.00**, deliberately under p50 |
| Meridian+ CTV Run of Network | 76 | passed — primary reach should be guaranteed |
| Homepage Billboard Takeover ($22 fixed) | ~36 | passed — too pricey for the support role, no 970×250 asset |

The allocator then checks each pick against **minimum spends and real capacity**
(products carry `estimated_daily_impressions`), repairs or drops what doesn't fit,
and revises the reach goal from actual prices. That low $7 display bid is
intentional strategy — there's slack in the flight, so test cheap reach first. It's
also the seed of phase 8.

### 4 · Order
`create_media_buy` — one insertion order, two packages (guaranteed CTV + auction
display), geo overlay (`nielsen_dma` 602/501), frequency cap, PO number, and a
`webhook_url` for async completion. The seller validates products/formats/bids,
asks its **ad server for an avails check**, then — because guaranteed inventory is
involved — answers:

```json
{ "status": "submitted", "task_id": "task_…",
  "message": "Guaranteed inventory — insertion order pending sales approval…" }
```

### 5 · Approval (async task lifecycle)
The seller's **order desk** simulates a human sales planner (~4 s). Meanwhile the
buyer demonstrates both completion patterns AdCP supports:
- it polls once with **`tasks/get`** → `status: "working"`;
- then the seller **pushes a webhook** (`task_status_changed`, signed with a shared
  secret) to the buyer's `/webhooks/adcp` with the full result: `media_buy_id`,
  package IDs, `creative_deadline`, and 441,176 **committed** CTV impressions.
  Status: `pending_creatives`.

### 6 · Creatives (rejection + autonomous recovery)
1. `list_creative_formats` — specs for the 3 needed formats (dimensions, duration, file rules).
2. `sync_creatives` — 3 assets + package assignments in one call. The seller's policy
   engine approves the CTV spot and the 728×90, but **rejects** the 300×250:

```json
{ "creative_id": "cr_ecoride_300x250_claims", "status": "rejected",
  "rejection": { "code": "UNSUBSTANTIATED_RANKING",
                 "message": "Copy contains \"#1\" — unsubstantiated ranking requires substantiation on file…",
                 "suggestion": "Remove the claim or provide a substantiation_url, then re-sync." } }
```

3. The buyer reads the machine-readable rejection, picks the compliant variant from
   its library, and re-syncs. Every package now has an approved creative →
   the seller's ad server flips the buy to **`active`** and the flight clock starts.

### 7 · Delivery
The ad server serves one flight-day per ~1.1 s. The buyer polls
`get_media_buy_delivery` every ~2 flight-days and reads per-package
`pacing_index`: CTV paces at ~1.00, but display sits around **0.33** — the $7 bid is
winning too few auctions. The agent notes it, deliberately waits out early-flight
noise, and keeps watching.

### 8 · Optimization
At day 6 with display still far behind, the optimizer sizes a new bid from the
seller's price guidance (deep underdelivery → straight to p75) and switches the
line to asap pacing:

```json
{ "media_buy_id": "mb_…", "revision": 1,
  "packages": [{ "package_id": "pkg_…", "bid_price": 10.2, "pacing": "asap" }] }
```

`update_media_buy` → the seller applies it to live line items (revision 2). Win
rate jumps an order of magnitude; display recovers to pacing 1.0 and finishes its
full $10k. If a single intervention weren't enough, the optimizer escalates (up to
three times, with a cooldown between attempts).

### 9 · Wrap-up
Final `get_media_buy_delivery` returns `is_final: true` (invoiceable numbers):
**1,680,015 impressions (109% of the revised goal), $24,999.81 spend (100.0% of
budget), $14.88 blended eCPM** — CTV delivered its guarantee exactly; display ended
at $8.31 eCPM, under the $8.50 market mid. The buyer posts its KPI scorecard.

`node verify.js` asserts this entire story (all tasks seen on the wire, `submitted`
path taken, webhook received, one rejection + recovery, exactly one optimization,
final pacing ≥ 0.9, goal ≥ 100%).

## AdCP fidelity

Speaks the **AdCP v3.0.x media-buy task set** with faithful shapes:

| Task | Faithful behavior |
|---|---|
| `get_products` | `buying_mode: "brief"`, natural-language brief, `filters`, products with `pricing_options`, `delivery_type`, `brief_relevance`, `filter_diagnostics` |
| `list_creative_formats` | format specs with asset requirements |
| `create_media_buy` | packages with `pricing_option_id`, `bid_price`, `targeting_overlay`, `pacing`; sync success **or** `status: "submitted"` for guaranteed inventory (`requires_io_approval` semantics); field-level error objects (`code`/`field`/`suggestion`) |
| `tasks/get` + webhook | A2A-style task lifecycle: `submitted → working → completed`, push notification with shared-secret header, polling fallback |
| `sync_creatives` | upsert semantics (`action: created/updated`), inline review statuses (`approved`/`rejected` with machine-readable rejection), assignments |
| `update_media_buy` | per-package mid-flight changes, revision counter |
| `get_media_buy_delivery` | totals, `by_package` with `pacing_index`/`effective_cpm`, `daily_breakdown`, `is_final`, media-buy status lifecycle (`pending_creatives → active → completed`) |

Deliberate simplifications (this is a teaching demo, not a certified implementation):
plain JSON-RPC over HTTP instead of a full MCP session/A2A stack; auth is a static
bearer token; a subset of envelope/response fields; deterministic seeded delivery
simulation instead of real ad serving; brief interpretation by keyword matching
(production sellers use an LLM); no signals/curation/governance protocol modules.

## Repo layout

```
start.js                  boot all three services        verify.js  headless e2e test
lib/      config, HTTP/SSE micro-framework, JSON-RPC client, telemetry bus, ids/RNG
seller/   server.js (AdCP endpoint, order desk, webhooks) · catalog.js · adserver.js · creativeReview.js
buyer/    server.js (run API, webhook receiver) · agent.js (the 9-phase brain) · creatives.js
hub/      server.js (event store, SSE, static) · public/ (index.html, app.js, style.css)
```

### Telemetry event contract (what the dashboard consumes)

Every event: `{ seq, ts, actor, lane: buyer|seller|wire, phase, kind, title, note, data }`
with `kind` ∈ `phase | thought | state | wire.request | wire.response | wire.webhook | system`.
Wire request/response pairs share a `ref`; `state` events target a named dashboard
panel. The UI is a pure reducer over this list — which is why step mode, rewind, and
replay-after-reload all come for free.
