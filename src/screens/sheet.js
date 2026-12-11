// @ts-check
/**
 * Character sheet (spec §3.3). Pure renderers + an animated presenter.
 * Box: 40 columns wide, 38 inner. With color disabled the box matches the
 * spec byte-for-byte for the mock character.
 */
import { animate } from '../ui/motion.js'
import { box, labeledBar, padEnd, truncate, visibleWidth } from '../ui/kit.js'
import { renderSprite, spriteSize } from '../ui/sprites/render.js'
import { HERO } from '../ui/sprites/data.js'

export const SHEET_INNER = 38
export const XP_BAR_CELLS = 24
export const PORTRAIT_MIN_COLS = 100

const STAT_ROWS = /** @type {const} */ ([
  ['str', 'STR', 'danger', 'Commit Volume'],
  ['int', 'INT', 'info', 'PR Reviews'],
  ['dex', 'DEX', 'success', 'Commit Streak'],
  ['con', 'CON', 'reward', 'Repo Diversity'],
])

/** @param {number} xp @param {number} next */
export const xpPercent = (xp, next) => (next > 0 ? Math.max(0, Math.min(100, (xp / next) * 100)) : 0)

/**
 * Sheet box lines.
 * @param {import('../ui/kit.js').UI} ui
 * @param {import('../core-contract.js').Character} c
 * @param {{ pulse?: boolean, visibleRows?: number }} [o] pulse: buff highlight phase
 * @returns {string[]}
 */
export function renderSheetBox(ui, c, { pulse = false } = {}) {
  const t = ui.theme
  const ell = ui.glyphs.ellipsis
  const valueWidth = SHEET_INNER - 9 // " " + 8-col label
  const row = (label, value) => ` ${t.muted(padEnd(label, 8))}${truncate(value, valueWidth, ell)}`
  const fitPlain = (s) => truncate(s, valueWidth, ell)
  /** @param {readonly ['str'|'int'|'dex'|'con', string, 'danger'|'info'|'success'|'reward', string]} r */
  const statLine = ([key, name, tok, desc]) => {
    const v = String(c.stats?.[key] ?? 0)
    return ` ${t.bold(t[tok](name))}  ${t.text(padEnd(v, 2))}  ${t.muted(desc)}`
  }
  const days = c.streakDays === 1 ? 'Day' : 'Days'
  const buffText = c.buffs?.length ? c.buffs.map((b) => `${b.name} (+${b.xpBonusPct}% XP)`).join(', ') : ''
  const buffPaint = (s) => (pulse ? t.bold(t.success(s)) : t.success(s))
  const rows = [
    { text: t.bold(t.reward('COMMITQUEST')), align: /** @type {const} */ ('center') },
    { divider: /** @type {const} */ (true) },
    row('Name:', t.success(fitPlain(c.name))),
    row('Class:', t.reward(fitPlain(c.class))),
    row('Level:', t.brand(String(c.level))),
    row('XP:', `${t.success(String(c.xp))} ${t.text(`/ ${c.xpToNext}`)}`),
    '',
    ...STAT_ROWS.map(statLine),
    '',
    ` ${t.muted('Streak:')} ${t.reward(`${c.streakDays} ${days}`)}`,
    buffText
      ? ` ${t.muted('Buff:')} ${buffPaint(truncate(buffText, SHEET_INNER - 7, ell))}`
      : ` ${t.muted('Buff:')} ${t.muted('none')}`,
    '',
    ` ${t.muted('Equipped Items:')}`,
    ...(c.equipped?.length
      ? c.equipped.map((i) => ` ${t.text('-')} ${t.reward(truncate(i.name, SHEET_INNER - 3, ell))}`)
      : [` ${t.muted('- nothing equipped yet')}`]),
  ]
  return box(ui, rows, { inner: SHEET_INNER, border: t.brand })
}

/** ` XP [██████████░░░░░░░░░░░░░░] 44%` @param {import('../ui/kit.js').UI} ui @param {import('../core-contract.js').Character} c @param {number} [fill] 0..1 */
export function renderXpLine(ui, c, fill = 1) {
  const pct = xpPercent(c.xp, c.xpToNext) * Math.max(0, Math.min(1, fill))
  return ` ${labeledBar(ui, { label: 'XP', pct, width: XP_BAR_CELLS })}`
}

/**
 * Framed hero portrait with caption.
 * @param {import('../ui/kit.js').UI} ui
 * @param {import('../core-contract.js').Character} c
 * @param {{ bob?: number }} [o] bob: 0 or 1 row offset
 */
