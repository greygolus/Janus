// Spectrum Reach — the publisher this AdCP sales agent represents.
//
// ILLUSTRATIVE SIMULATION. Spectrum Reach (the advertising sales arm of
// Charter Communications) is the #1 multiscreen partner in its local markets,
// sells 100% ad-supported CTV plus programmatic linear cable, and targets with
// first-party household data — all DMA / local-market native. The catalog,
// avails, and pricing below model that inventory shape for the demo. They are
// NOT real Spectrum Reach products, rates, or availability.

export const PUBLISHER = {
  name: 'Spectrum Reach',
  legal: 'the advertising sales business of Charter Communications (illustrative simulation)',
  domain: 'spectrumreach.example',
  properties: [
    { property_id: 'prop_sr_streaming', property_type: 'ctv_app', name: 'Spectrum Reach Streaming Marketplace', channel: 'ctv' },
    { property_id: 'prop_sr_news', property_type: 'ctv_app', name: 'Spectrum News (regional)', channel: 'ctv' },
    { property_id: 'prop_sr_linear', property_type: 'linear_tv', name: 'Spectrum Cable Networks (zoned local avails)', channel: 'linear' },
    { property_id: 'prop_sr_ondemand', property_type: 'ctv_app', name: 'Spectrum On Demand (VOD)', channel: 'vod' },
    { property_id: 'prop_sr_digital', property_type: 'website', name: 'Spectrum.net & digital companion', channel: 'display' },
  ],
};

// ---------------------------------------------------------------------------
// Creative formats (returned by list_creative_formats)
// TV-first: a single :30 video runs across CTV, multiscreen, and (via
// programmatic-linear) cable — so the buyer's one hero spot covers them all.
// ---------------------------------------------------------------------------

export const FORMATS = [
  {
    format_id: 'ctv_video_30',
    name: 'CTV / Streaming Video — :30',
    type: 'video',
    description: 'Non-skippable :30 served via VAST across Spectrum Reach streaming and (programmatic-linear) cable avails.',
    requirements: {
      duration_ms: { min: 15000, max: 30000 },
      mime_types: ['video/mp4'],
      vast: 'VAST 4.x wrapper or hosted asset',
      codec: 'h264',
      min_resolution: '1920x1080',
      audio: 'required, -24 LKFS (CALM Act)',
      max_file_mb: 500,
    },
    assets_required: [
      { asset_role: 'video', asset_type: 'video', required: true },
      { asset_role: 'thumbnail', asset_type: 'image', required: false },
    ],
  },
  {
    format_id: 'ctv_video_15',
    name: 'CTV / Streaming Video — :15',
    type: 'video',
    description: 'Non-skippable :15 for streaming and audience CTV pods.',
    requirements: {
      duration_ms: { min: 6000, max: 15000 },
      mime_types: ['video/mp4'],
      vast: 'VAST 4.x wrapper or hosted asset',
      min_resolution: '1920x1080',
      audio: 'required, -24 LKFS',
    },
    assets_required: [{ asset_role: 'video', asset_type: 'video', required: true }],
  },
  {
    format_id: 'linear_spot_30',
    name: 'Linear Cable Spot — :30 (broadcast-ready)',
    type: 'video',
    description: 'Traditional :30 cable spot, trafficked to zoned local avails. Accepts the same hero video as CTV.',
    requirements: {
      duration_ms: { min: 30000, max: 30000 },
      mime_types: ['video/mp4', 'video/quicktime'],
      broadcast_spec: 'CCSL / closed captions required',
      audio: 'required, -24 LKFS (CALM Act)',
    },
    assets_required: [{ asset_role: 'video', asset_type: 'video', required: true }],
  },
  {
    format_id: 'display_300x250',
    name: 'Companion Display — Medium Rectangle 300×250',
    type: 'display',
    description: 'Digital companion unit across Spectrum.net and partner web.',
    requirements: {
      dimensions: '300x250',
      mime_types: ['image/png', 'image/jpeg', 'image/gif'],
      max_file_kb: 200,
      click_url: 'required, https only',
    },
    assets_required: [{ asset_role: 'image', asset_type: 'image', required: true, width: 300, height: 250 }],
  },
  {
    format_id: 'display_728x90',
    name: 'Companion Display — Leaderboard 728×90',
    type: 'display',
    description: 'Digital companion leaderboard.',
    requirements: {
      dimensions: '728x90',
      mime_types: ['image/png', 'image/jpeg', 'image/gif'],
      max_file_kb: 200,
      click_url: 'required, https only',
    },
    assets_required: [{ asset_role: 'image', asset_type: 'image', required: true, width: 728, height: 90 }],
  },
];

