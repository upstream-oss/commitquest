// @ts-check
/**
 * Battle screen (spec §3.6). Pure renderer over a BattleView + a presenter
 * that drives the round / victory sequence from BattleResult.rounds.
 *
 * Layout: header · boss HP · arena (≤14 rows) · battle log · result lines.
 * The arena is a cell grid so stars, sprites, projectile, particles and the
 * floating damage number composite cleanly; each cell is 1 visible column.
 */
import { easeOut, lerp } from '../ui/clock.js'
import { bar, rarityName, screenHints, truncate } from '../ui/kit.js'
import { spriteCells, spriteSize } from '../ui/sprites/render.js'
import { HERO, NULL_POINTER_PHANTOM } from '../ui/sprites/data.js'

export const ARENA_ROWS = 14
export const HP_BAR_CELLS = 30

/**
 * @typedef {{ x: number, y: number, ch: string, paint: (s: string) => string }} Particle
 * @typedef {{
 *   boss: import('../core-contract.js').Boss,
 *   hp: number,
 *   log: { action: string, damage: number, crit?: boolean, final?: boolean }[],
 *   t?: number,
 *   heroDx?: number, heroHop?: number,
 *   bossDx?: number, bossBob?: number, bossFlash?: boolean, bossFade?: number, bossGone?: boolean,
 *   projectile?: number | null,
 *   particles?: Particle[],
 *   damage?: { text: string, rise: number, crit?: boolean } | null,
 *   result?: string[],
 *   arena?: boolean,
 *   footer?: string,
 * }} BattleView
 */

/** "acme/web-app#128" → "PR #128". @param {string} ref */
export const prLabel = (ref) => {
  const m = /#(\d+)/.exec(ref ?? '')
  return m ? `PR #${m[1]}` : ref
}

/** Deterministic 0..1 noise. @param {number} a @param {number} b */
function noise(a, b) {
  let n = (a * 73856093) ^ (b * 19349663)
  n = (n ^ (n >>> 13)) >>> 0
  n = Math.imul(n, 1274126177) >>> 0
  return (n % 1000) / 1000
}

/** @param {import('../ui/kit.js').UI} ui */
export function arenaSize(ui) {
  const width = Math.max(36, Math.min(ui.cols, 78))
  const height = Math.max(9, Math.min(ARENA_ROWS, ui.rows - 14))
  return { width, height }
}

/**
 * Geometry shared by renderer and presenter.
 * @param {import('../ui/kit.js').UI} ui
 * @param {BattleView} v
 */
export function arenaLayout(ui, v) {
  const { width, height } = arenaSize(ui)
  const floor = height - 3
  const hero = spriteSize(HERO)
  const boss = spriteSize(NULL_POINTER_PHANTOM)
  const heroX = 3 + (v.heroDx ?? 0)
  const heroY = floor - hero.height - (v.heroHop ?? 0)
  const bossX = width - boss.width - Math.max(3, Math.floor(width / 10)) + (v.bossDx ?? 0)
  const bossY = Math.max(2, floor - boss.height - 2 + (v.bossBob ?? 0))
  return {
    width,
    height,
    floor,
    heroX,
    heroY,
    bossX,
    bossY,
    hero,
    boss,
    impactX: bossX + 2,
    impactY: bossY + Math.floor(boss.height / 2),
  }
}

/**
 * @param {import('../ui/kit.js').UI} ui
 * @param {BattleView} v
 * @returns {string[]}
 */
