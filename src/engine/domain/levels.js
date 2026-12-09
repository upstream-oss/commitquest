// @ts-check
/**
 * Level curve (PRD §9.1). Pure.
 *
 *   xpForLevel(L) = round(100 * (L - 1)^1.5)   cumulative XP to reach level L; L1 = 0
 *   L2 = 100, L3 = 283, L12 = 3648, L99 = 97015
 *
 * Levels stop at 99; XP keeps accumulating.
 * The PRD's level table lists L12 as 3,637, but its own formula gives 3,648 (100 × 11^1.5 =
 * 3648.3). The formula wins here; the table value is a typo that #34 corrects.
 */

export const MAX_LEVEL = 99

/** @param {number} level */
export function xpForLevel(level) {
  if (!Number.isInteger(level) || level < 1) throw new RangeError(`level must be an integer >= 1, got ${level}`)
  return Math.round(100 * Math.pow(Math.min(level, MAX_LEVEL) - 1, 1.5))
}

/** Highest level whose threshold is <= totalXp, capped at 99. @param {number} totalXp */
export function levelFromXp(totalXp) {
  if (!Number.isFinite(totalXp) || totalXp < 0) throw new RangeError(`totalXp must be >= 0, got ${totalXp}`)
  // Invert the curve, then correct for rounding at the boundary.
  let level = Math.min(MAX_LEVEL, Math.floor(Math.pow(totalXp / 100, 2 / 3)) + 1)
  while (level < MAX_LEVEL && xpForLevel(level + 1) <= totalXp) level += 1
  while (level > 1 && xpForLevel(level) > totalXp) level -= 1
  return level
}

/**
 * The CharacterDTO `level` and `xp` block. At level 99, `span` is 0 and `percent` is 100,
 * while `intoLevel` keeps counting (`total - currentLevelXp`); UIs should draw from `percent`.
 * @param {number} totalXp
 */
export function xpProgress(totalXp) {
  const level = levelFromXp(totalXp)
  const currentLevelXp = xpForLevel(level)
  const nextLevelXp = level >= MAX_LEVEL ? currentLevelXp : xpForLevel(level + 1)
  const span = nextLevelXp - currentLevelXp
  const intoLevel = totalXp - currentLevelXp
  const percent = span === 0 ? 100 : Math.min(100, Math.floor((intoLevel / span) * 100))
  return { level, xp: { total: totalXp, currentLevelXp, nextLevelXp, intoLevel, span, percent } }
}

/**
 * Level-ups when the total goes from `before` to `after`: one entry per jump, not one
 * per level, so 0 to 300 XP is `[{ from: 1, to: 3 }]`. Matches `SyncResult.levelUps`.
 * @param {number} before @param {number} after
 * @returns {{ from: number, to: number }[]}
 */
export function levelUps(before, after) {
  const from = levelFromXp(before)
  const to = levelFromXp(after)
  return to > from ? [{ from, to }] : []
}