// ---------------------------------------------------------------------------
// Products (returned by get_products)
// channel: ctv | multiscreen | linear | vod | display
// All TV products accept the :30 hero video; linear also accepts a broadcast
// spot. tags drive brief matching; min_spend / daily_avail feed avails checks.
// ---------------------------------------------------------------------------

export const PRODUCTS = [
  {
    product_id: 'sr_ctv_streaming_prime',
    name: 'Spectrum Reach CTV — Streaming Prime',
    description:
      'Guaranteed :30 in premium ad-supported streaming across the Spectrum Reach marketplace. Big-screen, brand-safe, household-addressable, zoned to your DMAs.',
    channel: 'ctv',
    format_ids: ['ctv_video_30', 'ctv_video_15'],
    delivery_type: 'guaranteed',
    pricing_options: [{ pricing_option_id: 'cpm_usd_fixed', model: 'cpm', currency: 'USD', price: 42.0, is_fixed_price: true }],
    publisher_properties: [{ publisher_domain: PUBLISHER.domain, property_ids: ['prop_sr_streaming', 'prop_sr_news'] }],
    signal_targeting_allowed: true,
    targeting_capabilities: ['geo_dma', 'dayparts', 'audience_signals', 'frequency_cap'],
    measurement_terms: { billing_event: 'impression', viewability_standard: 'MRC', verification: 'iSpot / VideoAmp' },
    performance_standards: [{ metric: 'completion_rate', threshold: 0.95 }],
    min_spend: 12000,
    daily_avail_impressions: 350000,
    tags: ['ctv', 'streaming', 'video', 'tv', 'premium', 'awareness', 'primetime', 'reach', 'multiscreen', 'eco', 'commuter', 'urban', 'launch'],
  },
  {
    product_id: 'sr_ctv_audience_streaming',
    name: 'Spectrum Reach CTV — Audience Streaming',
    description:
      'Non-guaranteed :15/:30 streaming cleared in a first-look auction, built for first-party audience targeting at efficient CPMs.',
    channel: 'ctv',
    format_ids: ['ctv_video_30', 'ctv_video_15'],
    delivery_type: 'non_guaranteed',
    pricing_options: [{ pricing_option_id: 'cpm_usd_auction', model: 'cpm', currency: 'USD', floor_price: 24.0, price_guidance: { p25: 26.0, p50: 29.0, p75: 34.0 }, is_fixed_price: false }],
    publisher_properties: [{ publisher_domain: PUBLISHER.domain, property_ids: ['prop_sr_streaming'] }],
    signal_targeting_allowed: true,
    targeting_capabilities: ['geo_dma', 'audience_signals', 'frequency_cap'],
    measurement_terms: { billing_event: 'impression', viewability_standard: 'MRC' },
    performance_standards: [],
    min_spend: 3000,
    daily_avail_impressions: 1100000,
    tags: ['ctv', 'streaming', 'video', 'tv', 'audience', 'efficiency', 'awareness', 'eco', 'commuter', 'reach'],
  },
  {
    product_id: 'sr_multiscreen_local',
    name: 'Spectrum Reach Multiscreen — Local Avails',
    description:
      'Guaranteed multiscreen bundle: one :30 delivered across CTV streaming AND zoned linear cable in your DMAs. Spectrum Reach’s signature local-market product.',
    channel: 'multiscreen',
    format_ids: ['ctv_video_30'],
    delivery_type: 'guaranteed',
    pricing_options: [{ pricing_option_id: 'cpm_usd_fixed', model: 'cpm', currency: 'USD', price: 28.0, is_fixed_price: true }],
    publisher_properties: [{ publisher_domain: PUBLISHER.domain, property_ids: ['prop_sr_streaming', 'prop_sr_linear'] }],
    signal_targeting_allowed: true,
    targeting_capabilities: ['geo_dma', 'dayparts', 'networks', 'audience_signals', 'frequency_cap'],
    measurement_terms: { billing_event: 'impression', viewability_standard: 'MRC', verification: 'iSpot' },
    performance_standards: [{ metric: 'completion_rate', threshold: 0.9 }],
    min_spend: 10000,
    daily_avail_impressions: 800000,
    tags: ['multiscreen', 'ctv', 'linear', 'tv', 'cable', 'local', 'dma', 'reach', 'awareness', 'commuter', 'urban', 'eco', 'launch', 'premium'],
  },
  {
    product_id: 'sr_linear_programmatic',
    name: 'Spectrum Reach Linear — Programmatic Cable',
    description:
      'Non-guaranteed zoned cable avails bought on an impression basis (programmatic linear). Reach broad local households at efficient TV CPMs.',
    channel: 'linear',
    format_ids: ['ctv_video_30', 'linear_spot_30'],
    delivery_type: 'non_guaranteed',
    pricing_options: [{ pricing_option_id: 'cpm_usd_auction', model: 'cpm', currency: 'USD', floor_price: 14.0, price_guidance: { p25: 16.0, p50: 19.0, p75: 23.0 }, is_fixed_price: false }],
    publisher_properties: [{ publisher_domain: PUBLISHER.domain, property_ids: ['prop_sr_linear'] }],
    signal_targeting_allowed: false,
    targeting_capabilities: ['geo_dma', 'dayparts', 'networks'],
    measurement_terms: { billing_event: 'impression', measurement: 'household impressions' },
    performance_standards: [],
    min_spend: 2500,
    daily_avail_impressions: 1400000,
    tags: ['linear', 'cable', 'tv', 'local', 'dma', 'efficiency', 'reach', 'awareness', 'commuter'],
  },
  {
    product_id: 'sr_sports_rsn',
    name: 'Spectrum Reach — Regional Sports & Live',
    description:
      'Guaranteed :30 in live regional sports and event streaming. Premium, high-completion, co-viewed environment.',
    channel: 'ctv',
    format_ids: ['ctv_video_30'],
    delivery_type: 'guaranteed',
    pricing_options: [{ pricing_option_id: 'cpm_usd_fixed', model: 'cpm', currency: 'USD', price: 48.0, is_fixed_price: true }],
    publisher_properties: [{ publisher_domain: PUBLISHER.domain, property_ids: ['prop_sr_streaming'] }],
    signal_targeting_allowed: true,
    targeting_capabilities: ['geo_dma', 'audience_signals', 'dayparts'],
    measurement_terms: { billing_event: 'impression', viewability_standard: 'MRC' },
    performance_standards: [{ metric: 'completion_rate', threshold: 0.97 }],
    min_spend: 15000,
    daily_avail_impressions: 280000,
    tags: ['sports', 'live', 'premium', 'ctv', 'video', 'tv', 'regional', 'awareness', 'reach'],
  },
  {
    product_id: 'sr_display_companion',
    name: 'Spectrum Reach — Digital Companion Display',
    description:
      'Non-guaranteed companion display across Spectrum.net and partner web. Extends TV reach and adds frequency at a low CPM.',
    channel: 'display',
    format_ids: ['display_300x250', 'display_728x90'],
    delivery_type: 'non_guaranteed',
    pricing_options: [{ pricing_option_id: 'cpm_usd_auction', model: 'cpm', currency: 'USD', floor_price: 6.0, price_guidance: { p25: 7.2, p50: 8.5, p75: 10.2 }, is_fixed_price: false }],
    publisher_properties: [{ publisher_domain: PUBLISHER.domain, property_ids: ['prop_sr_digital'] }],
    signal_targeting_allowed: true,
    targeting_capabilities: ['geo_dma', 'frequency_cap', 'contextual'],
    measurement_terms: { billing_event: 'impression', viewability_standard: 'MRC' },
    performance_standards: [{ metric: 'viewability', threshold: 0.65 }],
    min_spend: 1000,
    daily_avail_impressions: 2000000,
    tags: ['display', 'digital', 'companion', 'efficiency', 'dma', 'retargeting', 'commuter', 'urban', 'frequency'],
  },
];

