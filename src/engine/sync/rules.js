// @ts-check
/**
 * Default XP award rules, from the canonical table in #9:
 *
 *   commit   10 XP each for the first 20 per local day, 1 XP for the next 20, 0 after 40
 *   PR opened 15 · PR merged 50 · review 15 · issue opened/closed 10
 *   streak multiplier = min(2.0, 1 + 0.05 * streakDays) as of the activity's local date
 *   awardedXp = round(baseXp * multiplier)
 *
 * The domain rules belong to #32; this module is the seam it replaces. The
 * pipeline passes `rules` through, so swapping it changes no pipeline code.
 * Item XP bonuses (#9: capped at 20%) are left to #32 and #40.
 */

export const RULES_VERSION = 1
export const BASE_XP = Object.freeze({
  pr_opened: 15,
  pr_merged: 50,
  pr_reviewed: 15,
  issue_opened: 10,
  issue_closed: 10,
})
export const COMMIT_TIERS = Object.freeze([
  { upTo: 20, xp: 10 },
  { upTo: 40, xp: 1 },
])
export const MAX_STREAK_MULTIPLIER = 2

/**
 * XP for `units` commits when `already` commits were counted earlier that day.
 * @param {number} already @param {number} units
 */
export function commitXp(already, units) {
  let xp = 0
  for (let n = already + 1; n <= already + units; n += 1) {
    const tier = COMMIT_TIERS.find((t) => n <= t.upTo)
    if (!tier) break
    xp += tier.xp
  }
  return xp
}

/** @param {string} date YYYY-MM-DD @param {number} days */
function shiftDate(date, days) {
  const d = new Date(`${date}T00:00:00.000Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/**
 * Consecutive active local days ending on `date` (inclusive).
 * @param {Set<string>} activeDates @param {string} date
 */
export function streakDays(activeDates, date) {
  let days = 0
  while (activeDates.has(shiftDate(date, -days))) days += 1
  return days
}

/** @param {number} days */
export const streakMultiplier = (days) => Math.min(MAX_STREAK_MULTIPLIER, Math.round((1 + 0.05 * days) * 100) / 100)

/**
 * @typedef {import('./normalize.js').NormalizedActivity['payload']} ActivityPayload
 * @typedef {{ baseXp: number, multiplier: number, awardedXp: number, meta: Record<string, any> }} Award
 * @typedef {{
 *   award(activity: ActivityPayload, history: { activeDates: Set<string>, commitsOn(date: string): number }): Award | null
 * }} AwardRules
 */

/** @type {AwardRules} */
export const defaultRules = {
  award(activity, history) {
    let baseXp
    if (activity.kind === 'commit') baseXp = commitXp(history.commitsOn(activity.localDate), activity.units)
    else baseXp = BASE_XP[/** @type {keyof typeof BASE_XP} */ (activity.kind)]
    if (baseXp === undefined) return null
    const days = streakDays(history.activeDates, activity.localDate)
    const multiplier = streakMultiplier(days)
    return {
      baseXp,
      multiplier,
      awardedXp: Math.round(baseXp * multiplier),
      meta: { streakDays: days, rulesVersion: RULES_VERSION },
    }
  },
}
