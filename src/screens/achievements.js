// @ts-check
/**
 * Achievements (spec §3.9): unlocked (gold ★ + date), in progress (bar),
 * locked (muted ☆ ??? + hint). Summary "7/24 unlocked".
 */
import { bar, padEnd, screenHints, truncate } from '../ui/kit.js'
import { windowRange } from '../ui/screen.js'

/** @typedef {import('../core-contract.js').Achievement} Achievement */

/** @param {Achievement} a @returns {'unlocked'|'progress'|'locked'} */
export const stateOf = (a) => (a.unlockedAt ? 'unlocked' : a.target ? 'progress' : 'locked')

/** @param {import('../ui/kit.js').UI} ui @param {Achievement} a */
export function achievementRow(ui, a) {
  const { theme: t, glyphs: g } = ui
  const nameW = 18
  switch (stateOf(a)) {
    case 'unlocked':
      return `${t.reward(g.star)} ${t.bold(t.reward(padEnd(truncate(a.name, nameW, g.ellipsis), nameW)))} ${t.text(padEnd(truncate(a.description, 32, g.ellipsis), 32))} ${t.muted(String(a.unlockedAt).slice(0, 10))}`
    case 'progress': {
      const pct = ((a.progress ?? 0) / (a.target ?? 1)) * 100
      return `${t.info(g.starEmpty)} ${t.text(padEnd(truncate(a.name, nameW, g.ellipsis), nameW))} [${bar(ui, pct, 10, t.info)}] ${t.text(padEnd(`${a.progress}/${a.target}`, 7))} ${t.muted(a.description)}`
    }
    default:
      return t.muted(`${g.starEmpty} ${padEnd('???', nameW)} ${a.description}`)
  }
}

/**
 * @param {import('../ui/kit.js').UI} ui
 * @param {Achievement[]} list
 * @param {{ scroll?: number, interactive?: boolean }} [o]
 */
export function renderAchievements(ui, list, { scroll = 0, interactive = true } = {}) {
  const t = ui.theme
  const unlocked = list.filter((a) => stateOf(a) === 'unlocked').length
  const head = [`${t.bold(t.brand('Achievements'))}   ${t.reward(`${unlocked}/${list.length} unlocked`)}`, '']
  if (!list.length) return [...head, `  ${t.muted('No achievements yet — your first commit starts the journey.')}`]
  const order = { unlocked: 0, progress: 1, locked: 2 }
  const sorted = [...list].sort((a, b) => order[stateOf(a)] - order[stateOf(b)])
  const rows = []
  let last = ''
  for (const a of sorted) {
    const s = stateOf(a)
    if (s !== last) {
      if (last) rows.push('')
      rows.push(t.muted({ unlocked: 'Unlocked', progress: 'In progress', locked: 'Locked' }[s]))
      last = s
    }
    rows.push(truncate(achievementRow(ui, a), ui.cols, ui.glyphs.ellipsis))
  }
  if (!interactive) return [...head, ...rows]
  const max = Math.max(4, ui.rows - head.length - 3)
  const top = Math.max(0, Math.min(scroll, rows.length - max))
  const { start, end } = windowRange(rows.length, top + Math.floor(max / 2), max)
  const view = rows.slice(start, end)
  const more = rows.length > max ? t.muted(` ${start + 1}-${end} of ${rows.length}`) : ''
  return [...head, ...view, '', screenHints(ui, [`${ui.glyphs.up}/${ui.glyphs.down} scroll`, 'q back']) + more]
}