export const findFormat = (formatId) => FORMATS.find((f) => f.format_id === formatId);
export const findProduct = (productId) => PRODUCTS.find((p) => p.product_id === productId);

const STOPWORDS = new Set(
  'a an the and or for with to of in our we us their its this that targeting target audience campaign brand'.split(' '),
);

// Channel umbrella: the buyer asks in broad terms ("ctv", "tv", "display") and
// the SELLER maps that onto its own taxonomy — CTV/streaming requests surface
// multiscreen and VOD; TV/linear requests surface cable and multiscreen.
function channelEligible(requested, productChannel) {
  if (!requested?.length) return true;
  const set = new Set();
  for (const c of requested) {
    const r = c.toLowerCase();
    if (['ctv', 'streaming', 'video', 'ott'].includes(r)) ['ctv', 'multiscreen', 'vod'].forEach((x) => set.add(x));
    if (['tv', 'television'].includes(r)) ['ctv', 'multiscreen', 'linear', 'vod'].forEach((x) => set.add(x));
    if (['linear', 'cable', 'broadcast'].includes(r)) ['linear', 'multiscreen'].forEach((x) => set.add(x));
    if (['multiscreen', 'convergent'].includes(r)) ['multiscreen', 'ctv', 'linear'].forEach((x) => set.add(x));
    if (['display', 'banner', 'digital'].includes(r)) set.add('display');
    if (['audio', 'podcast'].includes(r)) set.add('audio');
    set.add(r);
  }
  return set.has(productChannel);
}

