// Meridian Media Group — the publisher this sales agent represents.
// A premium news site (meridianpost.com), a streaming CTV app (Meridian+),
// and a podcast network. The catalog below is what get_products draws from.

export const PUBLISHER = {
  name: 'Meridian Media Group',
  domain: 'meridianmedia.example',
  properties: [
    { property_id: 'prop_meridian_plus', name: 'Meridian+ (CTV app)', channel: 'ctv' },
    { property_id: 'prop_meridianpost', name: 'MeridianPost.com (news)', channel: 'display' },
    { property_id: 'prop_meridian_audio', name: 'Meridian Audio (podcasts)', channel: 'audio' },
  ],
};

// ---------------------------------------------------------------------------
// Creative formats (returned by list_creative_formats)
// ---------------------------------------------------------------------------

export const FORMATS = [
  {
    format_id: 'video_30s_hosted',
    name: 'Hosted Video — up to 30s',
    type: 'video',
    description: 'Full-episode-quality video for Meridian+ CTV pods. Publisher-hosted and transcoded.',
    requirements: {
      duration_ms: { min: 6000, max: 30000 },
      mime_types: ['video/mp4'],
      codec: 'h264',
      min_resolution: '1920x1080',
      max_file_mb: 500,
      audio: 'required, -23 LUFS',
    },
    assets_required: [
      { asset_role: 'video', asset_type: 'video', required: true },
      { asset_role: 'thumbnail', asset_type: 'image', required: false },
    ],
  },
  {
    format_id: 'display_300x250',
    name: 'Display — Medium Rectangle 300×250',
    type: 'display',
    description: 'Standard medium rectangle served across MeridianPost article pages.',
    requirements: {
      dimensions: '300x250',
      mime_types: ['image/png', 'image/jpeg', 'image/gif'],
      max_file_kb: 200,
      click_url: 'required, https only',
    },
    assets_required: [
      { asset_role: 'image', asset_type: 'image', required: true, width: 300, height: 250 },
    ],
  },
  {
    format_id: 'display_728x90',
    name: 'Display — Leaderboard 728×90',
    type: 'display',
    description: 'Leaderboard above the fold on MeridianPost section fronts.',
    requirements: {
      dimensions: '728x90',
      mime_types: ['image/png', 'image/jpeg', 'image/gif'],
      max_file_kb: 200,
      click_url: 'required, https only',
    },
    assets_required: [
      { asset_role: 'image', asset_type: 'image', required: true, width: 728, height: 90 },
    ],
  },
  {
    format_id: 'display_970x250',
    name: 'Display — Billboard 970×250',
    type: 'display',
    description: 'Homepage billboard, 100% share of voice while live.',
    requirements: {
      dimensions: '970x250',
      mime_types: ['image/png', 'image/jpeg'],
      max_file_kb: 350,
      click_url: 'required, https only',
    },
    assets_required: [
      { asset_role: 'image', asset_type: 'image', required: true, width: 970, height: 250 },
    ],
  },
  {
    format_id: 'audio_30s',
    name: 'Audio — 30s Mid-roll',
    type: 'audio',
    description: 'Host-adjacent mid-roll across the Meridian Audio podcast network.',
    requirements: {
      duration_ms: { min: 15000, max: 30000 },
      mime_types: ['audio/mpeg', 'audio/mp4'],
      loudness: '-16 LUFS',
    },
    assets_required: [{ asset_role: 'audio', asset_type: 'audio', required: true }],
  },
];

// ---------------------------------------------------------------------------
// Products (returned by get_products)
// tags drive the demo's brief-matching; a production sales agent would use an
// LLM to interpret the brief against inventory. min_spend/daily_avails feed
// the ad server's feasibility checks.
// ---------------------------------------------------------------------------

