// Voltaic Cycles' creative library — the assets the buyer agent has on hand
// for the EcoRide One launch. One display unit intentionally carries an
// unsubstantiated claim so the demo exercises the seller's policy rejection
// and the buyer's automatic recovery.

export const ADVERTISER = {
  name: 'Voltaic Cycles',
  domain: 'voltaiccycles.example',
  product: 'EcoRide One commuter e-bike',
};

export const CREATIVE_LIBRARY = [
  {
    creative_id: 'cr_ecoride_ctv_30',
    name: "EcoRide One — 'City Mornings' :30",
    format_id: 'video_30s_hosted',
    copy_text: 'Skip traffic. Skip the gym guilt. EcoRide One — your commute, electrified.',
    assets: {
      video: {
        asset_type: 'video',
        url: 'https://cdn.voltaiccycles.example/ecoride/city-mornings-30s.mp4',
        width: 1920,
        height: 1080,
        duration_ms: 29500,
        mime_type: 'video/mp4',
      },
      thumbnail: {
        asset_type: 'image',
        url: 'https://cdn.voltaiccycles.example/ecoride/city-mornings-thumb.jpg',
        width: 1920,
        height: 1080,
      },
    },
  },
  {
    creative_id: 'cr_ecoride_300x250_claims',
    name: "EcoRide One — '#1 Doctor-Recommended E-Bike' 300×250",
    format_id: 'display_300x250',
    copy_text: 'The #1 doctor-recommended e-bike. Commute electric.',
    click_url: 'https://voltaiccycles.example/ecoride?utm_campaign=launch',
    assets: {
      image: {
        asset_type: 'image',
        url: 'https://cdn.voltaiccycles.example/ecoride/banner-claims-300x250.png',
        width: 300,
        height: 250,
        file_kb: 84,
      },
    },
  },
  {
    creative_id: 'cr_ecoride_300x250_happy',
    name: "EcoRide One — 'Commute Electric, Arrive Happy' 300×250",
    format_id: 'display_300x250',
    copy_text: 'Commute electric. Arrive happy. EcoRide One, from $1,799.',
    click_url: 'https://voltaiccycles.example/ecoride?utm_campaign=launch',
    assets: {
      image: {
        asset_type: 'image',
        url: 'https://cdn.voltaiccycles.example/ecoride/banner-happy-300x250.png',
        width: 300,
        height: 250,
        file_kb: 91,
      },
    },
  },
  {
    creative_id: 'cr_ecoride_728x90',
    name: "EcoRide One — 'Beat the Bus' 728×90",
    format_id: 'display_728x90',
    copy_text: 'Beat the bus every morning. EcoRide One.',
    click_url: 'https://voltaiccycles.example/ecoride?utm_campaign=launch',
    assets: {
      image: {
        asset_type: 'image',
        url: 'https://cdn.voltaiccycles.example/ecoride/banner-bus-728x90.png',
        width: 728,
        height: 90,
        file_kb: 62,
      },
    },
  },
];

export const findCreative = (creativeId) => CREATIVE_LIBRARY.find((c) => c.creative_id === creativeId);

// Find a compliant fallback in the library: same format, different creative.
export function findAlternative(rejectedId) {
  const rejected = findCreative(rejectedId);
  return CREATIVE_LIBRARY.find(
    (c) => c.creative_id !== rejectedId && c.format_id === rejected?.format_id,
  );
}