// Lightweight brief interpreter: keyword/tag overlap + structured filters.
export function matchProducts({ brief = '', filters = {}, refine = [] }) {
  const text = [brief, ...(refine || []).map((r) => (typeof r === 'string' ? r : r.instruction || ''))].join(' ');
  const words = new Set(
    text.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOPWORDS.has(w)),
  );
  const synonyms = {
    'connected-tv': 'ctv', tv: 'tv', streaming: 'streaming', video: 'video', ott: 'ctv',
    cable: 'linear', broadcast: 'linear', multiscreen: 'multiscreen', convergent: 'multiscreen',
    banners: 'display', banner: 'display', display: 'display',
    commuters: 'commuter', commuter: 'commuter', commuting: 'commuter',
    city: 'urban', cities: 'urban', urban: 'urban', metro: 'urban', dma: 'dma', local: 'local',
    awareness: 'awareness', launch: 'launch', reach: 'reach',
    sports: 'sports', evening: 'primetime', primetime: 'primetime', sustainable: 'eco', 'eco-conscious': 'eco',
  };
  const wanted = new Set();
  for (const w of words) { wanted.add(w); if (synonyms[w]) wanted.add(synonyms[w]); }

  const diagnostics = [];
  const out = [];
  for (const product of PRODUCTS) {
    if (!channelEligible(filters.channels, product.channel)) {
      diagnostics.push(`${product.product_id} excluded: channel '${product.channel}' not in requested channels [${(filters.channels || []).join(', ')}]`);
      continue;
    }
    if (filters.budget_range?.max && product.min_spend > filters.budget_range.max) {
      diagnostics.push(`${product.product_id} excluded: min spend $${product.min_spend.toLocaleString()} exceeds budget ceiling`);
      continue;
    }
    const hits = product.tags.filter((t) => wanted.has(t));
    const relevance = hits.length > 0 ? `Matches brief on: ${hits.join(', ')}` : 'In-channel inventory; no direct brief signal matched';
    out.push({ product, relevance, score: hits.length });
  }
  out.sort((a, b) => b.score - a.score);
  return { matches: out, diagnostics };
}

// Public product shape (what goes over the wire — internal fields stripped).
// estimated_daily_impressions lets buyers plan budgets against real capacity
// (DMA-targeted buys reach a slice of the run-of-network audience).
export function toWireProduct(product, relevance) {
  const { tags, min_spend, daily_avail_impressions, channel, ...wire } = product;
  return {
    ...wire,
    channels: [channel],
    min_spend,
    estimated_daily_impressions: {
      run_of_network: daily_avail_impressions,
      geo_targeted: Math.round(daily_avail_impressions * 0.2),
    },
    brief_relevance: relevance,
  };
}
