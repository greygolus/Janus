# Janus — AdCP Buyer ⇄ Spectrum Reach Sales Agent

Two autonomous programmatic-advertising agents that transact with each other over
**AdCP (Ad Context Protocol)** — plus a live dashboard that shows every message,
every internal system, and every decision, step by step.

- **Janus Buyer Agent** (`:4002`) — works for the advertiser *Voltaic Cycles*. Parses a
  natural-language brief, discovers the seller from its domain, onboards, discovers and
  refines inventory, layers first-party audience signals, negotiates an insertion order,
  manages creatives, monitors delivery, and optimizes mid-flight.
- **Spectrum Reach Sales Agent** (`:4001`) — an **illustrative** AdCP sales agent for
  *Spectrum Reach* (the advertising sales business of Charter Communications). Models its
  real shape: local/regional **CTV, multiscreen, and programmatic-linear** inventory,
  zoned by **DMA**, with **first-party household audience signals**. Publishes an
  `adagents.json` discovery file; exposes the AdCP accounts, media-buy, and signals
  tasks; runs avails checks; routes guaranteed orders through a human-approval desk;
  reviews creatives against policy; and serves the flight from a simulated ad server.
  **Not real Spectrum Reach inventory, rates, data, or an official integration.**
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
 BUYER SIDE (:4002)                    THE WIRE                  SPECTRUM REACH AGENT (:4001)
┌───────────────────────┐                                       ┌────────────────────────┐
│  Janus Buyer Agent    │   AdCP over MCP (JSON-RPC/HTTP)       │  Spectrum Reach Agent  │
│  ┌─────────────────┐  │  ── GET adagents.json ────────────▶   │  ┌──────────────────┐  │
│  │ Brief parser    │  │  ── initialize / tools/list ──────▶   │  │ adagents.json    │  │
│  │ Planner+Eval    │  │  ── sync_accounts ────────────────▶   │  │ Accounts         │  │
│  │ Buy manager     │  │  ── get_products (brief+refine) ──▶    │  │ Catalog (CTV/    │  │
│  │ Creative library│  │  ── get_signals ──────────────────▶   │  │  multiscreen/    │  │
│  │ Delivery monitor│  │  ── create_media_buy ─────────────▶   │  │  linear)         │  │
│  │ Optimizer       │  │  ◀─ webhook: task_status_changed ──   │  │ Audience signals │  │
│  └─────────────────┘  │  ── sync_creatives ───────────────▶   │  │ Order desk · Ad  │  │
│  /webhooks/adcp       │  ── get_media_buy_delivery ───────▶   │  │  server · Review │  │
│                       │  ── update_media_buy ─────────────▶   │  └──────────────────┘  │
└───────────┬───────────┘                                       └───────────┬────────────┘
            │                 telemetry (fire-and-forget)                    │
            └───────────────────────▶  HUB :4000  ◀──────────────────────────┘
                                  SSE → dashboard
