// LLM-powered brief parsing — Gemma 3 running locally via Ollama.
//
// The model does the language understanding; the code does normalization and
// validation, producing the exact same contract as the rules parser in
// planner.js. If Ollama isn't running (or times out, or returns junk), we
// fall back to the rules parser automatically — the demo never breaks.
//
// Configuration (environment variables, all optional):
//   LLM_BASE_URL  Ollama server   (default http://127.0.0.1:11434)
//   LLM_MODEL     model to use    (default gemma3:4b)
//   LLM_DISABLE   set to 1 to force the rules parser
//
// Uses Ollama's native /api/chat with `format: <json schema>` — constrained
// decoding, so the model physically cannot return malformed JSON.

import { parseBrief, METROS } from './planner.js';

const BASE_URL = process.env.LLM_BASE_URL || 'http://127.0.0.1:11434';
const MODEL = process.env.LLM_MODEL || 'gemma3:4b';
// Warm calls answer in a few seconds; a cold load of the 3.3GB model on CPU
// can take a minute. warmUpLlm() (called at boot) absorbs the cold load, and
// keep_alive pins the model in RAM between runs.
const TIMEOUT_MS = 45000;
const KEEP_ALIVE = '30m';

// Grammar-safe schema: every field required, 0 / empty = "not stated".
const SCHEMA = {
  type: 'object',
  properties: {
    campaign_subject: { type: 'string', description: 'The product or brand being advertised, empty string if the brief does not say' },
    flight_days: { type: 'integer', description: 'Flight length in days, 0 if not stated' },
    budget_usd: { type: 'number', description: 'Budget in US dollars, 0 if not stated' },
    cities: { type: 'array', items: { type: 'string' }, description: 'Canonical city names mentioned' },
    nationwide: { type: 'boolean' },
    channels: { type: 'array', items: { type: 'string', enum: ['ctv', 'display', 'audio'] } },
    ctv_split_pct: { type: 'integer', description: 'Percent of budget to CTV if explicitly stated, else 0' },
    max_blended_cpm: { type: 'number', description: 'CPM cap in dollars if stated, else 0' },
    goal_impressions: { type: 'integer', description: 'Explicit impression goal, else 0' },
  },
  required: ['campaign_subject', 'flight_days', 'budget_usd', 'cities', 'nationwide', 'channels', 'ctv_split_pct', 'max_blended_cpm', 'goal_impressions'],
};

const SYSTEM_PROMPT = `You extract media-buying parameters from an advertising campaign brief.

Rules:
- Extract ONLY what the brief explicitly states. Use 0, an empty string, or an empty array for anything not stated. Never guess or invent values.
- campaign_subject: the product or brand the campaign advertises (e.g. "EcoRide One commuter e-bike"). Empty string if the brief has no real subject — nonsense or test text is NOT a subject.
- flight_days: convert any stated duration to days (a fortnight = 14, "3 weeks" = 21, "one month" = 30).
- budget_usd: only an overall money amount ("$40k budget" = 40000, "$1.2m" = 1200000). A CPM price is NOT a budget.
- cities: map any place reference (nicknames too — "the Windy City" = Chicago, "the Big Apple" = New York, "LA" = Los Angeles) onto canonical names from this list, and ignore places not on it: ${METROS.map((m) => m.name).join(', ')}.
- nationwide: true only if the brief says national / nationwide / US-wide / all markets.
- channels: ctv for CTV/streaming/TV/video; display for display/banners/news sites; audio for audio/podcasts. "display only" means exactly ["display"]. "no display" excludes display.
- ctv_split_pct: only if an explicit split is stated ("70/30" with ctv first, "70% ctv" = 70).
- max_blended_cpm: only from phrases like "keep CPM under $14".
- goal_impressions: only an explicit impression count ("2 million impressions" = 2000000).`;

async function askGemma(brief) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE_URL}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: MODEL,
        stream: false,
        format: SCHEMA,
        keep_alive: KEEP_ALIVE,
        options: { temperature: 0 },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `Brief:\n${brief}` },
        ],
      }),
    });
    if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
    const body = await res.json();
    return JSON.parse(body.message.content);
  } finally {
    clearTimeout(timer);
  }
}

