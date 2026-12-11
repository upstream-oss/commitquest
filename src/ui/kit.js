// @ts-check
/**
 * Pure UI primitives (spec §2.2): box/panel, progress bar, table, divider,
 * rarity badge, key-hint footer, toast. Everything returns strings/lines;
 * nothing writes to a stream.
 */
import { rarityToken } from './theme.js'
import { align, center, fit, padEnd, truncate, visibleWidth } from './width.js'

/**
 * @typedef {{
 *   theme: import('./theme.js').Theme,
 *   glyphs: import('./glyphs.js').Glyphs,
 *   ascii: boolean,
 *   cols: number,
 *   rows: number,
 * }} UI
 */

/**
 * @param {{ theme: import('./theme.js').Theme, glyphs: import('./glyphs.js').Glyphs, ascii: boolean, cols?: number, rows?: number }} o
 * @returns {UI}
 */
export function createUI({ theme, glyphs, ascii, cols = 80, rows = 24 }) {
  return { theme, glyphs, ascii, cols: Math.max(20, cols), rows: Math.max(8, rows) }
}

/** Ellipsis for the current glyph set. @param {UI} ui */
export const ell = (ui) => ui.glyphs.ellipsis

/**
 * A row inside a box. `divider: true` renders ╠══╣.
 * @typedef {string | { divider: true } | { text: string, align?: 'left'|'center'|'right' }} BoxRow
 */

/**
 * Framed panel. `inner` = visible columns between the vertical borders.
 * Rows are truncated (with ellipsis) or padded to exactly `inner`.
 * @param {UI} ui
 * @param {BoxRow[]} rows
 * @param {{ inner: number, style?: 'double'|'single', border?: (s: string) => string, title?: string }} o
 * @returns {string[]}
 */
export function box(ui, rows, { inner, style = 'double', border, title }) {
  const g = ui.glyphs.box[style]
  const paint = border ?? ((s) => s)
  const h = g.h.repeat(inner)
  let top = g.tl + h + g.tr
  if (title) {
    const t = ` ${truncate(title, inner - 4, ell(ui))} `
    top = g.tl + g.h + t + g.h.repeat(Math.max(0, inner - 1 - visibleWidth(t))) + g.tr
  }
  const out = [paint(top)]
  for (const row of rows) {
    if (typeof row === 'object' && 'divider' in row) {
      out.push(paint(g.ml + h + g.mr))
      continue
    }
    const text = typeof row === 'string' ? row : row.text
    const al = typeof row === 'string' ? 'left' : (row.align ?? 'left')
    out.push(paint(g.v) + align(truncate(text, inner, ell(ui)), inner, al) + paint(g.v))
  }
  out.push(paint(g.bl + h + g.br))
  return out
}

/**
 * Progress bar cells: filled in a semantic color, empty in muted.
 * Filled = floor(pct * width / 100) so 100% is only shown when complete.
 * @param {UI} ui
 * @param {number} pct 0..100 (fractions allowed)
 * @param {number} width cells
 * @param {(s: string) => string} [fill]
 */
export function bar(ui, pct, width, fill) {
  const p = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0))
  const filled = p >= 100 ? width : Math.floor((p * width) / 100)
  const paintFill = fill ?? ui.theme.success
  const f = ui.glyphs.full.repeat(filled)
  const e = ui.glyphs.empty.repeat(width - filled)
  return (f ? paintFill(f) : '') + (e ? ui.theme.muted(e) : '')
}

/**
 * `LABEL [████░░░░] 44%`
 * @param {UI} ui
 * @param {{ label?: string, pct: number, width: number, fill?: (s:string)=>string, labelPaint?: (s:string)=>string, suffix?: string }} o
 */
export function labeledBar(ui, { label, pct, width, fill, labelPaint, suffix }) {
  const lp = labelPaint ?? ui.theme.brand
  const tail = suffix ?? `${Math.floor(Math.max(0, Math.min(100, pct)))}%`
  return `${label ? `${lp(label)} ` : ''}[${bar(ui, pct, width, fill)}] ${tail}`
}

/** Horizontal rule. @param {UI} ui @param {number} width @param {string} [label] */
export function divider(ui, width, label) {
  const r = ui.glyphs.rule
  if (!label) return ui.theme.muted(r.repeat(width))
  const t = ` ${label} `
  const left = 2
  return (
    ui.theme.muted(r.repeat(left)) +
    ui.theme.brand(t) +
    ui.theme.muted(r.repeat(Math.max(0, width - left - visibleWidth(t))))
  )
}

/** Rarity-colored item name. @param {UI} ui @param {string} name @param {string} rarity */
export function rarityName(ui, name, rarity) {
  return ui.theme.token(/** @type {any} */ (rarityToken(rarity)), name)
}

/** `[Legendary]` badge. @param {UI} ui @param {string} rarity */
export function rarityBadge(ui, rarity) {
  const label = rarity.charAt(0).toUpperCase() + rarity.slice(1)
  return ui.theme.token(/** @type {any} */ (rarityToken(rarity)), `[${label}]`)
}

/**
 * Simple aligned table (no borders). Columns: { width, align?, paint? }.
 * Last column may be width 0 = rest.
 * @param {UI} ui
 * @param {string[][]} rows
 * @param {{ width: number, align?: 'left'|'right'|'center', paint?: (s:string)=>string }[]} cols
 * @param {{ gap?: number }} [o]
 */
export function table(ui, rows, cols, { gap = 2 } = {}) {
  return rows.map((row) =>
    row
      .map((cell, i) => {
        const c = cols[i] ?? { width: 0 }
        const paint = c.paint ?? ((s) => s)
        if (!c.width) return paint(cell)
        return paint(align(truncate(cell, c.width, ell(ui)), c.width, c.align ?? 'left'))
      })
      .join(' '.repeat(gap))
      .trimEnd(),
  )
}

/** Standard footer key hints (spec §3.5). @param {UI} ui @param {string[]} [extra] */
export function keyHints(ui, extra = []) {
  const g = ui.glyphs
  const sep = ` ${g.bullet} `
  const base = [`${g.up}/${g.down} or j/k move`, 'Enter select', '1-9 jump', '? help', 'q back/quit']
  const all = [...extra, ...base]
  let line = all.join(sep)
  if (visibleWidth(line) > ui.cols) line = [...extra, 'j/k', 'Enter', '?', 'q'].join(sep)
  return ui.theme.muted(truncate(line, ui.cols, ell(ui)))
}

/** One-line toast. @param {UI} ui @param {'success'|'reward'|'danger'|'info'} kind @param {string} text */
/** Screen-specific footer (replaces the menu hints). @param {UI} ui @param {string[]} hints */
export function screenHints(ui, hints) {
  return ui.theme.muted(truncate(hints.join(` ${ui.glyphs.bullet} `), ui.cols, ell(ui)))
}

export function toast(ui, kind, text) {
  const icon = kind === 'danger' ? ui.glyphs.fail : kind === 'reward' ? ui.glyphs.star : ui.glyphs.ok
  return ui.theme[kind](`${icon} ${text}`)
}

export { align, center, fit, padEnd, truncate, visibleWidth }
