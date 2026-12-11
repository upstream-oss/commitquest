// @ts-check
/**
 * Glyph sets with ASCII fallbacks (spec §2.3). No glyph literals elsewhere.
 */

const UNICODE = Object.freeze({
  ok: '✔',
  fail: '✖',
  dot: '●',
  swords: '⚔',
  star: '★',
  starEmpty: '☆',
  bolt: '⚡',
  sparkle: '✦',
  pointer: '▸',
  prompt: '❯',
  arrow: '→',
  longArrow: '──▶',
  full: '█',
  empty: '░',
  half: { top: '▀', bottom: '▄' },
  ellipsis: '…',
  bullet: '·',
  times: '×',
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
  spinner: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
  box: {
    double: { tl: '╔', tr: '╗', bl: '╚', br: '╝', h: '═', v: '║', ml: '╠', mr: '╣' },
    single: { tl: '┌', tr: '┐', bl: '└', br: '┘', h: '─', v: '│', ml: '├', mr: '┤' },
  },
  rule: '─',
})

const ASCII = Object.freeze({
  ok: '[ok]',
  fail: '[x]',
  dot: '*',
  swords: 'X',
  star: '*',
  starEmpty: '-',
  bolt: '!',
  sparkle: '+',
  pointer: '>',
  prompt: '>',
  arrow: '->',
  longArrow: '-->',
  full: '#',
  empty: '.',
  half: { top: '#', bottom: '#' },
  ellipsis: '...',
  bullet: '-',
  times: 'x',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  spinner: ['|', '/', '-', '\\'],
  box: {
    double: { tl: '+', tr: '+', bl: '+', br: '+', h: '-', v: '|', ml: '+', mr: '+' },
    single: { tl: '+', tr: '+', bl: '+', br: '+', h: '-', v: '|', ml: '+', mr: '+' },
  },
  rule: '-',
})

/** @typedef {typeof UNICODE} Glyphs */

/** @param {boolean} ascii @returns {Glyphs} */
export function createGlyphs(ascii) {
  return /** @type {Glyphs} */ (ascii ? ASCII : UNICODE)
}

/**
 * Auto-detect ASCII: --ascii, TERM=dumb, or a non-UTF-8 locale on POSIX.
 * @param {{ ascii?: boolean, env: Record<string,string|undefined>, platform?: string }} o
 */
export function detectAscii({ ascii, env, platform = process.platform }) {
  if (ascii) return true
  if (env.CQ_ASCII === '1') return true
  if (env.TERM === 'dumb') return true
  if (platform !== 'win32') {
    const loc = env.LC_ALL || env.LC_CTYPE || env.LANG || ''
    if (loc && !/utf-?8/i.test(loc) && loc !== 'C.UTF-8') return loc === 'C' || loc === 'POSIX'
  }
  return false
}
