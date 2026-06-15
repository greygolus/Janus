// Spectrum Reach first-party audience signals — the data side of the sales
// agent, surfaced through the AdCP Signals protocol (get_signals).
//
// Spectrum Reach's core differentiator is household-level first-party data
// from the Charter/Spectrum footprint, applied to local and regional TV. The
// segments below are an ILLUSTRATIVE SIMULATION of that model — not real
// Spectrum data, reach, or pricing.
//
// Each signal follows the AdCP signal object shape: signal_id, name, type,
// data_provider_domain, pricing_options (a CPM uplift on top of the media),
// and a coverage_forecast (households the segment reaches).

export const SIGNAL_PROVIDER = {
  name: 'Spectrum Reach Audience',
  domain: 'audience.spectrumreach.example',
  basis: 'first_party', // sourced from the Spectrum/Charter footprint
};

export const SIGNALS = [
  {
    signal_id: 'sr_auto_ev_intenders',
    name: 'In-Market Auto — EV & Hybrid Intenders',
    type: 'binary',
    description: 'Households showing in-market shopping behavior for electric and hybrid vehicles, plus eco-conscious commuters and active-lifestyle buyers.',
    cpm_uplift: 4.5,
    base_reach_households: 9_400_000,
    tags: ['auto', 'ev', 'eco', 'commuter', 'green', 'bike', 'active', 'urban', 'sustainability'],
  },
  {
    signal_id: 'sr_active_outdoors',
    name: 'Active Lifestyle & Outdoor Enthusiasts',
    type: 'binary',
    description: 'Fitness-minded households engaged with cycling, running, and outdoor recreation content.',
    cpm_uplift: 3.5,
    base_reach_households: 7_100_000,
    tags: ['fitness', 'outdoor', 'cycling', 'bike', 'active', 'eco', 'commuter', 'health', 'wellness'],
  },
  {
    signal_id: 'sr_urban_commuters',
    name: 'Urban & Suburban Commuters',
    type: 'binary',
    description: 'Households with daily commute patterns in dense metro DMAs — transit users and short-haul drivers.',
    cpm_uplift: 2.75,
    base_reach_households: 12_800_000,
    tags: ['commuter', 'urban', 'metro', 'transit', 'city', 'eco'],
  },
  {
    signal_id: 'sr_new_movers',
    name: 'New Movers (last 90 days)',
    type: 'binary',
    description: 'Households that recently changed address — high-propensity buyers across many categories.',
    cpm_uplift: 3.0,
    base_reach_households: 4_200_000,
    tags: ['new-mover', 'home', 'lifestyle', 'high-intent'],
  },
  {
    signal_id: 'sr_streaming_heavy',
    name: 'Heavy Streamers / Cord-Cutters',
    type: 'binary',
    description: 'Households whose viewing skews to ad-supported streaming over linear — reachable primarily on CTV.',
    cpm_uplift: 2.0,
    base_reach_households: 15_600_000,
    tags: ['streaming', 'ctv', 'cord-cutter', 'digital', 'reach'],
  },
  {
    signal_id: 'sr_sports_fans',
    name: 'Regional Sports Fans',
    type: 'binary',
    description: 'Households with high engagement on regional sports networks and live sports streaming.',
    cpm_uplift: 4.0,
    base_reach_households: 8_300_000,
    tags: ['sports', 'live', 'regional', 'rsn'],
  },
];

const STOP = new Set('a an the and or for with to of in on at is are be our we us their this that audience households who buy buyers people target targeting reach campaign brand new'.split(' '));

export const findSignal = (signalId) => SIGNALS.find((s) => s.signal_id === signalId);

// Interpret a natural-language signal_spec (get_signals) against the segment
// library — keyword/tag overlap, mirroring how a real signals agent would use
// an LLM to map a brief onto its taxonomy.
export function matchSignals(signalSpec = '', metroCount = 0) {
  const words = new Set(
    signalSpec.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)),
  );
  const synonyms = {
    'e-bike': 'bike', ebike: 'bike', bicycle: 'bike', cyclist: 'cycling', cyclists: 'cycling',
    'electric': 'ev', vehicles: 'auto', car: 'auto', cars: 'auto',
    'eco-conscious': 'eco', sustainable: 'sustainability', green: 'green', environment: 'eco',
    commuters: 'commuter', commuting: 'commuter', cities: 'urban', city: 'urban', downtown: 'urban',
    streamers: 'streaming', 'cord-cutters': 'cord-cutter', athletic: 'fitness', gym: 'fitness',
  };
  const wanted = new Set();
  for (const w of words) { wanted.add(w); if (synonyms[w]) wanted.add(synonyms[w]); }

  const scored = SIGNALS.map((sig) => {
    const hits = sig.tags.filter((t) => wanted.has(t));
    return { sig, score: hits.length, hits };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);

  // DMA-targeted buys only reach the slice of the segment living in those metros.
  const reachFactor = metroCount > 0 ? Math.min(1, 0.14 * metroCount) : 1;

  return scored.slice(0, 4).map(({ sig, hits }) => ({
    signal_id: sig.signal_id,
    name: sig.name,
    description: sig.description,
    type: sig.type,
    data_provider_domain: SIGNAL_PROVIDER.domain,
    data_basis: SIGNAL_PROVIDER.basis,
    relevance: `Matches audience spec on: ${hits.join(', ')}`,
    pricing_options: [{ pricing_option_id: 'cpm_uplift_usd', model: 'cpm_uplift', currency: 'USD', price: sig.cpm_uplift }],
    coverage_forecast: {
      households: Math.round(sig.base_reach_households * reachFactor),
      scope: metroCount > 0 ? `${metroCount} target DMA(s)` : 'national footprint',
    },
  }));
}
