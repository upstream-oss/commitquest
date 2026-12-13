// @ts-check
/**
 * Animated duel arena. Two pixel fighters face each other; each round the attacker dashes in, strikes (flash,
 * shake, burst, floating damage), and dashes back, while both HP bars drain. A knockout drops the loser and the
 * winner celebrates. Each GitHub user gets their own colours, derived from their login, so a rematch looks the
 * same and two different people never look alike.
 *
 * Pure renderers (renderDuelFrame) plus a presenter (presentDuelArena). Any key skips to the final transcript.
 */
import { easeOut, lerp } from '../ui/clock.js'
import { bar, padEnd, truncate } from '../ui/kit.js'
import { HERO } from '../ui/sprites/data.js'
import { spriteCells, spriteSize } from '../ui/sprites/render.js'
import { burst } from './battle.js'
import { renderDuelHeader, renderDuelResult, renderRound } from './duel.js'

/** @typedef {import('../core-contract.js').DuelResult} DuelResult */
/** @typedef {'L'|'R'} Side */

/** Hat, armour and trim colours; the login picks one. */
const PALETTES = [
  { p: '#9b4dff', g: '#2ee86f', y: '#ffd34d' }, // violet hat, green armour (the hero)
  { p: '#ff4d6d', g: '#ff9a3d', y: '#fff1a8' },
  { p: '#4db8ff', g: '#3d7bff', y: '#c8f0ff' },
  { p: '#39ff88', g: '#1fae63', y: '#eaffd0' },
  { p: '#ffd34d', g: '#d98c1f', y: '#ffffff' },
  { p: '#ff7ad9', g: '#b43fa3', y: '#ffe0f7' },
  { p: '#c0c7d4', g: '#5a6478', y: '#ffd34d' },
  { p: '#ff6a3d', g: '#8a2be2', y: '#ffd34d' },
]

/**
 * @param {string} login @param {Side} side @param {number} [avoid] palette index the other fighter uses
 * @returns {{ sprite: import('../ui/sprites/data.js').Sprite, index: number }}
 */
export function fighterSprite(login, side, avoid = -1) {
  let index = fnv1a32(login.toLowerCase()) % PALETTES.length
  if (index === avoid) index = (index + 1) % PALETTES.length
  const rows = side === 'R' ? HERO.rows.map((r) => [...r].reverse().join('')) : [...HERO.rows]
  return { sprite: { ...HERO, name: login, palette: { ...HERO.palette, ...PALETTES[index] }, rows }, index }
}

