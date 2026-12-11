// @ts-check
/**
 * Class detection (PRD section 9.6, ADR-0001 D10). Pure.
 *
 * - Score per class: touched files whose extension (or file name, such as
 *   `Dockerfile`) is in the class `file_patterns`, each weighing 1, over 90
 *   local days of event coverage.
 * - The current class changes only when the leader scores at least 20% more
 *   than it and has led for 14 days in a row. Until then the result is
 *   provisional. The caller stores `state` and passes it back next time.
 * - No evidence in the window gives `full-stack-ranger`, provisionally;
 *   aggregate-only history keeps the current class, provisionally.
 * - A first detection stays provisional, and is not stored as the current
 *   class, until its leader has led for 14 days.
 */
import { dayNumber } from './calendar.js'

export const CLASS_WINDOW_DAYS = 90
export const FALLBACK_CLASS = 'full-stack-ranger'
export const LEAD_RATIO = 1.2
export const LEAD_DAYS = 14

/**
 * @typedef {{ id: string, name?: string, primary_stat?: string, file_patterns: string[] }} CharacterClass
 * @typedef {{ classId: string | null, leaderId: string | null, leaderSince: string | null }} ClassState
 */

/**
 * @param {readonly CharacterClass[]} classes
 * @param {Record<string, number>} touched  count of touched files per extension or file name
 * @returns {Record<string, number>}
 */
export function scoreClasses(classes, touched) {
  return Object.fromEntries(
    classes.map((c) => [c.id, c.file_patterns.reduce((sum, pattern) => sum + (touched[pattern] ?? 0), 0)]),
  )
}

/**
 * @param {{ classes: readonly CharacterClass[], touched: Record<string, number>, today: string,
 *   previous?: ClassState, aggregateOnly?: boolean }} input
 */
export function detectClass({ classes, touched, today, previous, aggregateOnly = false }) {
  const scores = scoreClasses(classes, touched)
  const prior = previous ?? { classId: null, leaderId: null, leaderSince: null }
  const ranked = Object.entries(scores)
    .filter(([, score]) => score > 0)
    .sort(([a, sa], [b, sb]) => sb - sa || (a < b ? -1 : 1))
  const leader = ranked[0]?.[0] ?? null

  if (aggregateOnly) {
    const classId = prior.classId ?? FALLBACK_CLASS
    return {
      classId,
      provisional: true,
      leader,
      scores,
      reason: 'aggregate-only',
      state: { classId: prior.classId, leaderId: null, leaderSince: null },
    }
  }
  if (!leader) {
    return {
      classId: FALLBACK_CLASS,
      provisional: true,
      leader,
      scores,
      reason: 'no-evidence',
      // The fallback is shown, not stored: a first detection on a later call still has to hold for 14 days.
      state: { classId: prior.classId, leaderId: null, leaderSince: null },
    }
  }

  const leaderSince = prior.leaderId === leader && prior.leaderSince ? prior.leaderSince : today
  const ledDays = dayNumber(today) - dayNumber(leaderSince)
  const state = { leaderId: leader, leaderSince }
  const current = prior.classId

  if (!current) {
    // Not stored as the current class until confirmed, so a repeat on the same day stays provisional.
    const confirmed = ledDays >= LEAD_DAYS
    return {
      classId: leader,
      provisional: !confirmed,
      leader,
      scores,
      reason: 'first-detection',
      state: { classId: confirmed ? leader : null, ...state },
    }
  }
  if (current === leader) {
    return {
      classId: leader,
      provisional: false,
      leader,
      scores,
      reason: 'leading',
      state: { classId: leader, ...state },
    }
  }
  const currentScore = scores[current] ?? 0
  const clearLead = scores[leader] >= currentScore * LEAD_RATIO
  if (clearLead && ledDays >= LEAD_DAYS) {
    return {
      classId: leader,
      provisional: false,
      leader,
      scores,
      reason: 'changed',
      state: { classId: leader, ...state },
    }
  }
  return {
    classId: current,
    provisional: true,
    leader,
    scores,
    reason: clearLead ? 'lead-too-recent' : 'lead-too-small',
    state: { classId: current, ...state },
  }
}
