// @ts-check
/**
 * XP awards (PRD §9.2, #9). Pure: no I/O, no clock, no randomness.
 *
 *   commit        10 XP each for the first 20 per local day, 1 XP for the next 20, 0 after 40
 *   PR opened 15 · PR merged 50 · review 15 · issue opened 10 · issue closed 10 · battle win 10
 *   awardedXp = round(baseXp × streakMultiplier × (1 + itemXpBonus))
 *   streakMultiplier: streak as of the activity's local date (./streak.js)
 *   itemXpBonus: sum of equipped `xp_bonus` effects, capped at +20%
 *
 * Anti-inflation:
 *   - bots and merge commits earn nothing (`mergeCommits` of a push are not counted);
 *   - only `authored` and `reviewed` attribution earns XP;
 *   - the commit tiers cap daily commit XP at 220 before multipliers;
 *   - "Focused" is a label, never a second bonus.
 *
 * An award can have `baseXp: 0` once the daily commit cap is reached. It is still returned,
 * so the journal shows why nothing was earned; callers that don't want it can skip it.
 * Activities that earn nothing at all (bots, merge-only pushes, other attribution) get no
 * award and are not recorded as zero awards.
 *
 * Awards are immutable. A commit with an earlier timestamp that arrives in a later sync is
 * tiered after the commits already awarded that day, never ahead of them.
 *
 * Every award stores its base, multiplier, bonus and `rulesVersion`, so a
 * later rule change never rewrites history.
 */
import { countedUnits, earnsCredit } from './activity.js'
import { activeDates, streakAsOf, streakMultiplier, DEFAULT_MAX_MULTIPLIER } from './streak.js'

export const RULES_VERSION = 1
export const BASE_XP = Object.freeze({
  pr_opened: 15,
  pr_merged: 50,
  pr_reviewed: 15,
  issue_opened: 10,
  issue_closed: 10,
  battle_win: 10,
})
export const COMMIT_XP = Object.freeze({ full: 10, reduced: 1 })
export const DEFAULT_SOFT_CAP = 20
export const DEFAULT_HARD_CAP = 40
export const MAX_ITEM_XP_BONUS = 0.2

/**
 * @typedef {{
 *   commitDailySoftCap?: number, commitDailyHardCap?: number,
 *   maxStreakMultiplier?: number, streakActivity?: 'any'|'commits'
 * }} Gameplay  ConfigDTO.gameplay
 * @typedef {{
 *   id: string, kind: string, occurredAt: string, localDate: string,
 *   units?: number, mergeCommits?: number, actor?: string|null, attribution?: string
 * }} Activity
 * @typedef {{
 *   activityId: string, kind: string, baseXp: number, multiplier: number,
 *   itemXpBonus: number, awardedXp: number, occurredAt: string, localDate: string,
 *   meta: { streakDays: number, commitIndex?: number, rulesVersion: number }
 * }} Award
 */

/** Can this activity earn XP at all? @param {Activity} a */
export function isEligible(a) {
  if (!earnsCredit(a)) return false
  if (a.kind === 'commit') return countedUnits(a) > 0
  return Object.prototype.hasOwnProperty.call(BASE_XP, a.kind) && a.kind !== 'battle_win'
}

/**
 * XP for `units` commits when `already` were counted earlier the same day.
 * @param {number} already @param {number} units @param {Gameplay} [gameplay]
 */
export function commitXp(
  already,
  units,
  { commitDailySoftCap = DEFAULT_SOFT_CAP, commitDailyHardCap = DEFAULT_HARD_CAP } = {},
) {
  if (!Number.isInteger(already) || already < 0 || !Number.isInteger(units) || units < 0) {
    throw new RangeError('commit counts must be integers >= 0')
  }
  if (
    !Number.isInteger(commitDailySoftCap) ||
    !Number.isInteger(commitDailyHardCap) ||
    commitDailySoftCap < 0 ||
    commitDailyHardCap < 0
  ) {
    throw new RangeError('commit caps must be integers >= 0')
  }
  if (commitDailySoftCap > commitDailyHardCap) {
    throw new RangeError(
      `commitDailySoftCap (${commitDailySoftCap}) cannot be above commitDailyHardCap (${commitDailyHardCap})`,
    )
  }
  const full = Math.max(0, Math.min(already + units, commitDailySoftCap) - already)
  const reducedStart = Math.max(already, commitDailySoftCap)
  const reduced = Math.max(0, Math.min(already + units, commitDailyHardCap) - reducedStart)
  return full * COMMIT_XP.full + reduced * COMMIT_XP.reduced
}

/**
 * Item XP bonus from equipped effects, additive and capped at +20%.
 * @param {{ type: string, value?: number }[]} [effects]
 */
export function itemXpBonus(effects = []) {
  const sum = effects
    .filter((e) => e.type === 'xp_bonus')
    .reduce((total, e) => total + (Number.isFinite(e.value) ? Math.max(0, /** @type {number} */ (e.value)) : 0), 0)
  return Math.min(MAX_ITEM_XP_BONUS, Math.round(sum * 1000) / 1000)
}

// ISO 8601 date-time with a UTC offset: 2026-12-01T10:00:00Z, ...:00.000Z, ...+05:30 or ...+0530.
// Groups: year, month, day, hour, minute, second, fraction, "Z", offset sign, offset hours, offset minutes.
const ISO_INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:(Z)|([+-])(\d{2}):?(\d{2}))$/