/** Colour pick only (cosmetic), so a small local hash rather than the engine's game-rule one. @param {string} text */
function fnv1a32(text) {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** Deterministic 0..1 noise. @param {number} a @param {number} b */
function noise(a, b) {
  let n = (a * 73856093) ^ (b * 19349663)
  n = (n ^ (n >>> 13)) >>> 0
  n = Math.imul(n, 1274126177) >>> 0
  return (n % 1000) / 1000
}

/**
 * @typedef {{
 *   d: DuelResult, left: { login: string, level: number, maxHp: number }, right: { login: string, level: number, maxHp: number },
 *   sprites: { L: import('../ui/sprites/data.js').Sprite, R: import('../ui/sprites/data.js').Sprite },
 *   hp: Record<Side, number>, dx: Record<Side, number>, hop: Record<Side, number>,
 *   flash: Record<Side, boolean>, fade: Record<Side, number>, drop: Record<Side, number>,
 *   particles: import('./battle.js').Particle[],
 *   damage: { side: Side, text: string, rise: number, crit: boolean } | null,
 *   log: string[], result: string[], banner?: string | null, t: number, footer?: string,
 * }} DuelView
 */

/** @param {import('../ui/kit.js').UI} ui */
export function duelArenaSize(ui) {
  return { width: Math.max(44, Math.min(ui.cols, 78)), height: Math.max(10, Math.min(13, ui.rows - 18)) }
}

/** @param {import('../ui/kit.js').UI} ui @param {DuelView} v */
export function duelLayout(ui, v) {
  const { width, height } = duelArenaSize(ui)
  const floor = height - 3
  const size = spriteSize(HERO)
  const y = (/** @type {Side} */ s) => floor - size.height - v.hop[s] + v.drop[s]
  const leftX = 3 + v.dx.L
  const rightX = width - size.width - 3 + v.dx.R
  return {
    width,
    height,
    floor,
    size,
    leftX,
    rightX,
    leftY: y('L'),
    rightY: y('R'),
    reach: Math.max(2, width - 2 * size.width - 10),
  }
}

/** @param {import('../ui/kit.js').UI} ui @param {DuelView} v @returns {string[]} */
export function renderDuelArena(ui, v) {
  const { theme: t } = ui
  const L = duelLayout(ui, v)
  const { width, height, floor } = L
  /** @type {string[][]} */
  const grid = Array.from({ length: height }, () => Array(width).fill(' '))
  const put = (/** @type {number} */ x, /** @type {number} */ y, /** @type {string} */ s) => {
    const xi = Math.round(x)
    const yi = Math.round(y)
    if (yi >= 0 && yi < height && xi >= 0 && xi < width) grid[yi][xi] = s
  }
  for (let y = 0; y < floor - 1; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const n = noise(x + 7, y + 3)
      if (n > 0.955)
        put(
          x,
          y,
          Math.floor(v.t / 450 + n * 10) % 4 === 0 ? t.lavender(ui.ascii ? '+' : '✦') : t.muted(ui.ascii ? '.' : '·'),
        )
    }
  }
  for (let x = 0; x < width; x += 1) put(x, floor, t.brand(ui.ascii ? '=' : '▔'))
  for (let x = 2; x < width; x += 6) put(x + (floor % 2), floor + 1, t.muted(ui.ascii ? '_' : '╱'))
  const blit = (/** @type {(string|null)[][]} */ cells, /** @type {number} */ x0, /** @type {number} */ y0) =>
    cells.forEach((row, dy) => row.forEach((c, dx) => c && put(x0 + dx, y0 + dy, c)))
  for (const side of /** @type {Side[]} */ (['L', 'R'])) {
    const x = side === 'L' ? L.leftX : L.rightX
    const y = side === 'L' ? L.leftY : L.rightY
    blit(spriteCells(ui, v.sprites[side], { flash: v.flash[side] ? '#ffffff' : null, fade: v.fade[side] }), x, y)
  }
  for (const p of v.particles) put(p.x, p.y, p.paint(p.ch))
  const dmg = v.damage
  if (dmg) {
    const cx = (dmg.side === 'L' ? L.leftX : L.rightX) + Math.floor(L.size.width / 2)
    const dy = Math.min(L.leftY, L.rightY) - 1 - Math.round(dmg.rise)
    const paint = dmg.crit
      ? (/** @type {string} */ s) => t.bold(t.reward(s))
      : (/** @type {string} */ s) => t.bold(t.danger(s))
    ;[...dmg.text].forEach((ch, i) => put(cx - Math.floor(dmg.text.length / 2) + i, dy, paint(ch)))
  }
  if (v.banner) {
    const bx = Math.floor((width - v.banner.length) / 2)
    ;[...v.banner].forEach((ch, i) => put(bx + i, 1, t.bold(t.reward(ch))))
  }
  return grid.map((r) => r.join('').replace(/\s+$/, ''))
}

