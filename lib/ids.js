import crypto from 'node:crypto';

export function id(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
}

export function nowIso() {
  return new Date().toISOString();
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Deterministic RNG (mulberry32) so every demo run tells the same story.
export function seededRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const round2 = (n) => Math.round(n * 100) / 100;
