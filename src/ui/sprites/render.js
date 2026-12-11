// @ts-check
/**
 * Half-block sprite renderer: two pixel rows per text row using ▀ ▄ █ with
 * per-cell fg/bg colors. Without color it draws a monochrome silhouette;
 * in ASCII mode it uses # " . characters.
 */

/**
 * One painted string per text cell (exactly 1 column each), so sprites can be
 * composited onto a grid. Transparent cells are null.
 * @param {import('../kit.js').UI} ui
 * @param {import('./data.js').Sprite} sprite
 * @param {{ flash?: string | null, fade?: number }} [o]
 *   flash: hex color replacing every opaque pixel (hit flash)
 *   fade: 0..1 fraction of pixels removed (dissolve), deterministic pattern
 * @returns {(string | null)[][]}
 */
export function spriteCells(ui, sprite, { flash = null, fade = 0 } = {}) {
  const w = Math.max(...sprite.rows.map((r) => r.length))
  const h = sprite.rows.length + (sprite.rows.length % 2)
  /** @param {number} x @param {number} y */
  const px = (x, y) => {
    const ch = sprite.rows[y]?.[x] ?? '.'
    if (ch === '.') return null
    if (fade > 0 && hash(x, y) < fade) return null
    return flash ?? sprite.palette[ch] ?? '#ffffff'
  }
  const color = ui.theme.level > 0
  const out = []
  for (let y = 0; y < h; y += 2) {
    /** @type {(string | null)[]} */
    const row = []
    for (let x = 0; x < w; x += 1) {
      const top = px(x, y)
      const bot = px(x, y + 1)
      if (!top && !bot) row.push(null)
      else if (ui.ascii) row.push(top && bot ? '#' : top ? '"' : '.')
      else if (!color) row.push(top && bot ? '█' : top ? '▀' : '▄')
      else if (top && bot) row.push(top === bot ? ui.theme.fgbg(top, null, '█') : ui.theme.fgbg(top, bot, '▀'))
      else if (top) row.push(ui.theme.fgbg(top, null, '▀'))
      else row.push(ui.theme.fgbg(/** @type {string} */ (bot), null, '▄'))
    }
    out.push(row)
  }
  return out
}

/**
 * Half-block text rows, each exactly sprite-width columns.
 * @param {import('../kit.js').UI} ui
 * @param {import('./data.js').Sprite} sprite
 * @param {{ flash?: string | null, fade?: number }} [o]
 * @returns {string[]}
 */
export function renderSprite(ui, sprite, o = {}) {
  return spriteCells(ui, sprite, o).map((r) => r.map((c) => c ?? ' ').join(''))
}

/** Sprite size in text cells. @param {import('./data.js').Sprite} sprite */
export function spriteSize(sprite) {
  return {
    width: Math.max(...sprite.rows.map((r) => r.length)),
    height: Math.ceil(sprite.rows.length / 2),
  }
}

/** Deterministic 0..1 noise per pixel. @param {number} x @param {number} y */
function hash(x, y) {
  let n = (x * 374761393 + y * 668265263) >>> 0
  n = ((n ^ (n >>> 13)) * 1274126177) >>> 0
  return (n % 1000) / 1000
}