/** Title and both HP bars. @param {import('../ui/kit.js').UI} ui @param {DuelView} v */
export function renderDuelHead(ui, v) {
  const { theme: t, glyphs: g } = ui
  const half = Math.floor((Math.min(ui.cols, 78) - 4) / 2)
  const barW = Math.max(8, half - 14)
  const side = (/** @type {Side} */ s, /** @type {{ login: string, level: number, maxHp: number }} */ f) => {
    const hp = Math.max(0, Math.ceil(v.hp[s]))
    const paint = s === 'L' ? t.success : t.danger
    return [
      `${paint(t.bold(truncate(f.login, half - 8, g.ellipsis)))} ${t.muted(`Lv ${f.level}`)}`,
      `[${bar(ui, (v.hp[s] / f.maxHp) * 100, barW, s === 'L' ? t.success : t.danger)}] ${t.text(`${hp}`)}`,
    ]
  }
  const [la, lb] = side('L', v.left)
  const [ra, rb] = side('R', v.right)
  const pad = (/** @type {string} */ a, /** @type {string} */ b) => `${padEnd(a, half)}  ${b}`
  return [
    `${t.bold(t.brand(`${g.swords}  DUEL`))}  ${t.muted(`last ${v.d.window.days} days · public activity`)}`,
    pad(la, ra),
    pad(lb, rb),
  ]
}

/** @param {import('../ui/kit.js').UI} ui @param {DuelView} v @returns {string[]} */
export function renderDuelFrame(ui, v) {
  const lines = [...renderDuelHead(ui, v), '', ...renderDuelArena(ui, v), '', ...v.log.slice(-3)]
  if (v.result.length) lines.push('', ...v.result)
  if (v.footer) lines.push('', v.footer)
  return lines
}

/**
 * @param {import('../cli/context.js').Ctx} ctx @param {DuelResult} d @param {string} me
 * @param {{ speed?: number }} [o]
 */
