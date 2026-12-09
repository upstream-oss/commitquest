// @ts-check
/**
 * Streaks on local calendar dates (PRD §9.5). Pure: dates
 * are `YYYY-MM-DD` strings already computed in the user's timezone, and
 * "today" is always passed in.
 *
 * - A date is active when it has a qualifying activity by a person (not a bot): any
 *   counted kind by default, or commits only (`config.gameplay.streakActivity = 'commits'`).
 *   Attribution doesn't matter here; it only limits who earns XP.
 * - Backfilled days (`backfill_day`, with a contribution count) reconstruct a streak
 *   (PRD §9.5). They can't be told apart as commits, so commits-only mode ignores them.
 *   Marking such a streak "estimated" is up to the caller, which knows where each day came from.
 * - The award multiplier uses the streak as of the activity's own date,
 *   that date included: day 1 = 1.05, day 9 = 1.45, day 20+ = 2.0.
 * - The displayed streak ends today, or yesterday while today has no
 *   activity yet.
 * - "Focused" is a label at 7+ days; it adds no XP.
 */

import { countedUnits, isBot } from './activity.js'

export const DEFAULT_MAX_MULTIPLIER = 2
export const DEFAULT_FOCUSED_AT = 7
const QUALIFYING = new Set([
  'commit',
  'pr_opened',
  'pr_merged',
  'pr_reviewed',
  'issue_opened',
  'issue_closed',
  'backfill_day',
])
const DATE = /^\d{4}-\d{2}-\d{2}$/

/** @param {string} date @param {number} days */
export function shiftDate(date, days) {
  if (!Number.isInteger(days)) throw new RangeError(`days must be an integer, got ${days}`)
  if (!DATE.test(date)) throw new RangeError(`expected YYYY-MM-DD, got ${date}`)
  const d = new Date(`${date}T00:00:00.000Z`)
  // Rejects dates that don't exist, such as 2026-02-31, instead of rolling them over.
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) {
    throw new RangeError(`not a calendar date: ${date}`)
  }
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/**
 * Active local dates from activities.
 * @param {{
 *   kind: string, localDate: string, units?: number, mergeCommits?: number,
 *   actor?: string|null, attribution?: string
 * }[]} activities
 * @param {{ streakActivity?: 'any'|'commits' }} [options]
 */
export function activeDates(activities, { streakActivity = 'any' } = {}) {
  const dates = new Set()
  for (const a of activities) {
    if (!QUALIFYING.has(a.kind)) continue
    if (streakActivity === 'commits' && a.kind !== 'commit') continue
    if (isBot(a.actor)) continue // a bot's activity doesn't make an active day
    if (countedUnits(a) <= 0) continue // a push of only merge commits is not an active day
    dates.add(a.localDate)
  }
  return dates
}

/** Consecutive active days ending on `date`, inclusive. @param {Set<string>} dates @param {string} date */
export function streakAsOf(dates, date) {
  let days = 0
  while (dates.has(shiftDate(date, -days))) days += 1
  return days
}

/** @param {Set<string>} dates */
export function longestStreak(dates) {
  let longest = 0
  for (const date of dates) {
    if (dates.has(shiftDate(date, -1))) continue // not the start of a run
    let length = 1
    while (dates.has(shiftDate(date, length))) length += 1
    longest = Math.max(longest, length)
  }
  return longest
}

/**
 * Multiplier for a streak length: clamp(1 + 0.05 * days, 1, max), to 2 decimals.
 * @param {number} days @param {number} [max]  at least 1; a lower cap would cut every award
 */
export function streakMultiplier(days, max = DEFAULT_MAX_MULTIPLIER) {
  if (!Number.isInteger(days) || days < 0) throw new RangeError(`days must be an integer >= 0, got ${days}`)
  if (!Number.isFinite(max) || max < 1) throw new RangeError(`the multiplier cap must be a number >= 1, got ${max}`)
  return Math.min(max, Math.max(1, Math.round((1 + 0.05 * days) * 100) / 100))
}

/**
 * The streak to display today (StreakDTO fields, minus timezone and label text).
 * @param {Set<string>} dates @param {string} today
 * @param {{ maxMultiplier?: number, focusedAt?: number }} [options]
 */
export function currentStreak(
  dates,
  today,
  { maxMultiplier = DEFAULT_MAX_MULTIPLIER, focusedAt = DEFAULT_FOCUSED_AT } = {},
) {
  const activeToday = dates.has(today)
  const currentDays = activeToday ? streakAsOf(dates, today) : streakAsOf(dates, shiftDate(today, -1))
  const past = [...dates].filter((d) => d <= today).sort()
  return {
    currentDays,
    longestDays: longestStreak(new Set(past)), // dates after today (bad data) never count
    multiplier: streakMultiplier(currentDays, maxMultiplier),
    lastActiveDate: past.length ? past[past.length - 1] : null,
    activeToday,
    focused: currentDays >= focusedAt,
  }
}
