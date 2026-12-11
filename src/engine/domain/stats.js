// @ts-check
/**
 * Character stats (PRD section 9.3, ADR-0001 D8). Pure.
 *
 * - Window: the trailing 30 local days including today.
 * - STR from commits, INT from reviews given, CON from distinct repositories,
 *   all from event-level activity; DEX from the current streak. Aggregate
 *   backfill has no per-kind detail, so it never feeds STR, INT or CON.
 * - A merged PR counts once, by PR node id; it is not a commit.
 * - effective = clamp(0, 99, base + class + items + buffs). The class adds +3
 *   to its primary stat; its content `stat_bonus` is display-only in v1.
 * - Every value comes with its formula, inputs and bonus sources, so it can be
 *   explained.
 */
import { trailingWindow } from './calendar.js'

export const STATS_WINDOW_DAYS = 30
export const CLASS_PRIMARY_BONUS = 3
export const STAT_KEYS = /** @type {const} */ (['str', 'int', 'dex', 'con'])

/**
 * @typedef {typeof STAT_KEYS[number]} StatKey
 * @typedef {{ kind: string, localDate: string, units?: number, repo?: string | null, prNodeId?: string | null,
 *   coverage?: 'event'|'aggregate'|'estimated' }} StatActivity
 * @typedef {{ commits: number, reviews: number, streakDays: number, repos: number }} StatInputs
 */

/** stat: [input, divisor] in `10 + round(6 × log2(1 + input / divisor))` */
export const STAT_FORMULAS = Object.freeze({
  str: /** @type {const} */ (['commits', 25]),
  int: /** @type {const} */ (['reviews', 10]),
  dex: /** @type {const} */ (['streakDays', 3]),
  con: /** @type {const} */ (['repos', 2]),
})

/** @param {number} n */
const clampStat = (n) => Math.min(99, Math.max(0, n))

/**
 * Inputs for the stats window.
 * @param {readonly StatActivity[]} activities
 * @param {{ today: string, currentStreakDays: number, windowDays?: number }} options
 */
export function statInputs(activities, { today, currentStreakDays, windowDays = STATS_WINDOW_DAYS }) {
  const { start, end } = trailingWindow(today, windowDays)
  let commits = 0
  let reviews = 0
  const repos = new Set()
  const merged = new Set()
  for (const a of activities) {
    if ((a.coverage ?? 'event') !== 'event') continue
    if (a.localDate < start || a.localDate > end) continue
    if (a.repo) repos.add(a.repo)
    if (a.kind === 'commit') commits += a.units ?? 1
    else if (a.kind === 'pr_reviewed') reviews += 1
    else if (a.kind === 'pr_merged' && a.prNodeId) merged.add(a.prNodeId)
  }
  return {
    window: { start, end, days: windowDays },
    inputs: /** @type {StatInputs} */ ({
      commits,
      reviews,
      streakDays: Math.max(0, currentStreakDays),
      repos: repos.size,
    }),
    mergedPrs: merged.size,
  }
}

/** @param {StatInputs} inputs @returns {Record<StatKey, number>} */
export function baseStats(inputs) {
  return /** @type {Record<StatKey, number>} */ (
    Object.fromEntries(
      STAT_KEYS.map((stat) => {
        const [input, divisor] = STAT_FORMULAS[stat]
        return [stat, 10 + Math.round(6 * Math.log2(1 + inputs[input] / divisor))]
      }),
    )
  )
}

/**
 * Effective stats with an explanation of each.
 * @param {{ inputs: StatInputs, classPrimary?: StatKey | null,
 *   items?: { itemId: string, stat_bonus?: Partial<Record<StatKey, number>> }[],
 *   buffs?: { id: string, stat: StatKey, bonus: number }[] }} input
 */
export function effectiveStats({ inputs, classPrimary = null, items = [], buffs = [] }) {
  const base = baseStats(inputs)
  /** @type {Record<StatKey, { value: number, base: number, formula: string, input: { name: string, value: number },
   *   bonuses: { source: string, bonus: number }[] }>} */
  const out = /** @type {any} */ ({})
  for (const stat of STAT_KEYS) {
    const [name, divisor] = STAT_FORMULAS[stat]
    /** @type {{ source: string, bonus: number }[]} */
    const bonuses = []
    if (classPrimary === stat) bonuses.push({ source: 'class', bonus: CLASS_PRIMARY_BONUS })
    for (const item of items) {
      const bonus = item.stat_bonus?.[stat] ?? 0
      if (bonus) bonuses.push({ source: `item:${item.itemId}`, bonus })
    }
    for (const buff of buffs)
      if (buff.stat === stat && buff.bonus) bonuses.push({ source: `buff:${buff.id}`, bonus: buff.bonus })
    const total = base[stat] + bonuses.reduce((sum, b) => sum + b.bonus, 0)
    out[stat] = {
      value: clampStat(total),
      base: base[stat],
      formula: `10 + round(6 × log2(1 + ${name}/${divisor}))`,
      input: { name, value: inputs[name] },
      bonuses,
    }
  }
  return out
}
