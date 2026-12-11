// @ts-check
/**
 * Design tokens + color rendering (spec §2.1). The ONLY place hex colors live.
 * Supports truecolor (level 3), 256-color (2), 16-color (1) and none (0).
 * Never paints a full-screen background.
 */

export const PALETTE = Object.freeze({
  brand: '#b24bff', // logo COMMIT, borders, prompts, headings
  success: '#39ff88', // logo QUEST, ✔, XP gains, healthy bars
  reward: '#ffd34d', // tagline, items, level-ups, quests, streaks
  danger: '#ff4d6d', // boss, HP bars, damage, errors
  info: '#4db8ff', // INT stat, hints
  muted: '#7a6f99', // labels, details, timestamps
  text: '#d9d2f0', // default body
  lavender: '#cdb8ff', // boss label
  white: '#ffffff',
})

/** 16-color fallbacks (SGR fg codes). */
const BASIC = Object.freeze({
  brand: 95,
  success: 92,
  reward: 93,
  danger: 91,
  info: 96,
  muted: 90,
  text: 37,
  lavender: 95,
  white: 97,
})

/** @typedef {0|1|2|3} ColorLevel */

/**
 * Decide color depth. Precedence: --no-color > NO_COLOR > FORCE_COLOR > terminal detection.
 * @param {{ isTTY: boolean, env: Record<string,string|undefined>, noColor?: boolean, platform?: string }} o
 * @returns {ColorLevel}
 */
export function detectColorLevel({ isTTY, env, noColor, platform = process.platform }) {
  if (noColor) return 0
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return 0
  const force = env.FORCE_COLOR
  if (force !== undefined && force !== '') {
    if (force === 'false' || force === '0') return 0
    const n = Number(force)
    if (n === 1 || n === 2 || n === 3) return /** @type {ColorLevel} */ (n)
    return 1 // FORCE_COLOR=true etc.
  }
  if (!isTTY || env.TERM === 'dumb') return 0
  const ct = (env.COLORTERM ?? '').toLowerCase()
  if (ct === 'truecolor' || ct === '24bit') return 3
  if (env.WT_SESSION || env.TERM_PROGRAM === 'vscode' || env.TERM_PROGRAM === 'iTerm.app') return 3
  if (/-256(color)?$/i.test(env.TERM ?? '')) return 2
  if (platform === 'win32') return 3 // Windows 10+ conhost supports truecolor
  return 1
}

/** @param {string} hex */
export function hexToRgb(hex) {
  const h = hex.replace('#', '')
  return [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16))
}

/** Nearest xterm-256 index for an RGB color. @param {number[]} rgb */
export function rgbTo256([r, g, b]) {
  if (r === g && g === b) {
    if (r < 8) return 16
    if (r > 248) return 231
    return Math.round(((r - 8) / 247) * 24) + 232
  }
  const q = (v) => Math.round((v / 255) * 5)
  return 16 + 36 * q(r) + 6 * q(g) + q(b)
}

/** Nearest basic SGR fg code for arbitrary RGB (sprites at level 1). @param {number[]} rgb */
function rgbToBasic([r, g, b]) {
  const max = Math.max(r, g, b)
  if (max < 60) return 30
  const bright = max > 170
  const bit = (v) => (v > max * 0.6 ? 1 : 0)
  const code = 30 + bit(r) + bit(g) * 2 + bit(b) * 4
  return code === 30 ? (bright ? 90 : 30) : bright ? code + 60 : code
}

/**
 * @param {ColorLevel} level
 * @param {string} hex
 * @param {boolean} [bg]
 */
function sgrFor(level, hex, bg = false) {
  const rgb = hexToRgb(hex)
  if (level === 3) return `${bg ? 48 : 38};2;${rgb.join(';')}`
  if (level === 2) return `${bg ? 48 : 38};5;${rgbTo256(rgb)}`
  const c = rgbToBasic(rgb)
  return String(bg ? c + 10 : c)
}

/**
 * @typedef {(s: string|number) => string} Paint
 * @typedef {{
 *   level: ColorLevel,
 *   brand: Paint, success: Paint, reward: Paint, danger: Paint, info: Paint, muted: Paint, text: Paint,
 *   lavender: Paint, white: Paint,
 *   bold: Paint, dim: Paint, inverse: Paint, blink: Paint,
 *   hex: (hex: string, s: string|number) => string,
 *   fgbg: (fg: string|null, bg: string|null, s: string) => string,
 *   token: (name: keyof typeof PALETTE, s: string|number) => string,
 * }} Theme
 */

/**
 * @param {{ level: ColorLevel }} o
 * @returns {Theme}
 */
export function createTheme({ level }) {
  const wrap = (open, close) => (s) => (level === 0 ? String(s) : `\x1b[${open}m${s}\x1b[${close}m`)
  /** @param {keyof typeof PALETTE} name */
  const tok = (name) => {
    if (level === 0) return (s) => String(s)
    const open = level === 1 ? String(BASIC[name]) : sgrFor(level, PALETTE[name])
    return wrap(open, 39)
  }
  /** @type {Theme} */
  const theme = {
    level,
    brand: tok('brand'),
    success: tok('success'),
    reward: tok('reward'),
    danger: tok('danger'),
    info: tok('info'),
    muted: tok('muted'),
    text: tok('text'),
    lavender: tok('lavender'),
    white: tok('white'),
    bold: wrap(1, 22),
    dim: wrap(2, 22),
    inverse: wrap(7, 27),
    blink: (s) => String(s), // blinking is done by re-render, never SGR 5
    hex: (hex, s) => (level === 0 ? String(s) : `\x1b[${sgrFor(level, hex)}m${s}\x1b[39m`),
    fgbg: (fg, bg, s) => {
      if (level === 0) return s
      const parts = []
      if (fg) parts.push(sgrFor(level, fg))
      if (bg) parts.push(sgrFor(level, bg, true))
      return parts.length ? `\x1b[${parts.join(';')}m${s}\x1b[39;49m` : s
    },
    token: (name, s) => tok(name)(s),
  }
  return theme
}

/** Rarity → token (spec §2.2). @param {string} rarity */
export function rarityToken(rarity) {
  switch (rarity) {
    case 'rare':
      return 'info'
    case 'epic':
      return 'brand'
    case 'legendary':
      return 'reward'
    default:
      return 'text'
  }
}
