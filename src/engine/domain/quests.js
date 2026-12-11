// @ts-check
/**
 * Daily and weekly quests (PRD sections 8.8 and 9.8, ADR-0001 D11). Pure: no
 * I/O and no clock. The caller passes today's local date and the activities.
 *
 * - Period keys: daily is the local date (`2026-12-05`), weekly is the ISO week
 *   of the local date (`2026-W49`).
 * - Three daily and three weekly quests are drawn from the quests that have a
 *   `goal`, by a generator seeded with `quests:<period key>`, so a period always
 *   shows the same board.
 * - Progress counts activities inside the period only, so it resets when the
 *   period ends.
 * - A claim is planned as journal entries with stable ids
 *   (`quest:<quest id>:<period key>` and `award:quest:<quest id>:<period key>`),
 *   so a claim written twice is stored once. A second claim is refused.
 * - Prerequisites only gate quests that are not rotated (story quests); the
 *   daily and weekly boards ignore them.
 */
import { rngFor } from './random.js'

export const QUESTS_PER_PERIOD = 3
export const QUEST_PERIODS = /** @type {const} */ (['daily', 'weekly'])
export const QUEST_COUNTERS = /** @type {const} */ ([
  'commits',
  'prs_opened',
  'prs_merged',
  'reviews',
  'issues_opened',
  'issues_closed',
  'active_days',
  'consecutive_days',
  'repos',
])

/**
 * @typedef {typeof QUEST_COUNTERS[number]} QuestCounter
 * @typedef {typeof QUEST_PERIODS[number]} QuestPeriod
 * @typedef {{ id: string, name: string, description: string, xp_reward?: number, period?: string,
 *   prerequisites?: string[], goal?: { counter: QuestCounter, count: number } }} Quest
 * @typedef {{ kind: string, localDate: string, units?: number, repo?: string | null }} QuestActivity
 *   `localDate` is the activity's local calendar date; `units` is the commit count of a push (default 1).
 * @typedef {{ questId: string, periodKey: string }} QuestClaim
 * @typedef {'active'|'completed'|'claimed'} QuestStatus
 */

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/

/** @param {string} localDate @returns {Date} midnight UTC of that calendar date */
function calendarDate(localDate) {
  const m = DATE.exec(localDate)
  if (!m) throw new RangeError(`expected a local date like 2026-12-05, got ${localDate}`)
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  if (date.toISOString().slice(0, 10) !== localDate) throw new RangeError(`not a calendar date: ${localDate}`)
  return date
}

/** @param {Date} d */
const isoDate = (d) => d.toISOString().slice(0, 10)

/**
 * The ISO 8601 week of a calendar date: weeks start on Monday, and week 1 holds the year's first Thursday.
 * @param {string} localDate
 * @returns {string} for example `2026-W49`
 */
export function isoWeekKey(localDate) {
  const date = calendarDate(localDate)
  const weekday = date.getUTCDay() || 7 // Monday 1 ... Sunday 7
  const thursday = new Date(date)
  thursday.setUTCDate(date.getUTCDate() + 4 - weekday)
  const year = thursday.getUTCFullYear()
  const week = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 / 7) + 1
  return `${year}-W${String(week).padStart(2, '0')}`
}

/**
 * @param {QuestPeriod} period @param {string} localDate
 * @returns {string}
 */
export function periodKey(period, localDate) {
  if (period === 'daily') return isoDate(calendarDate(localDate))
  if (period === 'weekly') return isoWeekKey(localDate)
  throw new RangeError(`unknown quest period ${String(period)}`)
}

/**
 * First and last local date of the period that contains `localDate`.
 * @param {QuestPeriod} period @param {string} localDate
 * @returns {{ key: string, start: string, end: string }}
 */
export function periodRange(period, localDate) {
  const date = calendarDate(localDate)
  if (period === 'daily') return { key: periodKey(period, localDate), start: localDate, end: localDate }
  const weekday = date.getUTCDay() || 7
  const start = new Date(date)
  start.setUTCDate(date.getUTCDate() - (weekday - 1))
  const end = new Date(start)
  end.setUTCDate(start.getUTCDate() + 6)
  return { key: periodKey(period, localDate), start: isoDate(start), end: isoDate(end) }
}

/**
 * Draw the period's quests: eligible quests sorted by id, then a seeded partial shuffle.
 * @param {readonly Quest[]} quests @param {QuestPeriod} period @param {string} key  the period key
 * @param {number} [count]
 * @returns {Quest[]}
 */
export function drawQuests(quests, period, key, count = QUESTS_PER_PERIOD) {
  const pool = quests.filter((q) => q.period === period && isTrackable(q)).sort((a, b) => (a.id < b.id ? -1 : 1))
  const next = rngFor(`quests:${key}`)
  for (let i = 0; i < Math.min(count, pool.length); i += 1) {
    const j = i + Math.floor(next() * (pool.length - i))
    ;[pool[i], pool[j]] = [pool[j], pool[i]]
  }
  return pool.slice(0, count)
}

/** @param {Quest} quest */
function isTrackable(quest) {
  const goal = quest.goal
  return Boolean(goal && QUEST_COUNTERS.includes(goal.counter) && Number.isInteger(goal.count) && goal.count >= 1)
}

/**
 * Counters for the activities inside [start, end] (local dates, inclusive).
 * @param {readonly QuestActivity[]} activities @param {{ start: string, end: string }} range
 * @returns {Record<QuestCounter, number>}
 */