/** @param {number} year @param {number} month 1 to 12 */
function daysInMonth(year, month) {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}

/**
 * Epoch milliseconds of an ISO timestamp, or NaN if the text is not one. Every calendar component is
 * checked here, because `Date.parse` rolls impossible dates over (2026-02-30 becomes March 2) and
 * would let a wrong timestamp through. A timestamp without a UTC offset is rejected too: it would
 * be read in the host's time zone.
 * @param {unknown} text
 */
function parseInstant(text) {
  const m = typeof text === 'string' ? ISO_INSTANT.exec(text) : null
  if (!m) return Number.NaN
  const [year, month, day, hour, minute] = [m[1], m[2], m[3], m[4], m[5]].map(Number)
  const second = m[6] === undefined ? 0 : Number(m[6])
  const millis = m[7] === undefined ? 0 : Number(m[7].padEnd(3, '0').slice(0, 3))
  const offsetHours = m[10] === undefined ? 0 : Number(m[10])
  const offsetMinutes = m[11] === undefined ? 0 : Number(m[11])
  const valid =
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month) &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59 &&
    offsetHours <= 23 &&
    offsetMinutes <= 59
  if (!valid) return Number.NaN
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  date.setUTCHours(hour, minute, second, millis)
  const offset = (m[9] === '-' ? -1 : 1) * (offsetHours * 60 + offsetMinutes)
  return date.getTime() - offset * 60_000
}

/** @param {Activity} a */
function instant(a) {
  const time = parseInstant(a.occurredAt)
  if (Number.isNaN(time)) {
    throw new RangeError(
      `occurredAt must be a real ISO 8601 timestamp with a UTC offset (for example 2026-12-01T10:00:00Z), got ${a.occurredAt}`,
    )
  }
  return time
}

/**
 * (occurredAt, id) ascending. Timestamps are compared as instants, so the same
 * moment written with different UTC offsets orders by id, not by its text.
 * @param {Activity} a @param {Activity} b
 */
export function compareActivities(a, b) {
  const diff = instant(a) - instant(b)
  if (diff !== 0) return diff < 0 ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * Award a batch of new activities.
 *
 * `history` is what was already recorded: its active dates count toward
 * streaks and its commits toward the daily cap. The batch is processed in
 * (occurredAt, id) order, so input order never changes the result.
 *
 * @param {Activity[]} activities  new activities (duplicates by id are ignored)
 * @param {{ history?: Activity[], gameplay?: Gameplay, itemEffects?: { type: string, value?: number }[] }} [context]
 * @returns {Award[]}
 */
export function awardActivities(activities, { history = [], gameplay = {}, itemEffects = [] } = {}) {
  const seen = new Set(history.map((a) => a.id))
  const batch = []
  for (const a of [...activities].sort(compareActivities)) {
    if (typeof a.id !== 'string' || a.id === '') throw new RangeError('every activity needs a non-empty string id')
    instant(a) // validates the timestamp, even when there is only one activity to sort
    if (seen.has(a.id)) continue
    seen.add(a.id)
    batch.push(a)
  }
  const dates = activeDates([...history, ...batch], gameplay)
  /** @type {Map<string, number>} */
  const commitsByDate = new Map()
  for (const a of history) {
    if (a.kind === 'commit' && isEligible(a))
      commitsByDate.set(a.localDate, (commitsByDate.get(a.localDate) ?? 0) + countedUnits(a))
  }
  const bonus = itemXpBonus(itemEffects)
  const maxMultiplier = gameplay.maxStreakMultiplier ?? DEFAULT_MAX_MULTIPLIER

  /** @type {Award[]} */
  const awards = []
  for (const a of batch) {
    if (!isEligible(a)) continue
    let baseXp
    /** @type {number|undefined} */
    let commitIndex
    if (a.kind === 'commit') {
      const already = commitsByDate.get(a.localDate) ?? 0
      const units = countedUnits(a)
      baseXp = commitXp(already, units, gameplay)
      commitsByDate.set(a.localDate, already + units)
      commitIndex = already
    } else {
      baseXp = BASE_XP[/** @type {keyof typeof BASE_XP} */ (a.kind)]
    }
    const streakDays = streakAsOf(dates, a.localDate)
    const multiplier = streakMultiplier(streakDays, maxMultiplier)
    awards.push({
      activityId: a.id,
      kind: a.kind,
      baseXp,
      multiplier,
      itemXpBonus: bonus,
      awardedXp: Math.round(baseXp * multiplier * (1 + bonus)),
      occurredAt: a.occurredAt,
      localDate: a.localDate,
      meta: { streakDays, ...(commitIndex !== undefined ? { commitIndex } : {}), rulesVersion: RULES_VERSION },
    })
  }
  return awards
}

/**
 * XP for winning a battle: a flat +10 per won battle (PRD §9.2). The streak and item
 * multipliers apply to activity awards, not to this.
 * @param {'win'|'loss'} outcome
 */
export const battleXp = (outcome) => (outcome === 'win' ? BASE_XP.battle_win : 0)

/** Sum of awarded XP. @param {{ awardedXp: number }[]} awards */
export const totalXp = (awards) => awards.reduce((sum, a) => sum + a.awardedXp, 0)