export function renderArena(ui, v) {
  const { theme: t, glyphs: g } = ui
  const L = arenaLayout(ui, v)
  const { width, height, floor } = L
  /** @type {string[][]} */
  const grid = Array.from({ length: height }, () => Array(width).fill(' '))
  const put = (x, y, s) => {
    const xi = Math.round(x)
    const yi = Math.round(y)
    if (yi >= 0 && yi < height && xi >= 0 && xi < width) grid[yi][xi] = s
  }
  const time = v.t ?? 0

  // Starfield: sparse, twinkling (deterministic per cell).
  for (let y = 0; y < floor - 1; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const n = noise(x + 7, y + 3)
      if (n > 0.955) {
        const phase = Math.floor(time / 450 + n * 10) % 4
        put(x, y, phase === 0 ? t.lavender(ui.ascii ? '+' : '✦') : t.muted(ui.ascii ? '.' : '·'))
      }
    }
  }
  // Floor + perspective lines.
  for (let x = 0; x < width; x += 1) put(x, floor, t.brand(ui.ascii ? '=' : '▔'))
  for (let x = 2; x < width; x += 6) put(x + (floor % 2), floor + 1, t.muted(ui.ascii ? '_' : '╱'))
  for (let x = 4; x < width; x += 9) put(x, floor + 2, t.muted(ui.ascii ? '.' : '·'))

  // Sprites.
  const blit = (cells, x0, y0) =>
    cells.forEach((row, dy) =>
      row.forEach((c, dx) => {
        if (c) put(x0 + dx, y0 + dy, c)
      }),
    )
  if (!v.bossGone) {
    const label = NULL_POINTER_PHANTOM.label ?? v.boss.name
    const lx = Math.max(
      0,
      Math.min(width - label.length, L.bossX + Math.floor(L.boss.width / 2) - Math.floor(label.length / 2)),
    )
    ;[...truncate(label, width, '')].forEach((ch, i) => put(lx + i, L.bossY - 2, t.lavender(ch)))
    blit(
      spriteCells(ui, NULL_POINTER_PHANTOM, { flash: v.bossFlash ? '#ffffff' : null, fade: v.bossFade ?? 0 }),
      L.bossX,
      L.bossY,
    )
  }
  blit(spriteCells(ui, HERO), L.heroX, L.heroY)

  // Projectile: purple trail + green head.
  if (typeof v.projectile === 'number') {
    const x0 = L.heroX + L.hero.width
    const x1 = L.bossX - 1
    const hx = lerp(x0, x1, v.projectile)
    const y = L.heroY + 3
    for (let k = 1; k <= 3; k += 1) put(hx - k, y, t.brand(ui.ascii ? '-' : '━'))
    put(hx, y, t.success(ui.ascii ? 'o' : '●'))
  }
  for (const p of v.particles ?? []) put(p.x, p.y, p.paint(p.ch))

  // Floating damage number.
  if (v.damage) {
    const txt = v.damage.text
    const dx = L.bossX + Math.floor(L.boss.width / 2) - Math.floor(txt.length / 2)
    const dy = L.bossY - 1 - Math.round(v.damage.rise)
    const paint = v.damage.crit ? (s) => t.bold(t.reward(s)) : (s) => t.bold(t.danger(s))
    ;[...txt].forEach((ch, i) => put(dx + i, dy, paint(ch)))
  }
  void g
  return grid.map((r) => r.join('').replace(/\s+$/, ''))
}

/** `▸ action   -120  critical!` @param {import('../ui/kit.js').UI} ui @param {BattleView['log'][number]} r */
export function logLine(ui, r) {
  const t = ui.theme
  const dmg = t.bold(t.danger(`-${r.damage}`))
  const tag = r.final ? `  ${t.bold(t.reward('FINAL BLOW'))}` : r.crit ? `  ${t.bold(t.reward('critical!'))}` : ''
  return truncate(`${t.brand(ui.glyphs.pointer)} ${t.text(r.action)}   ${dmg}${tag}`, ui.cols, ui.glyphs.ellipsis)
}

/**
 * Victory / defeat lines for a finished fight.
 * @param {import('../ui/kit.js').UI} ui
 * @param {import('../core-contract.js').Boss} boss
 * @param {import('../core-contract.js').BattleResult} r
 * @param {number} [stage] how many result lines to reveal (Infinity = all)
 */
