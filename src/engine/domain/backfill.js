// @ts-check
/**
 * Contribution backfill (PRD sections 8.3 and 9.2, ADR-0001 D9). Pure.
 *
 * - GraphQL contribution days are used only for local dates that event data
 *   does not cover, so no date is counted from both sources.
 * - Each uncovered active date earns `min(count, 20)` legacy XP once
 *   (`award:backfill:day:<date>`), with no streak multiplier.
 * - The window summary (PR 20, review 3, issue 3 each) is awarded once ever
 *   (`award:backfill:summary`).
 * - Uncovered active dates are returned as `estimated` days for streaks.
 *   Backfill never creates battles.
 */
import { dayNumber } from './calendar.js'

export const BACKFILL_MAX_DAYS = 365
export const LEGACY_DAY_CAP = 20
export const SUMMARY_XP = Object.freeze({ pullRequests: 20, reviews: 3, issues: 3 })

/**
 * @param {{ days: readonly { date: string, count: number }[], eventDates: Iterable<string>,
 *   totals?: { pullRequests?: number, reviews?: number, issues?: number } | null, rulesVersion: number }} input
 *   `totals` is given only for the first backfill; its award id makes a second one a no-op anyway.
 *   `rulesVersion` is the engine's RULES_VERSION, recorded on every award.
 */
export function planBackfill({ days, eventDates, totals = null, rulesVersion }) {
  if (!Number.isInteger(rulesVersion) || rulesVersion < 1)
    throw new RangeError('rulesVersion must be a positive integer')
  const covered = new Set(eventDates)
  if (days.length) {
    const numbers = days.map((d) => dayNumber(d.date))
    if (Math.max(...numbers) - Math.min(...numbers) + 1 > BACKFILL_MAX_DAYS) {
      throw new RangeError(`backfill covers at most ${BACKFILL_MAX_DAYS} days`)
    }
  }
  /** @type {{ type: string, id: string, payload: Record<string, unknown> }[]} */
  const entries = []
  /** @type {Record<string, 'event'|'aggregate'>} */
  const coverage = {}
  const estimatedDates = []
  const seen = new Set()
  for (const { date, count } of [...days].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    if (seen.has(date)) continue // GitHub never repeats a date; a caller merging windows might
    seen.add(date)
    if (covered.has(date)) {
      coverage[date] = 'event'
      continue
    }
    coverage[date] = 'aggregate'
    if (!(count > 0)) continue
    estimatedDates.push(date)
    const xp = Math.min(count, LEGACY_DAY_CAP)
    entries.push({
      type: 'xp_award',
      id: `award:backfill:day:${date}`,
      payload: {
        entryType: 'backfill',
        label: 'legacy',
        date,
        count,
        baseXp: xp,
        multiplier: 1,
        awardedXp: xp,
        rulesVersion,
      },
    })
  }
  if (totals) {
    const pr = totals.pullRequests ?? 0
    const rv = totals.reviews ?? 0
    const is = totals.issues ?? 0
    const xp = pr * SUMMARY_XP.pullRequests + rv * SUMMARY_XP.reviews + is * SUMMARY_XP.issues
    if (xp > 0) {
      entries.push({
        type: 'xp_award',
        id: 'award:backfill:summary',
        payload: {
          entryType: 'backfill',
          label: 'legacy',
          totals: { pullRequests: pr, reviews: rv, issues: is },
          baseXp: xp,
          multiplier: 1,
          awardedXp: xp,
          rulesVersion,
        },
      })
    }
  }
  return { entries, coverage, estimatedDates }
}
