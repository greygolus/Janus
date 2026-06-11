// Brief parser — the buyer agent's "understanding" of the campaign brief.
//
// Deterministic and transparent by design: every extracted parameter is
// returned with a human-readable note so the dashboard can show exactly what
// the agent understood (and the demo stays free, offline, and reproducible).
// In production this is the seam where an LLM (e.g. Claude) would do the
// parsing — same output shape, richer understanding.
//
// Understands, anywhere in the brief text:
//   flight length   "3 weeks", "10 days", "two-week flight", "1 month"
//   budget          "$40k", "budget of 30,000", "$1.2m" (overrides the form field)
//   cities          ~16 major US metros → Nielsen DMA codes; "nationwide" / "national"
//   channels        ctv/streaming/tv/video · display/banner/news-site · audio/podcast
//                   "display only", "ctv only", "no display"
//   split           "70/30", "70% ctv", "30% display"
//   CPM cap         "keep CPM under $14", "max $20 cpm"
//   impression goal "2 million impressions", "500k impressions"

export const METROS = [
  { code: '501', name: 'New York', rx: /\bnew york\b|\bnyc\b|\bmanhattan\b|\bbrooklyn\b/i },
  { code: '602', name: 'Chicago', rx: /\bchicago\b/i },
  { code: '803', name: 'Los Angeles', rx: /\blos angeles\b/i, rxCs: /\bLA\b/ },
  { code: '807', name: 'San Francisco', rx: /\bsan francisco\b|\bbay area\b/i, rxCs: /\bSF\b/ },
  { code: '819', name: 'Seattle', rx: /\bseattle\b/i },
  { code: '751', name: 'Denver', rx: /\bdenver\b/i },
  { code: '623', name: 'Dallas', rx: /\bdallas\b|\bfort worth\b/i },
  { code: '618', name: 'Houston', rx: /\bhouston\b/i },
  { code: '524', name: 'Atlanta', rx: /\batlanta\b/i },
  { code: '528', name: 'Miami', rx: /\bmiami\b/i },
  { code: '506', name: 'Boston', rx: /\bboston\b/i },
  { code: '504', name: 'Philadelphia', rx: /\bphiladelphia\b|\bphilly\b/i },
  { code: '511', name: 'Washington DC', rx: /\bwashington\b/i, rxCs: /\bDC\b/ },
  { code: '505', name: 'Detroit', rx: /\bdetroit\b/i },
  { code: '613', name: 'Minneapolis', rx: /\bminneapolis\b|\btwin cities\b/i },
  { code: '753', name: 'Phoenix', rx: /\bphoenix\b/i },
];

const WORD_NUMS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const UNIT_DAYS = { day: 1, week: 7, month: 30 };

const toNumber = (raw, suffix) => {
  const n = parseFloat(String(raw).replace(/,/g, ''));
  const mult = /^m(illion)?$/i.test(suffix || '') ? 1e6 : /^k|thousand$/i.test(suffix || '') ? 1e3 : 1;
  return n * mult;
};