// Normalize the model's raw extraction into the planner.js contract,
// narrating every parameter exactly like the rules parser does.
function normalize(raw, formBudget) {
  const understood = [];
  const warnings = [];

  let flight_days = 14;
  if (raw.flight_days > 0) {
    flight_days = Math.min(56, Math.max(3, Math.round(raw.flight_days)));
    understood.push(`flight: ${raw.flight_days} days${flight_days !== raw.flight_days ? ` (clamped to ${flight_days} — demo clock runs 3–56 days)` : ''}`);
  } else {
    understood.push('flight: not specified → defaulting to 14 days');
  }

  let budget = formBudget;
  let budget_source = 'form field';
  if (raw.budget_usd >= 500) {
    budget = Math.round(raw.budget_usd);
    budget_source = 'brief text';
    understood.push(`budget: $${budget.toLocaleString()} (from the brief — overrides the form field)`);
  } else {
    understood.push(`budget: $${Number(formBudget).toLocaleString()} (form field — no amount found in the brief)`);
  }

  // Map the model's city names back onto the known metro table.
  const metros = [];
  for (const city of raw.cities || []) {
    const hit = METROS.find(
      (m) => m.name.toLowerCase() === String(city).toLowerCase() || m.rx.test(String(city)) || (m.rxCs && m.rxCs.test(String(city))),
    );
    if (hit && !metros.some((m) => m.code === hit.code)) metros.push({ code: hit.code, name: hit.name });
  }
  const national = metros.length === 0;
  understood.push(
    metros.length
      ? `geo: ${metros.map((m) => `${m.name} (DMA ${m.code})`).join(', ')}`
      : raw.nationwide
        ? 'geo: national (US-wide)'
        : 'geo: no cities recognized → running national (US-wide)',
  );

  let channels = (raw.channels || []).filter((c) => ['ctv', 'display', 'audio'].includes(c));
  const channelsExplicit = channels.length > 0;
  if (!channels.length) {
    channels = ['ctv', 'display'];
    understood.push('channels: none recognized → defaulting to ctv + display');
  } else {
    understood.push(`channels: ${channels.join(' + ')}`);
  }
  if (channels.includes('audio')) warnings.push('audio requested but the creative library has no audio asset — the evaluator will surface this');

  let split = null;
  if (raw.ctv_split_pct > 0 && raw.ctv_split_pct < 100 && channels.includes('ctv') && channels.includes('display')) {
    split = { ctv: raw.ctv_split_pct / 100, display: 1 - raw.ctv_split_pct / 100 };
    understood.push(`split: ${raw.ctv_split_pct}% ctv / ${100 - raw.ctv_split_pct}% display`);
  }

  let target_blended_cpm = null;
  if (raw.max_blended_cpm > 0) {
    target_blended_cpm = raw.max_blended_cpm;
    understood.push(`efficiency: blended eCPM ≤ $${target_blended_cpm}`);
  }

  let goal_override = null;
  if (raw.goal_impressions >= 10000) {
    goal_override = Math.round(raw.goal_impressions);
    understood.push(`goal: ${goal_override.toLocaleString()} impressions (stated in brief)`);
  }

  const subject_found = String(raw.campaign_subject || '').trim().length > 2;
  if (subject_found) understood.unshift(`subject: ${String(raw.campaign_subject).trim()}`);

  return {
    flight_days, budget, budget_source, metros, national, channels, split,
    target_blended_cpm, goal_override, understood, warnings, subject_found,
    explicit: {
      duration: raw.flight_days > 0,
      channels: channelsExplicit,
      geo: metros.length > 0 || !!raw.nationwide,
      budget: raw.budget_usd >= 500,
    },
  };
}

