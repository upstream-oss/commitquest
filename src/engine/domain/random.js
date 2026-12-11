// @ts-check
/**
 * Seeded randomness for game rules (ADR-0001 D5, D11). Game code never calls
 * Math.random(): every draw comes from a generator seeded by a stable key, so
 * the same key always gives the same sequence on every machine.
 *
 * Shared by quests (#37) and combat (#40). Keep the copies in both PRs
 * byte-identical.
 */

/**
 * 32-bit FNV-1a hash of a string's UTF-16 code units.
 * @param {string} text
 * @returns {number} unsigned 32-bit integer
 */
export function fnv1a32(text) {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/**
 * mulberry32: a small, fast generator with a 32-bit state.
 * @param {number} seed  unsigned 32-bit integer
 * @returns {() => number} draws in [0, 1)
 */
export function mulberry32(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * A generator seeded by the FNV-1a hash of `key`.
 * @param {string} key  for example `battle:PR_kwDO...` or `quests:2026-12-05`
 */
export const rngFor = (key) => mulberry32(fnv1a32(key))