export const PRODUCTS = [
  {
    product_id: 'prod_ctv_primetime',
    name: 'Meridian+ CTV — Primetime Streaming',
    description:
      'Guaranteed 30s pods in primetime streaming content on Meridian+. Big-screen, co-viewed, brand-safe environment with household-level geo targeting.',
    channel: 'ctv',
    format_ids: ['video_30s_hosted'],
    delivery_type: 'guaranteed',
    pricing_options: [
      {
        pricing_option_id: 'cpm_usd_fixed',
        model: 'cpm',
        currency: 'USD',
        price: 34.0,
        is_fixed_price: true,
      },
    ],
    publisher_properties: [{ publisher_domain: PUBLISHER.domain, property_ids: ['prop_meridian_plus'] }],
    signal_targeting_allowed: true,
    targeting_capabilities: ['geo_metros', 'dayparts', 'frequency_cap'],
    measurement_terms: { billing_event: 'impression', viewability_standard: 'MRC' },
    performance_standards: [{ metric: 'completion_rate', threshold: 0.9 }],
    min_spend: 10000,
    daily_avail_impressions: 400000,
    tags: ['ctv', 'video', 'streaming', 'premium', 'awareness', 'primetime', 'reach', 'commuter', 'urban'],
  },
  {
    product_id: 'prod_ctv_ron',
    name: 'Meridian+ CTV — Run of Network',
    description:
      'Non-guaranteed 15/30s video across all Meridian+ content, cleared in a first-look auction.',
    channel: 'ctv',
    format_ids: ['video_30s_hosted'],
    delivery_type: 'non_guaranteed',
    pricing_options: [
      {
        pricing_option_id: 'cpm_usd_auction',
        model: 'cpm',
        currency: 'USD',
        floor_price: 18.0,
        price_guidance: { p25: 19.5, p50: 22.0, p75: 25.5 },
        is_fixed_price: false,
      },
    ],
    publisher_properties: [{ publisher_domain: PUBLISHER.domain, property_ids: ['prop_meridian_plus'] }],
    signal_targeting_allowed: true,
    targeting_capabilities: ['geo_metros', 'frequency_cap'],
    measurement_terms: { billing_event: 'impression', viewability_standard: 'MRC' },
    performance_standards: [],
    min_spend: 2500,
    daily_avail_impressions: 900000,
    tags: ['ctv', 'video', 'streaming', 'efficiency', 'awareness'],
  },
  {
    product_id: 'prod_display_homepage',
    name: 'MeridianPost.com — Homepage Billboard Takeover',
    description:
      'Guaranteed 100% SOV billboard (970×250) on the MeridianPost homepage. High-impact news environment.',
    channel: 'display',
    format_ids: ['display_970x250'],
    delivery_type: 'guaranteed',
    pricing_options: [
      {
        pricing_option_id: 'cpm_usd_fixed',
        model: 'cpm',
        currency: 'USD',
        price: 22.0,
        is_fixed_price: true,
      },
    ],
    publisher_properties: [{ publisher_domain: PUBLISHER.domain, property_ids: ['prop_meridianpost'] }],
    signal_targeting_allowed: false,
    targeting_capabilities: ['dayparts'],
    measurement_terms: { billing_event: 'impression', viewability_standard: 'MRC' },
    performance_standards: [{ metric: 'viewability', threshold: 0.8 }],
    min_spend: 15000,
    daily_avail_impressions: 600000,
    tags: ['display', 'news', 'premium', 'takeover', 'launch'],
  },
  {
    product_id: 'prod_display_ros',
    name: 'MeridianPost.com — Run-of-Site Display',
    description:
      'Non-guaranteed standard display (300×250, 728×90, 300×600) across all MeridianPost editorial. Metro-level geo targeting, auction-cleared above the floor.',
    channel: 'display',
    format_ids: ['display_300x250', 'display_728x90'],
    delivery_type: 'non_guaranteed',
    pricing_options: [
      {
        pricing_option_id: 'cpm_usd_auction',
        model: 'cpm',
        currency: 'USD',
        floor_price: 6.0,
        price_guidance: { p25: 7.2, p50: 8.5, p75: 10.2 },
        is_fixed_price: false,
      },
    ],
    publisher_properties: [{ publisher_domain: PUBLISHER.domain, property_ids: ['prop_meridianpost'] }],
    signal_targeting_allowed: true,
    targeting_capabilities: ['geo_metros', 'frequency_cap', 'contextual_sections'],
    measurement_terms: { billing_event: 'impression', viewability_standard: 'MRC' },
    performance_standards: [{ metric: 'viewability', threshold: 0.65 }],
    min_spend: 1000,
    daily_avail_impressions: 2000000,
    tags: ['display', 'news', 'efficiency', 'geo', 'commuter', 'urban', 'retargeting'],
  },
  {
    product_id: 'prod_podcast_midroll',
    name: 'Meridian Audio — Podcast Mid-roll',
    description: 'Non-guaranteed 30s mid-rolls across the Meridian Audio podcast network.',
    channel: 'audio',
    format_ids: ['audio_30s'],
    delivery_type: 'non_guaranteed',
    pricing_options: [
      {
        pricing_option_id: 'cpm_usd_auction',
        model: 'cpm',
        currency: 'USD',
        floor_price: 16.0,
        price_guidance: { p25: 17.0, p50: 19.0, p75: 22.0 },
        is_fixed_price: false,
      },
    ],
    publisher_properties: [{ publisher_domain: PUBLISHER.domain, property_ids: ['prop_meridian_audio'] }],
    signal_targeting_allowed: false,
    targeting_capabilities: ['show_categories'],
    measurement_terms: { billing_event: 'impression' },
    performance_standards: [],
    min_spend: 2000,
    daily_avail_impressions: 250000,
    tags: ['audio', 'podcast', 'consideration'],
  },
];