export function parseBrief(brief, formBudget) {
  const understood = [];
  const warnings = [];

  // ── flight length ──
  let flight_days = 14;
  const dur = brief.match(/\b(\d+(?:\.\d+)?|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)[\s-]*(day|week|month)s?\b/i);
  if (dur) {
    const n = WORD_NUMS[dur[1].toLowerCase()] ?? parseFloat(dur[1]);
    const raw = Math.round(n * UNIT_DAYS[dur[2].toLowerCase()]);
    flight_days = Math.min(56, Math.max(3, raw));
    understood.push(`flight: ${raw} days${flight_days !== raw ? ` (clamped to ${flight_days} — demo clock runs 3–56 days)` : ''}`);
  } else {
    understood.push('flight: not specified → defaulting to 14 days');
  }

  // ── budget: prefer an amount near a budget keyword, else any $ amount ──
  let budget = formBudget;
  let budget_source = 'form field';
  const nearKeyword = brief.match(/(?:budget|spend(?:ing)?|invest(?:ing)?|total)\D{0,12}\$?\s?(\d[\d,.]*)\s*([km]|million|thousand)?\b/i);
  const anyMoney = brief.match(/\$\s?(\d[\d,.]*)\s*([km]|million|thousand)?\b/i);
  for (const m of [nearKeyword, anyMoney]) {
    if (!m) continue;
    const val = Math.round(toNumber(m[1], m[2]));
    if (val >= 500) {
      budget = val;
      budget_source = 'brief text';
      understood.push(`budget: $${val.toLocaleString()} (from the brief — overrides the form field)`);
      break;
    }
  }
  if (budget_source === 'form field') understood.push(`budget: $${Number(formBudget).toLocaleString()} (form field — no amount found in the brief)`);

  // ── geography ──
  const metros = METROS.filter((mt) => mt.rx.test(brief) || (mt.rxCs && mt.rxCs.test(brief))).map(({ code, name }) => ({ code, name }));
  const wantsNational = /\b(nation(?:al|wide)|all (?:us|states|markets)|coast[- ]to[- ]coast|us[- ]wide|country[- ]wide|entire (?:us|country))\b/i.test(brief);
  const national = metros.length === 0 || (wantsNational && metros.length === 0);
  if (metros.length) {
    understood.push(`geo: ${metros.map((mt) => `${mt.name} (DMA ${mt.code})`).join(', ')}${wantsNational ? ' — cities take precedence over the "national" mention' : ''}`);
  } else {
    understood.push(wantsNational ? 'geo: national (US-wide)' : 'geo: no cities recognized → running national (US-wide)');
  }

  // ── channels ──
  const hasCtv = /\b(ctv|connected[- ]tv|streaming|television|tv|video)\b/i.test(brief);
  const hasDisplay = /\b(display|banners?|news[- ]?sites?|web ads?)\b/i.test(brief);
  const hasAudio = /\b(audio|podcasts?)\b/i.test(brief);
  let channels = [hasCtv && 'ctv', hasDisplay && 'display', hasAudio && 'audio'].filter(Boolean);
  const channelsExplicit = channels.length > 0;
  const only = brief.match(/\b(ctv|video|streaming|display|audio|podcast)[- ]only\b/i) || brief.match(/\bonly\s+(ctv|video|streaming|display|audio|podcast)s?\b/i);
  if (only) {
    const ch = /display/i.test(only[1]) ? 'display' : /audio|podcast/i.test(only[1]) ? 'audio' : 'ctv';
    channels = [ch];
    understood.push(`channels: ${ch} ONLY (explicit)`);
  } else {
    for (const ch of ['ctv', 'display', 'audio']) {
      if (new RegExp(`\\bno ${ch === 'ctv' ? '(?:ctv|video|tv)' : ch}\\b`, 'i').test(brief)) {
        channels = channels.filter((c) => c !== ch);
        understood.push(`channels: excluding ${ch} (explicit "no ${ch}")`);
      }
    }
    if (!channels.length) {
      channels = ['ctv', 'display'];
      understood.push('channels: none recognized → defaulting to ctv + display');
    } else {
      understood.push(`channels: ${channels.join(' + ')}`);
    }
  }
  if (channels.includes('audio')) warnings.push('audio requested but the creative library has no audio asset — the evaluator will surface this');

  // ── split ("70/30", "70% ctv", "30% display") ──
  let split = null;
  const pctCtv = brief.match(/(\d{1,2})\s*%\s*(?:ctv|video|streaming|tv)\b/i);
  const pctDisp = brief.match(/(\d{1,2})\s*%\s*display\b/i);
  const ratio = brief.match(/\b(\d{2})\s*[/:]\s*(\d{2})\b/);
  if (pctCtv || pctDisp) {
    const ctv = pctCtv ? Number(pctCtv[1]) / 100 : 1 - Number(pctDisp[1]) / 100;
    split = { ctv, display: Math.max(0, 1 - ctv) };
  } else if (ratio && Number(ratio[1]) + Number(ratio[2]) === 100 && channels.includes('ctv') && channels.includes('display')) {
    split = { ctv: Number(ratio[1]) / 100, display: Number(ratio[2]) / 100 };
  }
  if (split) understood.push(`split: ${Math.round(split.ctv * 100)}% ctv / ${Math.round(split.display * 100)}% display`);

  // ── CPM cap ──
  let target_blended_cpm = null;
  const cpm = brief.match(/(?:under|below|max(?:imum)?|at most|<=|≤|cap(?:ped)?(?: at)?|keep[^.]{0,24}?(?:under|below|at))\s*\$?\s?(\d+(?:\.\d+)?)\s*e?cpm/i)
    || brief.match(/\be?cpm\s*(?:under|below|max|<=|≤|of)?\s*\$?\s?(\d+(?:\.\d+)?)/i);
  if (cpm) {
    target_blended_cpm = parseFloat(cpm[1]);
    understood.push(`efficiency: blended eCPM ≤ $${target_blended_cpm}`);
  }

  // ── explicit impression goal ──
  let goal_override = null;
  const goal = brief.match(/(\d[\d,.]*)\s*(m|million|k|thousand)?\s*(?:impressions|imps)\b/i);
  if (goal) {
    const val = Math.round(toNumber(goal[1], goal[2]));
    if (val >= 10000) {
      goal_override = val;
      understood.push(`goal: ${val.toLocaleString()} impressions (stated in brief)`);
    }
  }

  // ── campaign subject — can we even tell what's being advertised? ──
  const subject_found =
    /\b(launch|campaign|promot\w*|advertis\w*|awareness|brand|product|sale|reach\b|introduc\w*|drive (?:traffic|sales|signups)|e-?bike|app\b|store)\b/i.test(brief);

  return {
    flight_days, budget, budget_source, metros, national: metros.length === 0, channels, split,
    target_blended_cpm, goal_override, understood, warnings, subject_found,
    explicit: {
      duration: !!dur,
      channels: channelsExplicit,
      geo: metros.length > 0 || wantsNational,
      budget: budget_source === 'brief text',
    },
  };
}

// What a brief must contain before the agent will commit budget.
// Returns the gaps (empty array = good to buy). Used by the agent as a
// hard gate: missing info means ASK, never silently default.
export function missingInfo(parsed) {
  const missing = [];
  if (!parsed.subject_found) missing.push({ need: 'what we are advertising', example: 'Launch campaign for the EcoRide One commuter e-bike' });
  if (!parsed.explicit?.duration) missing.push({ need: 'flight length', example: 'over a 2-week flight / for 21 days' });
  if (!parsed.explicit?.channels) missing.push({ need: 'channels', example: 'CTV video lead with news-site display / display only' });
  if (!parsed.explicit?.geo) missing.push({ need: 'geography', example: 'in Chicago and New York / nationwide' });
  return missing;
}