export async function presentDuelArena(ctx, d, me, { speed = 1 } = {}) {
  const { term, clock } = ctx
  const ui = () => ctx.ui()
  // The challenger stands on the left, so "you" is always the one on the green side.
  const lf = d.fighters.find((f) => f.login === me) ?? d.fighters[0]
  const rf = d.fighters.find((f) => f !== lf) ?? d.fighters[1]
  const left = fighterSprite(lf.login, 'L')
  const right = fighterSprite(rf.login, 'R', left.index)
  /** @type {DuelView} */
  const v = {
    d,
    left: lf,
    right: rf,
    sprites: { L: left.sprite, R: right.sprite },
    hp: { L: lf.maxHp, R: rf.maxHp },
    dx: { L: 0, R: 0 },
    hop: { L: 0, R: 0 },
    flash: { L: false, R: false },
    fade: { L: 0, R: 0 },
    drop: { L: 0, R: 0 },
    particles: [],
    damage: null,
    log: [],
    result: [],
    banner: null,
    t: 0,
    footer: undefined,
  }
  const sideOf = (/** @type {string} */ login) => /** @type {Side} */ (login === lf.login ? 'L' : 'R')
  const transcript = () => [
    ...renderDuelHeader(ui(), d, me),
    ...d.rounds.map((r) => renderRound(ui(), d, r, me)),
    ...renderDuelResult(ui(), d, me),
  ]
  const t0 = clock.now()
  const draw = () => {
    v.t = clock.now() - t0
    term.frame(renderDuelFrame(ui(), v))
  }
  const skip = new AbortController()
  const unsub = ctx.keys.onAny((a) => {
    if (a.type !== 'interrupt') skip.abort()
  })
  const stopAll = () => skip.abort()
  ctx.signal.addEventListener('abort', stopAll, { once: true })
  v.footer = ui().theme.muted('any key to skip')
  /** @param {number} duration @param {(p: number, el: number) => void} step */
  const tween = async (duration, step) => {
    if (skip.signal.aborted) return
    const start = clock.now()
    const dur = duration / speed
    for (;;) {
      const el = clock.now() - start
      const p = dur > 0 ? Math.min(1, el / dur) : 1
      step(p, el * speed)
      draw()
      if (p >= 1 || skip.signal.aborted || clock.instant) break
      await clock.sleep(33, skip.signal)
    }
  }
  term.hideCursor()
  try {
    const hit = (/** @type {Side} */ s) => (s === 'L' ? 1 : -1)
    await tween(600, () => {})
    for (const r of d.rounds) {
      if (skip.signal.aborted) break
      const att = sideOf(r.attacker)
      const def = att === 'L' ? 'R' : 'L'
      const L = duelLayout(ui(), v)
      const from = v.hp[def]
      const to = r.hp[r.defender]
      // 1. dash in
      await tween(170, (p) => (v.dx[att] = Math.round(hit(att) * L.reach * easeOut(p))))
      // 2. strike: sound, flash, recoil, burst, damage number, HP drain
      ctx.sound.play(att === 'L' ? (r.crit ? 'crit' : 'hit') : 'hurt')
      const amp = r.crit ? 3 : 1
      const base = L.reach * hit(att)
      const defenderX = (def === 'L' ? L.leftX : L.rightX) + Math.floor(L.size.width / 2)
      const impactY = Math.min(L.leftY, L.rightY) + 3
      await tween(520, (p, el) => {
        v.flash[def] = el < 110
        v.dx[def] = el < (r.crit ? 360 : 220) ? hit(att) * amp * (Math.floor(el / 45) % 2 ? 1 : -1) + hit(att) * amp : 0
        v.hop[att] = r.crit && el < 300 ? 1 : 0
        v.particles =
          el < 450
            ? burst(
                defenderX,
                impactY,
                el,
                (s) => ui().theme[r.crit ? 'reward' : 'white'](s),
                ui().ascii ? '*' : '✦',
                r.crit ? 12 : 8,
              )
            : []
        v.damage = { side: def, text: r.crit ? `-${r.damage}!` : `-${r.damage}`, rise: easeOut(p) * 2, crit: r.crit }
        v.hp[def] = lerp(from, to, easeOut(Math.min(1, el / 380)))
      })
      Object.assign(v, { particles: [], damage: null })
      v.flash[def] = false
      v.dx[def] = 0
      v.hop[att] = 0
      v.hp[def] = to
      v.log.push(renderRound(ui(), d, r, me))
      // 3. dash back
      await tween(170, (p) => (v.dx[att] = Math.round(base * (1 - easeOut(p)))))
      v.dx[att] = 0
      await tween(160, () => {})
    }
    if (!skip.signal.aborted) {
      const loser = d.winner ? sideOf(d.fighters.find((f) => f.login !== d.winner)?.login ?? '') : null
      const winner = loser ? (loser === 'L' ? 'R' : 'L') : null
      if (loser && d.endedBy === 'knockout') {
        const L = duelLayout(ui(), v)
        await tween(800, (p) => {
          v.fade[loser] = p
          v.drop[loser] = Math.round(p * 2)
          v.particles = Array.from({ length: 10 }, (_, k) => ({
            x: (loser === 'L' ? L.leftX : L.rightX) + ((k * 5) % L.size.width),
            y: L.floor - 1 - p * 5 - (k % 3),
            ch: ui().ascii ? '.' : '·',
            paint: (/** @type {string} */ s) => ui().theme.lavender(s),
          }))
        })
        v.particles = []
      }
      ctx.sound.play(!d.winner ? 'done' : d.winner === me ? 'victory' : 'defeat')
      v.banner = d.winner ? `${d.winner} WINS!` : 'DRAW'
      v.result = renderDuelResult(ui(), d, me)
      if (winner) {
        const L = duelLayout(ui(), v)
        await tween(900, (_p, el) => {
          v.hop[winner] = Math.floor(el / 150) % 2 === 0 ? 1 : 0
          v.particles =
            el < 700
              ? burst(
                  (winner === 'L' ? L.leftX : L.rightX) + 6,
                  L.leftY + 2,
                  el,
                  (s) => ui().theme.reward(s),
                  ui().ascii ? '*' : '★',
                  10,
                )
              : []
        })
        v.hop[winner] = 0
        v.particles = []
      } else await tween(500, () => {})
    }
    term.frame(transcript())
    term.commit()
  } finally {
    unsub()
    ctx.signal.removeEventListener('abort', stopAll)
    term.showCursor()
  }
}