export const findFormat = (formatId) => FORMATS.find((f) => f.format_id === formatId);
export const findProduct = (productId) => PRODUCTS.find((p) => p.product_id === productId);

const STOPWORDS = new Set(
  'a an the and or for with to of in on at is are be our we us their its this that targeting target audience campaign brand'.split(' '),
);

// Lightweight brief interpreter: keyword/tag overlap + structured filters.
// Returns matched products (with brief_relevance) and filter diagnostics.
export function matchProducts({ brief = '', filters = {} }) {
  const words = new Set(
    brief
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOPWORDS.has(w)),
  );
  // Map common brief vocabulary onto catalog tags.
  const synonyms = {
    'connected-tv': 'ctv', tv: 'ctv', streaming: 'streaming', video: 'video',
    banners: 'display', banner: 'display', display: 'display',
    commuters: 'commuter', commuter: 'commuter', commuting: 'commuter',
    city: 'urban', cities: 'urban', urban: 'urban', metro: 'urban',
    awareness: 'awareness', launch: 'launch', reach: 'reach',
    podcast: 'podcast', audio: 'audio', evening: 'primetime', primetime: 'primetime',
  };
  const wanted = new Set();
  for (const w of words) if (synonyms[w]) wanted.add(synonyms[w]);
  for (const w of words) wanted.add(w);

  const diagnostics = [];
  const out = [];
  for (const product of PRODUCTS) {
    if (filters.channels?.length && !filters.channels.includes(product.channel)) {
      diagnostics.push(`${product.product_id} excluded: channel '${product.channel}' not in requested channels [${filters.channels.join(', ')}]`);
      continue;
    }
    if (filters.budget_range?.max && product.min_spend > filters.budget_range.max) {
      diagnostics.push(`${product.product_id} excluded: min spend $${product.min_spend} exceeds budget ceiling`);
      continue;
    }
    const hits = product.tags.filter((t) => wanted.has(t));
    const relevance =
      hits.length > 0
        ? `Matches brief on: ${hits.join(', ')}`
        : 'In-channel inventory; no direct brief signal matched';
    out.push({ product, relevance, score: hits.length });
  }
  out.sort((a, b) => b.score - a.score);
  return { matches: out, diagnostics };
}

// Public product shape (what goes over the wire — internal fields stripped).
// estimated_daily_impressions lets buyers plan budgets against real capacity
// (geo-targeted buys only reach a slice of the run-of-network audience).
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
