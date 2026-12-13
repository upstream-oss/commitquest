// @ts-check
/**
 * Activity event → row (spec §3.4). Shared by `watch` and the dashboard.
 * Columns: time (7) · ● · label (15) · repo/ref (20) · → · reward.
 */
import { padEnd, truncate, visibleWidth } from '../ui/kit.js'

export const COL_TIME = 7
export const COL_LABEL = 15
export const COL_REF = 20

const LABELS = {
  commit: 'Commit pushed',
  pr_merged: 'PR merged',
  pr_opened: 'PR opened',
  review: 'PR review',
  issue_opened: 'Issue opened',
  issue_closed: 'Issue closed',
  streak: '7-day streak',
}

/** "2026-12-06T14:02:00" → "14:02" without timezone drift. @param {string} at */
export function clockTime(at) {
  const m = /T(\d\d:\d\d)/.exec(at ?? '')
  return m ? m[1] : ''
}

/**
 * @param {import('../ui/kit.js').UI} ui
 * @param {import('../core-contract.js').ActivityEvent} e
 * @param {{ buffPct?: number, short?: boolean }} [o]  short: compact wording for narrow layouts
 * @returns {{ kind: 'xp'|'boss'|'quest'|'streak', text: string, paint: (s: string) => string, xp: number }}
 */
export function reward(ui, e, { buffPct = 50, short = false } = {}) {
  const { theme: t, glyphs: g } = ui
  if (e.effect === 'boss')
    return {
      kind: 'boss',
      text: short ? `${g.swords} BOSS BATTLE` : `${g.swords} BOSS BATTLE TRIGGERED`,
      paint: (s) => t.bold(t.brand(s)),
      xp: 0,
    }
  if (e.effect === 'quest')
    return {
      kind: 'quest',
      text: short ? `${g.ok} QUEST DONE` : `${g.ok} QUEST COMPLETED`,
      paint: (s) => t.bold(t.reward(s)),
      xp: 0,
    }
  if (e.effect === 'xp_multiplier')
    return {
      kind: 'streak',
      text: short ? `${g.bolt} XP +${buffPct}%` : `${g.bolt} XP MULTIPLIER ACTIVATED (+${buffPct}%)`,
      paint: (s) => t.bold(t.reward(s)),
      xp: 0,
    }
  return { kind: 'xp', text: `+${e.xp ?? 0} XP`, paint: (s) => t.bold(t.success(s)), xp: e.xp ?? 0 }
}

/**
 * Left half of the row (everything up to and including the arrow).
 * @param {import('../ui/kit.js').UI} ui
 * @param {import('../core-contract.js').ActivityEvent} e
 * @param {{ streakDays?: number, refCols?: number, labelCols?: number }} [o]
 */
export function eventLeft(ui, e, { streakDays = 0, refCols = COL_REF, labelCols = COL_LABEL } = {}) {
  const { theme: t, glyphs: g } = ui
  const time = e.type === 'streak' ? `${streakDays} days` : clockTime(e.at)
  const label = LABELS[e.type] ?? e.type
  const ref = e.ref ? `${e.repo}${e.ref}` : e.repo
  return `${t.muted(padEnd(time, COL_TIME))}${t.success(g.dot)} ${t.text(padEnd(truncate(label, labelCols, g.ellipsis), labelCols))} ${t.muted(padEnd(truncate(ref, refCols, g.ellipsis), refCols))} ${t.muted(g.arrow)} `
}

/** @typedef {{ labelCols: number, refCols: number, short: boolean }} ActivityLayout */

const FIXED = COL_TIME + 2 + 1 + 3 // time · "● " · gap · " → "

/**
 * One column layout for a whole list so rows stay aligned.
 * @param {import('../ui/kit.js').UI} ui
 * @param {import('../core-contract.js').ActivityEvent[]} events
 * @param {number} width
 * @param {number} [buffPct]
 * @returns {ActivityLayout}
 */
export function activityLayout(ui, events, width, buffPct = 50) {
  const longest = (short) => Math.max(8, ...events.map((e) => visibleWidth(reward(ui, e, { buffPct, short }).text)))
  let short = false
  let avail = width - FIXED - longest(false)
  if (avail < COL_LABEL + 12) {
    short = true
    avail = width - FIXED - longest(true)
  }
  if (avail >= COL_LABEL + COL_REF) return { labelCols: COL_LABEL, refCols: COL_REF, short }
  const labelCols = Math.max(9, Math.min(COL_LABEL, Math.floor(avail * 0.45)))
  const refCols = Math.max(8, Math.min(COL_REF, avail - labelCols))
  return { labelCols, refCols, short }
}

/**
 * Full row. `rewardVisible=false` renders the first beat only.
 * @param {import('../ui/kit.js').UI} ui
 * @param {import('../core-contract.js').ActivityEvent} e
 * @param {{ streakDays?: number, buffPct?: number, rewardVisible?: boolean, blinkOff?: boolean, width?: number, layout?: ActivityLayout }} [o]
 */
export function eventRow(
  ui,
  e,
  { streakDays = 0, buffPct = 50, rewardVisible = true, blinkOff = false, width, layout } = {},
) {
  const w = width ?? ui.cols
  const lay = layout ?? activityLayout(ui, [e], w, buffPct)
  const r = reward(ui, e, { buffPct, short: lay.short })
  const head = eventLeft(ui, e, { streakDays, refCols: lay.refCols, labelCols: lay.labelCols })
  if (!rewardVisible) return head.trimEnd()
  const txt = blinkOff ? ' '.repeat(visibleWidth(r.text)) : r.paint(r.text)
  return truncate(head + txt, w, ui.glyphs.ellipsis)
}