export function resultLines(ui, boss, r, stage = Infinity) {
  const { theme: t, glyphs: g } = ui
  if (!r.victory) {
    return [
      `${t.bold(t.danger(`${g.fail} DEFEATED`))}  ${t.text(`${boss.name} survives.`)}`,
      t.muted(`  ${g.arrow} Push more commits to power up, then run \`commitquest battle\` again.`),
    ].slice(0, stage)
  }
  const lines = [
    `${t.bold(t.reward(`${g.star} VICTORY ${g.star}`))}  ${t.text(`${boss.name} defeated`)}  ${t.bold(t.success(`+${r.xpGained} XP`))}`,
  ]
  if (r.leveledUp) {
    const gains = Object.entries(r.leveledUp.statGains)
      .map(([k, n]) => `${k.toUpperCase()} +${n}`)
      .join('  ')
    lines.push(
      `${t.bold(t.reward(`LEVEL UP!  ${r.leveledUp.from} ${g.longArrow} ${r.leveledUp.to}`))}  ${t.muted(gains)}`,
    )
  }
  if (r.itemUnlocked) {
    const rar = r.itemUnlocked.rarity[0].toUpperCase() + r.itemUnlocked.rarity.slice(1)
    lines.push(
      `${t.brand(g.sparkle)} ${t.text('ITEM UNLOCKED:')} ${rarityName(ui, `${r.itemUnlocked.name} (${rar})`, r.itemUnlocked.rarity)}`,
    )
  }
  return lines.slice(0, stage).map((l) => truncate(l, ui.cols, g.ellipsis))
}

/** Header + HP line. @param {import('../ui/kit.js').UI} ui @param {BattleView} v */
export function renderBattleHead(ui, v) {
  const t = ui.theme
  const pct = v.boss.maxHp > 0 ? (v.hp / v.boss.maxHp) * 100 : 0
  return [
    truncate(
      `${t.bold(t.danger(`${ui.glyphs.swords}  BOSS BATTLE`))}  ${t.bold(t.text(v.boss.name))}  ${t.muted(`(spawned from ${prLabel(v.boss.triggerRef)})`)}`,
      ui.cols,
      ui.glyphs.ellipsis,
    ),
    `${t.bold(t.danger('BOSS HP'))} [${bar(ui, pct, Math.max(10, Math.min(HP_BAR_CELLS, ui.cols - 15)), t.danger)}] ${t.text(`${Math.ceil(Math.max(0, pct))}%`)}`,
  ]
}

/** @param {import('../ui/kit.js').UI} ui @param {BattleView} v @returns {string[]} */
export function renderBattle(ui, v) {
  const lines = [...renderBattleHead(ui, v)]
  if (v.arena !== false) lines.push('', ...renderArena(ui, v))
  lines.push('', ...v.log.map((r) => logLine(ui, r)))
  if (v.result?.length) lines.push('', ...v.result)
  if (v.footer) lines.push('', v.footer)
  return lines
}

/** Radial burst particles at age (ms). @param {number} cx @param {number} cy @param {number} age @param {(s: string) => string} paint @param {string} ch @param {number} [n] */
export function burst(cx, cy, age, paint, ch, n = 8) {
  const r = 1 + age / 90
  /** @type {Particle[]} */
  const out = []
  for (let i = 0; i < n; i += 1) {
    const a = (i / n) * Math.PI * 2
    out.push({ x: cx + Math.cos(a) * r * 2, y: cy + Math.sin(a) * r * 0.8, ch, paint })
  }
  return out
}

/**
 * Animated presenter. Any key skips to the final transcript.
 * @param {import('../cli/context.js').Ctx} ctx
 * @param {import('../core-contract.js').Boss} boss
 * @param {import('../core-contract.js').BattleResult} result
 * @param {{ speed?: number }} [o]
 */