```

Three processes' worth of services run in one `node start.js` for convenience, but the
agents talk to each other over **real localhost HTTP** — everything in the dashboard's
wire column is genuine network traffic, not a mock.

## The scenario, step by step

This is exactly what the dashboard plays back (step mode shows the same sequence one
event at a time). The default brief: *"Launch the EcoRide One e-bike to eco-conscious
urban commuters in Chicago + NYC, CTV lead + companion display, awareness, premium,
2-week flight."* — $25k.

1. **Brief** — the buyer parses budget, flight, DMAs, channels, goals from the text
   (Gemma when Ollama is up, else rules), then derives a 60/40 plan: CTV/multiscreen
   primary + companion display, ≥1.6M impressions at ≤$16 blended eCPM, DMAs 602+501.
2. **Discovery** — fetches `/.well-known/adagents.json` from the publisher domain,
   confirms the sales agent at `…/mcp` is **authorized** for media-buy + signals, then
   `initialize` + `tools/list` over MCP.
3. **Onboarding** — one `sync_accounts` declares brand (Voltaic Cycles) + operating
   agency (Janus Agency) + billing (NET30) → an active `account_id`.
4. **Inventory** — `get_products` in **brief** mode (natural language; the seller maps
   it onto Spectrum's CTV/multiscreen/linear catalog with `brief_relevance` +
   `filter_diagnostics`), then a **refine** pass that re-orders toward multiscreen +
   audience CTV without re-issuing the brief.
5. **Audience signals** — `get_signals` with a plain-language audience spec → Spectrum
   first-party segments (e.g. *In-Market Auto — EV & Hybrid Intenders*, *Active
   Lifestyle*) with CPM uplift + household coverage; the top two are layered onto the
   signal-eligible packages.
6. **Evaluation** — scores each product (channel fit, delivery type vs role, price vs
   target, DMA + signals), then a capacity-aware allocation that respects minimum
   spends and real avails. The companion display opens at a deliberately low bid.
7. **Order** — `create_media_buy`: packages with budgets, flight (dates carry the
   duration), **DMA + daypart + `signal_ids`** overlays, PO, and a `webhook_url`. The
   seller validates, runs an **avails check**, and — guaranteed inventory present —
   answers `status: "submitted"`.
8. **Approval** — the order desk simulates a human (~4 s). The buyer polls `tasks/get`
   once (`working`), then the seller **pushes `task_status_changed`** to
   `/webhooks/adcp` (shared-secret header) with `media_buy_id`, `creative_deadline`,
   and committed impressions. Status → `pending_creatives`.
9. **Creatives** — `list_creative_formats`, then `sync_creatives` (assets +
   assignments). The policy engine **rejects** the “#1 …” banner
   (`UNSUBSTANTIATED_RANKING`); the buyer reads the machine-readable rejection, swaps a
   compliant variant, re-syncs, and the buy flips to **`active`**.
10. **Delivery** — the ad server serves ~1 flight-day/sec; the buyer polls
    `get_media_buy_delivery` and reads per-package `pacing_index`. The guaranteed
    primary paces ~1.0; the low-bid display underpaces.
11. **Optimization** — once display is clearly behind, the optimizer sizes a new bid
    from the seller's price guidance and switches to asap pacing via `update_media_buy`
    (escalating up to 3× if needed). Display recovers to full delivery.
12. **Wrap-up** — final `get_media_buy_delivery` with `is_final: true`: ~1.77M
    impressions (~109% of goal), 100% of budget, blended eCPM ~$14, audience segments
    applied. KPI scorecard posted.

`node verify.js` asserts this entire story (adagents.json fetched; sync_accounts;
brief+refine; get_signals returns segments; `submitted` path + webhook; one rejection +
recovery; exactly one optimization; final pacing ≥ 0.9; goal ≥ 100%). Any budget works
— $2k goes display-only, $250k widens to national, beyond capacity is flagged unplaced.

## AdCP fidelity

Speaks the **AdCP v3.0.x discovery + accounts + media-buy + signals tasks** with
faithful shapes:

| Task / artifact | Faithful behavior |
|---|---|
| `adagents.json` | served at `/.well-known/adagents.json`, no auth; `authorized_agents` (url, authorized_for, authorization_type + `property_ids`, protocols) and `properties` (property_id, property_type, identifiers, tags) — AdCP's "robots.txt for advertising" trust layer |
| `sync_accounts` | accounts protocol: declare brand + operating agency + billing in one call → `account_id`, `status`, `authorized_protocols` |
| `get_products` | `buying_mode: "brief"` **and** `"refine"` (layer constraints, `refinement_applied`), natural-language brief, `filters`, products with `pricing_options`, `delivery_type`, `brief_relevance`, `filter_diagnostics` |
| `get_signals` | signals protocol: natural-language `signal_spec` → first-party segments with `pricing_options` (CPM uplift), `coverage_forecast` (households), applied via `signal_ids` in the buy |
| `list_creative_formats` | format specs (CTV/streaming video, broadcast-ready linear, companion display) with asset requirements |
| `create_media_buy` | packages with `pricing_option_id`, `bid_price`, `targeting_overlay` (DMA + daypart + signals), `pacing`; sync success **or** `status: "submitted"` for guaranteed inventory; field-level errors (`code`/`field`/`suggestion`); flight derived from IO dates |
| `tasks/get` + webhook | A2A-style lifecycle: `submitted → working → completed`, push with shared-secret header, polling fallback |
| `sync_creatives` | upsert (`action: created/updated`), inline review (`approved`/`rejected` + machine-readable rejection), assignments |
| `update_media_buy` | per-package mid-flight changes, revision counter |
| `get_media_buy_delivery` | totals, `by_package` (`pacing_index`/`effective_cpm`), `daily_breakdown`, `is_final`, status lifecycle (`pending_creatives → active → completed`) |

Deliberate simplifications (a teaching demo, not a certified implementation): plain
JSON-RPC over HTTP instead of a full MCP-session/A2A stack; auth is a bearer token
(real onboarding issues credentials); a subset of envelope/response fields; deterministic
seeded delivery simulation instead of real ad serving; brief/audience interpretation by
Gemma-or-keywords; no curation/governance/brand protocol modules. **Spectrum Reach is
modeled for illustration only — not real inventory, rates, audience data, or affiliation.**

## Repo layout

```
start.js   boot all three services    verify.js  headless e2e test
record.js  capture a run → events.json    build-share.js  single-file HTML
lib/      config, HTTP/SSE micro-framework, JSON-RPC client, telemetry bus, ids/RNG
seller/   server.js (AdCP endpoint: adagents/accounts/products/signals/buy, order desk,
          webhooks) · catalog.js (CTV/multiscreen/linear inventory) · audiences.js
          (first-party signals) · adagents.js · adserver.js · creativeReview.js
buyer/    server.js (run API, webhook receiver) · agent.js (the 12-phase brain) ·
          planner.js (rules brief parser) · llm.js (Gemma + rules merge) · creatives.js
hub/      server.js (event store, SSE, static) · public/ (index.html, app.js, style.css)
```

### Telemetry event contract (what the dashboard consumes)

Every event: `{ seq, ts, actor, lane: buyer|seller|wire, phase, kind, title, note, data }`
with `kind` ∈ `phase | thought | state | wire.request | wire.response | wire.webhook | system`.
Wire request/response pairs share a `ref`; `state` events target a named dashboard
panel. The UI is a pure reducer over this list — which is why step mode, rewind, and
replay-after-reload all come for free.
