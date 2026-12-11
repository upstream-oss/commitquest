// @ts-check
/**
 * Selectable list (pure). State lives in the caller; keys come from keymap.
 */
import { truncate } from './width.js'

/**
 * @typedef {{ id: string, label: string, hint?: string, badge?: string }} MenuItem
 */

/**
 * @param {import('./kit.js').UI} ui
 * @param {MenuItem[]} items
 * @param {number} selected
 * @param {{ width: number, numbered?: boolean, focused?: boolean }} o
 * @returns {string[]}
 */
export function renderMenu(ui, items, selected, { width, numbered = true, focused = true }) {
  const { theme: t, glyphs: g } = ui
  return items.map((it, i) => {
    const on = i === selected
    const num = numbered && i < 9 ? `${i + 1} ` : ''
    const badge = it.badge ? ` ${t.danger(it.badge)}` : ''
    const label = truncate(`${num}${it.label}`, Math.max(4, width - 4 - (it.badge ? 3 : 0)), g.ellipsis)
    if (on && focused) {
      const hint = it.hint ? ` ${t.muted(it.hint)}` : ''
      return truncate(`${t.brand(g.pointer)} ${t.bold(t.brand(label))}${badge}${hint}`, width, g.ellipsis)
    }
    return `  ${t.text(label)}${badge}`
  })
}