export function periodCounters(activities, { start, end }) {
  const counters = /** @type {Record<QuestCounter, number>} */ (Object.fromEntries(QUEST_COUNTERS.map((c) => [c, 0])))
  const days = new Set()
  const repos = new Set()
  const perKind = {
    commit: 'commits',
    pr_opened: 'prs_opened',
    pr_merged: 'prs_merged',
    pr_reviewed: 'reviews',
    issue_opened: 'issues_opened',
    issue_closed: 'issues_closed',
  }
  for (const a of activities) {
    if (a.localDate < start || a.localDate > end) continue
    const counter = /** @type {Record<string, QuestCounter>} */ (perKind)[a.kind]
    if (!counter) continue
    counters[counter] += a.kind === 'commit' ? (a.units ?? 1) : 1
    days.add(a.localDate)
    if (a.repo) repos.add(a.repo)
  }
  counters.active_days = days.size
  counters.repos = repos.size
  counters.consecutive_days = longestRun(days)
  return counters
}

/** @param {Set<string>} days  local dates */
function longestRun(days) {
  let best = 0
  for (const day of days) {
    const before = new Date(calendarDate(day))
    before.setUTCDate(before.getUTCDate() - 1)
    if (days.has(isoDate(before))) continue // not the start of a run
    let run = 0
    const cursor = calendarDate(day)
    while (days.has(isoDate(cursor))) {
      run += 1
      cursor.setUTCDate(cursor.getUTCDate() + 1)
    }
    best = Math.max(best, run)
  }
  return best
}

/**
 * The quest board for `today`: each period's drawn quests with progress and status.
 * @param {{ quests: readonly Quest[], activities: readonly QuestActivity[], today: string,
 *   claims?: readonly QuestClaim[] }} input
 */
export function questBoard({ quests, activities, today, claims = [] }) {
  const claimed = new Set(claims.map((c) => `${c.questId}:${c.periodKey}`))
  return Object.fromEntries(
    QUEST_PERIODS.map((period) => {
      const range = periodRange(period, today)
      const counters = periodCounters(activities, range)
      const entries = drawQuests(quests, period, range.key).map((quest) => {
        const goal = /** @type {NonNullable<Quest['goal']>} */ (quest.goal)
        const current = Math.min(counters[goal.counter], goal.count)
        /** @type {QuestStatus} */
        const status = claimed.has(`${quest.id}:${range.key}`)
          ? 'claimed'
          : current >= goal.count
            ? 'completed'
            : 'active'
        return {
          questId: quest.id,
          name: quest.name,
          description: quest.description,
          period,
          periodKey: range.key,
          endsOn: range.end,
          counter: goal.counter,
          progress: current,
          target: goal.count,
          xpReward: quest.xp_reward ?? 0,
          status,
        }
      })
      return [period, { periodKey: range.key, startsOn: range.start, endsOn: range.end, quests: entries }]
    }),
  )
}

/** Why a claim was refused. The engine maps it to a CommitQuestError (`CQ_STATE_CONFLICT` or `CQ_NOT_FOUND`). */
export class QuestClaimError extends Error {
  /**
   * @param {'not-on-board'|'not-complete'|'already-claimed'} reason @param {string} message
   * @param {Record<string, unknown>} details
   */
  constructor(reason, message, details) {
    super(message)
    this.name = 'QuestClaimError'
    this.reason = reason
    this.details = details
  }
}

/**
 * Plan a claim for a quest on today's board. Returns the journal entries to append: the claim, then its XP.
 * Quest XP is the content's `xp_reward` as is, with no streak multiplier (ADR-0001 D11). The award records
 * `rulesVersion`, the engine's RULES_VERSION.
 * @param {{ quests: readonly Quest[], activities: readonly QuestActivity[], today: string,
 *   claims?: readonly QuestClaim[], questId: string, rulesVersion: number }} input
 */
export function planQuestClaim({ quests, activities, today, claims = [], questId, rulesVersion }) {
  if (!Number.isInteger(rulesVersion) || rulesVersion < 1)
    throw new RangeError('rulesVersion must be a positive integer')
  const board = questBoard({ quests, activities, today, claims })
  const entry = Object.values(board)
    .flatMap((p) => p.quests)
    .find((q) => q.questId === questId)
  if (!entry) {
    throw new QuestClaimError('not-on-board', `Quest ${questId} is not on today's board.`, { questId, today })
  }
  const details = { questId, periodKey: entry.periodKey }
  if (entry.status === 'claimed')
    throw new QuestClaimError('already-claimed', `Quest ${questId} was already claimed.`, details)
  if (entry.status !== 'completed') {
    throw new QuestClaimError('not-complete', `Quest ${questId} is not complete yet.`, {
      ...details,
      progress: entry.progress,
      target: entry.target,
    })
  }
  const claimId = `quest:${questId}:${entry.periodKey}`
  /** @type {{ type: string, id: string, payload: Record<string, unknown> }[]} */
  const entries = [{ type: 'quest_claim', id: claimId, payload: { questId, periodKey: entry.periodKey } }]
  if (entry.xpReward > 0) {
    entries.push({
      type: 'xp_award',
      id: `award:${claimId}`,
      payload: {
        entryType: 'quest',
        questId,
        periodKey: entry.periodKey,
        baseXp: entry.xpReward,
        multiplier: 1,
        awardedXp: entry.xpReward,
        rulesVersion,
      },
    })
  }
  return { entries, quest: entry }
}