export function renderPortrait(ui, c, { bob = 0 } = {}) {
  const t = ui.theme
  const caption = `${c.name} ${ui.glyphs.bullet} Lv ${c.level}`
  const { width: sw } = spriteSize(HERO)
  const inner = Math.max(sw + 6, visibleWidth(caption) + 2)
  const sprite = renderSprite(ui, HERO)
  const padL = Math.floor((inner - sw) / 2)
  const art = [...Array(bob ? 0 : 1).fill(''), ...sprite, ...Array(bob ? 1 : 0).fill('')].map((l) =>
    l ? ' '.repeat(padL) + l : '',
  )
  return box(ui, ['', ...art, '', { text: t.muted(caption), align: 'center' }], {
    inner,
    style: 'single',
    border: t.brand,
  })
}

/**
 * Full screen: box + XP line (+ portrait at ≥100 cols).
 * @param {import('../ui/kit.js').UI} ui
 * @param {import('../core-contract.js').Character} c
 * @param {{ fill?: number, pulse?: boolean, bob?: number, portrait?: boolean, visibleRows?: number }} [o]
 */
export function renderSheet(ui, c, { fill = 1, pulse = false, bob = 0, portrait = true, visibleRows } = {}) {
  let left = [...renderSheetBox(ui, c, { pulse }), renderXpLine(ui, c, fill)]
  if (visibleRows !== undefined) left = left.slice(0, visibleRows)
  if (!portrait || ui.cols < PORTRAIT_MIN_COLS) return left
  const right = renderPortrait(ui, c, { bob })
  const gap = Math.max(4, Math.min(24, ui.cols - (SHEET_INNER + 2) - visibleWidth(right[0]) - 2))
  const height = Math.max(left.length, right.length)
  const out = []
  for (let i = 0; i < height; i += 1) {
    const l = left[i] ?? ''
    const r = right[i] ?? ''
    out.push(r ? padEnd(l, SHEET_INNER + 2) + ' '.repeat(gap) + r : l)
  }
  return out
}

/**
 * Present the sheet. Animated: XP bar fills 0→value (~0.6 s), buff pulses,
 * portrait bobs; then the final static frame is committed.
 * In live mode (from the dashboard) it keeps bobbing until a key is pressed.
 * @param {import('../cli/context.js').Ctx} ctx
 * @param {import('../core-contract.js').Character} c
 * @param {{ live?: boolean, lineByLine?: number, idleMs?: number }} [o] lineByLine: ms per line reveal (demo)
 */
export async function presentSheet(ctx, c, { live = false, lineByLine = 0, idleMs = 1600 } = {}) {
  const { term, clock } = ctx
  if (!ctx.caps.animation) {
    for (const l of renderSheet(ctx.ui(), c)) ctx.out(l)
    return
  }
  term.hideCursor()
  if (lineByLine > 0) {
    const total = renderSheet(ctx.ui(), c, { fill: 0 }).length
    for (let n = 1; n <= total && !ctx.signal.aborted; n += 1) {
      term.frame(renderSheet(ctx.ui(), c, { fill: 0, visibleRows: n }))
      await clock.sleep(lineByLine, ctx.signal)
    }
  }
  await animate({
    clock,
    duration: 600,
    signal: ctx.signal,
    draw: (t) => term.frame(renderSheet(ctx.ui(), c, { fill: t / 600, pulse: Math.floor(t / 300) % 2 === 1 })),
  })
  if (clock.instant) {
    // Virtual time would spin the idle loop; just wait for a key in live mode.
    term.frame(renderSheet(ctx.ui(), c))
    if (live) await ctx.keys.next(ctx.signal)
    term.commit()
    term.showCursor()
    return
  }
  // A couple of idle beats: bob + pulse (≈0.8 s per bob).
  const idleUntil = live ? Infinity : idleMs
  const start = clock.now()
  const stop = new AbortController()
  const unsub = ctx.keys.onAny((a) => {
    if (live && (a.type === 'back' || a.type === 'select' || a.type === 'other')) stop.abort()
  })
  ctx.signal.addEventListener('abort', () => stop.abort(), { once: true })
  while (!stop.signal.aborted && clock.now() - start < idleUntil) {
    const t = clock.now() - start
    term.frame(renderSheet(ctx.ui(), c, { bob: Math.floor(t / 800) % 2, pulse: Math.floor(t / 700) % 2 === 1 }))
    await clock.sleep(100, stop.signal)
  }
  unsub()
  term.frame(renderSheet(ctx.ui(), c))
  term.commit()
  term.showCursor()
}