// Merge strategy: the regex rules are high-precision on canonical phrasings
// (and own "only"/"no X" exclusions), so they win wherever they found an
// explicit value. Gemma fills everything the rules couldn't see — nicknames
// ("the Windy City"), word durations ("a fortnight"), unsigned amounts
// ("20k dollars") — and those contributions are tagged "(via Gemma)".
function mergeParses(rules, gem) {
  const pick = (src, prefix) => src.understood.find((u) => u.startsWith(prefix));
  const understood = [];
  const out = { ...rules };

  out.subject_found = rules.subject_found || gem.subject_found;
  if (pick(gem, 'subject:')) understood.push(pick(gem, 'subject:'));

  if (rules.explicit.duration) {
    understood.push(pick(rules, 'flight:'));
  } else if (gem.explicit.duration) {
    out.flight_days = gem.flight_days;
    understood.push(`${pick(gem, 'flight:')} (via Gemma)`);
  } else {
    understood.push('flight: not specified → defaulting to 14 days');
  }

  if (rules.explicit.budget) {
    understood.push(pick(rules, 'budget:'));
  } else if (gem.explicit.budget) {
    out.budget = gem.budget;
    out.budget_source = 'brief text';
    understood.push(`${pick(gem, 'budget:')} (via Gemma)`);
  } else {
    understood.push(pick(rules, 'budget:')); // the "form field" note
  }

  // Geography: union, DMA-deduped — the rules never produce false positives,
  // and Gemma adds cities the regexes can't recognize.
  out.metros = [...rules.metros];
  const gemmaAdds = [];
  for (const m of gem.metros) {
    if (!out.metros.some((x) => x.code === m.code)) {
      out.metros.push(m);
      gemmaAdds.push(m.name);
    }
  }
  out.national = out.metros.length === 0;
  understood.push(
    out.metros.length
      ? `geo: ${out.metros.map((m) => `${m.name} (DMA ${m.code})`).join(', ')}${gemmaAdds.length ? ` — ${gemmaAdds.join(', ')} via Gemma` : ''}`
      : pick(gem, 'geo:') || pick(rules, 'geo:'),
  );

  // Channels: exclusions/"only" are precision rules — trust the rules parser
  // whenever it found explicit channels; otherwise take Gemma's reading.
  if (rules.explicit.channels) {
    out.channels = rules.channels;
    understood.push(pick(rules, 'channels:'));
  } else if (gem.explicit.channels) {
    out.channels = gem.channels;
    understood.push(`${pick(gem, 'channels:')} (via Gemma)`);
  } else {
    out.channels = rules.channels; // both defaulted
    understood.push(pick(rules, 'channels:'));
  }

  out.split = rules.split ?? gem.split;
  if (out.split) understood.push(pick(rules, 'split:') || `${pick(gem, 'split:')} (via Gemma)`);
  out.target_blended_cpm = rules.target_blended_cpm ?? gem.target_blended_cpm;
  if (out.target_blended_cpm != null) understood.push(pick(rules, 'efficiency:') || `${pick(gem, 'efficiency:')} (via Gemma)`);
  out.goal_override = rules.goal_override ?? gem.goal_override;
  if (out.goal_override != null) understood.push(pick(rules, 'goal:') || `${pick(gem, 'goal:')} (via Gemma)`);

  out.warnings = [...new Set([...rules.warnings, ...gem.warnings])];
  out.understood = understood.filter(Boolean);
  out.explicit = {
    duration: rules.explicit.duration || gem.explicit.duration,
    channels: rules.explicit.channels || gem.explicit.channels,
    geo: rules.explicit.geo || gem.explicit.geo || out.metros.length > 0,
    budget: rules.explicit.budget || gem.explicit.budget,
  };
  return out;
}

// The entry point the agent uses: Gemma cross-checked with rules when
// available, rules alone otherwise.
export async function parseBriefSmart(brief, formBudget) {
  const rules = parseBrief(brief, formBudget);
  if (process.env.LLM_DISABLE === '1') {
    return { ...rules, engine: 'rules parser (LLM disabled)' };
  }
  try {
    const raw = await askGemma(brief);
    const gem = normalize(raw, formBudget);
    return { ...mergeParses(rules, gem), engine: `Gemma (${MODEL}, local) + rules cross-check` };
  } catch (err) {
    const reason = err.name === 'AbortError' ? 'timed out' : err.cause?.code === 'ECONNREFUSED' ? 'Ollama not running' : err.message;
    return { ...rules, engine: `rules parser (Gemma unavailable: ${reason})` };
  }
}

// Fire-and-forget warm-up so the first Run doesn't wait for model load.
export function warmUpLlm() {
  if (process.env.LLM_DISABLE === '1') return;
  fetch(`${BASE_URL}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, stream: false, keep_alive: KEEP_ALIVE, messages: [{ role: 'user', content: 'ok' }], options: { num_predict: 1 } }),
  }).catch(() => { /* Ollama not running — fallback will handle it */ });
}
