// Meridian's creative review system — the policy gate every creative passes
// through during sync_creatives. Runs deterministic checks that stand in for
// the publisher's ad-quality pipeline (malware scan, specs, content policy).

import { findFormat } from './catalog.js';

// Claims that need substantiation under Meridian's ad policy.
const CLAIM_PATTERNS = [
  { re: /#\s?1|number\s+one/i, code: 'UNSUBSTANTIATED_RANKING' },
  { re: /doctor[-\s]recommended|clinically proven/i, code: 'UNSUBSTANTIATED_ENDORSEMENT' },
  { re: /\bguaranteed\b(?!.*terms)/i, code: 'UNSUBSTANTIATED_GUARANTEE' },
  { re: /\bcure[sd]?\b|\bmiracle\b/i, code: 'HEALTH_CLAIM' },
];

export function reviewCreative(creative) {
  const checks = [];
  const fail = (check, detail) => checks.push({ check, pass: false, detail });
  const pass = (check, detail) => checks.push({ check, pass: true, detail });

  const format = findFormat(creative.format_id);
  if (!format) {
    fail('format', `Unknown format_id '${creative.format_id}'`);
    return verdict(creative, checks, 'UNKNOWN_FORMAT');
  }
  pass('format', `Format '${format.format_id}' recognized`);

  // Required assets present and within spec.
  let specCode = null;
  for (const req of format.assets_required) {
    const asset = creative.assets?.[req.asset_role];
    if (req.required && !asset) {
      fail('assets', `Missing required asset role '${req.asset_role}'`);
      specCode = 'MISSING_ASSET';
      continue;
    }
    if (!asset) continue;
    if (req.width && (asset.width !== req.width || asset.height !== req.height)) {
      fail('dimensions', `'${req.asset_role}' is ${asset.width}×${asset.height}, format requires ${req.width}×${req.height}`);
      specCode = 'WRONG_DIMENSIONS';
    } else if (req.width) {
      pass('dimensions', `'${req.asset_role}' matches ${req.width}×${req.height}`);
    }
    const maxDur = format.requirements?.duration_ms?.max;
    if (maxDur && asset.duration_ms && asset.duration_ms > maxDur) {
      fail('duration', `Asset runs ${asset.duration_ms}ms, format caps at ${maxDur}ms`);
      specCode = 'DURATION_EXCEEDED';
    } else if (maxDur && asset.duration_ms) {
      pass('duration', `${asset.duration_ms}ms within ${maxDur}ms cap`);
    }
  }

  // Display creatives must have a secure clickthrough.
  if (format.type === 'display') {
    if (!creative.click_url) {
      fail('click_url', 'Display creative is missing click_url');
      specCode = specCode || 'MISSING_CLICK_URL';
    } else if (!creative.click_url.startsWith('https://')) {
      fail('click_url', 'click_url must be https');
      specCode = specCode || 'INSECURE_CLICK_URL';
    } else {
      pass('click_url', 'Secure clickthrough present');
    }
  }

  // Content policy scan over visible copy.
  const copy = [creative.name, creative.copy_text].filter(Boolean).join(' ');
  let policyCode = null;
  for (const { re, code } of CLAIM_PATTERNS) {
    const m = copy.match(re);
    if (m && !creative.substantiation_url) {
      fail('content_policy', `Copy contains "${m[0]}" — ${code.replaceAll('_', ' ').toLowerCase()} requires substantiation on file`);
      policyCode = policyCode || code;
    }
  }
  if (!policyCode) pass('content_policy', 'No restricted claims detected');

  return verdict(creative, checks, specCode || policyCode);
}

function verdict(creative, checks, failCode) {
  const failed = checks.filter((c) => !c.pass);
  return {
    creative_id: creative.creative_id,
    status: failed.length ? 'rejected' : 'approved',
    checks,
    rejection: failed.length
      ? {
          code: failCode || 'POLICY_VIOLATION',
          message: failed.map((f) => f.detail).join('; '),
          suggestion:
            failCode?.startsWith('UNSUBSTANTIATED')
              ? 'Remove the claim or provide a substantiation_url, then re-sync the creative.'
              : 'Fix the flagged asset/spec issue and re-sync the creative.',
        }
      : null,
  };
}