export async function presentBattle(ctx, boss, result, { speed = 1 } = {}) {
  const { term, clock } = ctx
  const ui = () => ctx.ui()
  const finalView = () =>
    /** @type {BattleView} */ ({
      boss,
      hp: result.rounds.at(-1)?.bossHpAfter ?? boss.hp,
      log: result.rounds.map((r, i) => ({ ...r, final: result.victory && i === result.rounds.length - 1 })),
      bossGone: result.victory,
      result: resultLines(ui(), boss, result),
    })

  if (!ctx.caps.animation) {
    for (const l of renderBattle(ui(), { ...finalView(), arena: false })) ctx.out(l)
    return
  }

  /** @type {BattleView} */
  const v = { boss, hp: boss.hp, log: [], t: 0, particles: [], footer: screenHints(ui(), ['any key skip']) }
  const t0 = clock.now()
  const draw = () => {
    v.t = clock.now() - t0
    term.frame(renderBattle(ui(), v))
  }
  const skip = new AbortController()
  const unsub = ctx.keys.onAny((a) => {
    if (a.type !== 'interrupt') skip.abort()
  })
  const stopAll = () => skip.abort()
  ctx.signal.addEventListener('abort', stopAll, { once: true })
  const ms = (n) => n / speed
  /** @param {number} duration @param {(p: number, el: number) => void} step */
  const tween = async (duration, step) => {
    if (skip.signal.aborted) return
    const start = clock.now()
    const d = ms(duration)
    for (;;) {
      const el = clock.now() - start
      const p = d > 0 ? Math.min(1, el / d) : 1
      step(p, el * speed)
      v.bossBob = Math.round(Math.sin((clock.now() - t0) / 380))
      draw()
      if (p >= 1 || skip.signal.aborted || clock.instant) break
      await clock.sleep(33, skip.signal)
    }
  }

  term.hideCursor()
  try {
    await tween(700, () => {}) // intro: twinkle + bob
    let hp = boss.hp
    for (let i = 0; i < result.rounds.length && !skip.signal.aborted; i += 1) {
      const r = result.rounds[i]
      const isFinal = result.victory && i === result.rounds.length - 1
      // 1. lunge
      await tween(150, (p) => (v.heroDx = Math.round(3 * Math.sin(p * Math.PI))))
      v.heroDx = 0
      // 2. projectile
      await tween(350, (p) => (v.projectile = p))
      v.projectile = null
      // 3. impact: flash, shake, burst, damage number, HP drain
      const L = arenaLayout(ui(), v)
      const amp = r.crit ? 2 : 1
      const from = hp
      hp = r.bossHpAfter
      ctx.sound.play(r.actor === 'boss' ? 'hurt' : r.crit ? 'crit' : 'hit')
      await tween(600, (p, el) => {
        v.bossFlash = el < 100
        v.bossDx = el < (r.crit ? 320 : 200) ? (Math.floor(el / 40) % 2 ? amp : -amp) : 0
        v.particles =
          el < 450 ? burst(L.impactX + 4, L.impactY, el, (s) => ctx.ui().theme.white(s), ui().ascii ? '*' : '✦') : []
        v.damage = { text: r.crit ? `-${r.damage}!` : `-${r.damage}`, rise: easeOut(p) * 2, crit: r.crit }
        v.hp = lerp(from, hp, easeOut(Math.min(1, el / 400)))
      })
      Object.assign(v, { bossFlash: false, bossDx: 0, particles: [], damage: null, hp })
      // 4. log line
      v.log.push({ ...r, final: isFinal })
      draw()
      // 5. dissolve on the final blow
      if (isFinal) {
        await tween(700, (p, el) => {
          v.bossFade = p
          v.particles = Array.from({ length: 10 }, (_, k) => ({
            x: L.bossX + ((k * 5) % L.boss.width),
            y: L.bossY + L.boss.height - el / 70 - (k % 3),
            ch: ui().ascii ? '.' : '·',
            paint: (s) => ctx.ui().theme.lavender(s),
          }))
        })
        Object.assign(v, { bossGone: true, particles: [], bossFade: 0 })
      } else {
        await tween(250, () => {})
      }
    }
    if (!skip.signal.aborted) {
      const res = resultLines(ui(), boss, result)
      ctx.sound.play(result.victory ? 'victory' : 'defeat')
      // Victory line + hero hop.
      v.result = res.slice(0, 1)
      await tween(600, (_p, el) => (v.heroHop = result.victory && Math.floor(el / 150) % 2 === 0 ? 1 : 0))
      v.heroHop = 0
      // Level up + gold burst.
      if (result.leveledUp) {
        ctx.sound.play('levelup')
        v.result = res.slice(0, 2)
        const L = arenaLayout(ui(), v)
        await tween(800, (_p, el) => {
          v.particles =
            el < 650
              ? burst(L.heroX + 6, L.heroY + 2, el, (s) => ctx.ui().theme.reward(s), ui().ascii ? '*' : '★', 10)
              : []
        })
        v.particles = []
      }
      v.result = res
      await tween(500, () => {})
    }
    // Final transcript (also where a skip lands).
    term.frame(renderBattle(ui(), { ...finalView(), t: v.t }))
    term.commit()
  } finally {
    unsub()
    ctx.signal.removeEventListener('abort', stopAll)
    term.showCursor()
  }
}
