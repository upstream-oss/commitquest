// @ts-check
/**
 * Layout helpers: panels, side-by-side columns, height fitting.
 */
import { box } from './kit.js'
import { padEnd, truncate, visibleWidth } from './width.js'

/**
 * Titled single-line panel, `width` total columns. Borderless when `bare`.
 * @param {import('./kit.js').UI} ui
 * @param {string} title
 * @param {import('./kit.js').BoxRow[]} rows
 * @param {{ width: number, bare?: boolean, accent?: (s: string) => string }} o
 */
export function panel(ui, title, rows, { width, bare = false, accent }) {
  if (bare) {
    const t = ui.theme
    const head = t.bold((accent ?? t.brand)(title))
    return [
      head,
      ...rows
        .map((r) => (typeof r === 'string' ? r : 'text' in r ? r.text : ''))
        .map((r) => truncate(r, width, ui.glyphs.ellipsis)),
    ]
  }
  const t = ui.theme
  const g = ui.glyphs.box.single
  const inner = width - 2
  const lines = box(ui, rows, { inner, style: 'single', border: t.muted })
  const label = truncate(title, Math.max(1, inner - 4), ui.glyphs.ellipsis)
  const rest = Math.max(0, inner - 3 - visibleWidth(label))
  lines[0] = `${t.muted(g.tl + g.h)} ${t.bold((accent ?? t.brand)(label))} ${t.muted(g.h.repeat(rest) + g.tr)}`
  return lines
}

/**
 * Join two columns line by line.
 * @param {string[]} left @param {string[]} right @param {number} leftWidth @param {number} [gap]
 */
export function columns(left, right, leftWidth, gap = 2) {
  const h = Math.max(left.length, right.length)
  const out = []
  for (let i = 0; i < h; i += 1) {
    const r = right[i]
    out.push(r === undefined ? (left[i] ?? '') : padEnd(left[i] ?? '', leftWidth) + ' '.repeat(gap) + r)
  }
  return out
}

/** Stack blocks with blank separators. @param {string[][]} blocks */
export const stack = (blocks) => blocks.flatMap((b, i) => (i ? ['', ...b] : b))
