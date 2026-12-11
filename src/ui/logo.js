// @ts-check
/**
 * Block-letter logo (spec §3.1). 5 rows, letters separated by one space,
 * COMMIT purple, QUEST green; compact one-liner under 62 columns.
 */
import { center, visibleWidth } from './width.js'

export const LETTERS = Object.freeze({
  C: [' ███', '█   ', '█   ', '█   ', ' ███'],
  O: [' ██ ', '█  █', '█  █', '█  █', ' ██ '],
  M: ['█   █', '██ ██', '█ █ █', '█   █', '█   █'],
  I: ['███', ' █ ', ' █ ', ' █ ', '███'],
  T: ['█████', '  █  ', '  █  ', '  █  ', '  █  '],
  Q: [' ██ ', '█  █', '█  █', '█ ██', ' ███'],
  U: ['█   █', '█   █', '█   █', '█   █', ' ███ '],
  E: ['████', '█   ', '███ ', '█   ', '████'],
  S: [' ███', '█   ', ' ██ ', '   █', '███ '],
})

export const LOGO_MIN_COLS = 62
export const TAGLINE = 'Your GitHub Journey, Your RPG Adventure!'

/** @param {string} word @param {boolean} ascii */
function wordRows(word, ascii) {
  const rows = ['', '', '', '', '']
  ;[...word].forEach((ch, i) => {
    const glyph = LETTERS[/** @type {keyof typeof LETTERS} */ (ch)]
    const w = Math.max(...glyph.map((r) => r.length))
    for (let r = 0; r < 5; r += 1) {
      let cell = glyph[r].padEnd(w, ' ')
      if (ascii) cell = cell.replaceAll('█', '#')
      rows[r] += (i > 0 ? ' ' : '') + cell
    }
  })
  return rows
}

/** Plain logo rows (no color), for tests and width math. @param {boolean} [ascii] */
export function logoRows(ascii = false) {
  const a = wordRows('COMMIT', ascii)
  const b = wordRows('QUEST', ascii)
  return a.map((row, i) => `${row} ${b[i]}`)
}

/**
 * @param {import('./kit.js').UI} ui
 * @param {{ revealedRows?: number, tagline?: string | null, typed?: number }} [o]
 *   revealedRows: 0..5 (default all); typed: chars of tagline shown (default all)
 * @returns {string[]}
 */
export function renderLogo(ui, { revealedRows = 5, tagline = TAGLINE, typed } = {}) {
  const { theme } = ui
  const out = []
  if (ui.cols < LOGO_MIN_COLS) {
    out.push(center(theme.bold(theme.brand('COMMIT') + theme.success('QUEST')), ui.cols).trimEnd())
  } else {
    const a = wordRows('COMMIT', ui.ascii)
    const b = wordRows('QUEST', ui.ascii)
    const width = visibleWidth(`${a[0]} ${b[0]}`)
    const pad = ' '.repeat(Math.max(0, Math.floor((ui.cols - width) / 2)))
    for (let r = 0; r < 5; r += 1) {
      out.push(r < revealedRows ? `${pad}${theme.brand(a[r])} ${theme.success(b[r])}` : '')
    }
  }
  if (tagline) {
    const shown = typed === undefined ? tagline : tagline.slice(0, Math.max(0, typed))
    const line = center(shown.padEnd(tagline.length, ' '), ui.cols).trimEnd()
    out.push('')
    out.push(line.trim() ? line.replace(shown, theme.reward(shown)) : '')
  }
  return out
}
