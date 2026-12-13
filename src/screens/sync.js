// @ts-check
/**
 * Sync progress (spec §3.2). Pure renderer + presenter.
 * Animated: overall bar + per-step spinner redrawn in place.
 * Static (piped / --no-animation): one plain line per finished step.
 */
import { labeledBar, padEnd, truncate } from '../ui/kit.js'
import { spinnerFrame } from '../ui/motion.js'

export const SYNC_LABEL_COLS = 42
export const SYNC_BAR_CELLS = 30

/** @typedef {{ id: string, label: string, state: 'start'|'done'|'error', detail?: string }} StepView */

/**
 * @param {import('../ui/kit.js').UI} ui
 * @param {{ pct: number, steps: StepView[], t?: number }} s
 * @returns {string[]}
 */
export function renderSync(ui, { pct, steps, t = 0 }) {
  const lines = [
    labeledBar(ui, {
      label: 'Sync',
      pct,
      width: Math.min(SYNC_BAR_CELLS, ui.cols - 11),
      labelPaint: ui.theme.text,
      fill: ui.theme.brand,
    }),
    '',
  ]
  for (const s of steps) lines.push(renderStep(ui, s, t))
  return lines
}

/** @param {import('../ui/kit.js').UI} ui @param {StepView} s @param {number} [t] */
export function renderStep(ui, s, t = 0) {
  const { theme: th, glyphs: g } = ui
  // Spec: label padded to 42 cols. Narrower terminals shrink the label column
  // to the longest label, then truncate the detail.
  const labelCols = ui.cols >= 80 ? SYNC_LABEL_COLS : Math.min(SYNC_LABEL_COLS, Math.max(20, ui.cols - 22))
  const fit = (line) => truncate(line, ui.cols, g.ellipsis)
  if (s.state === 'done') {
    const label = padEnd(truncate(s.label, labelCols - 1, g.ellipsis), labelCols)
    return fit(`${th.success(g.ok)} ${th.text(label)}${s.detail ? th.muted(s.detail) : ''}`).trimEnd()
  }
  if (s.state === 'error') return fit(`${th.danger(g.fail)} ${th.text(s.label)}`)
  return fit(`${th.brand(spinnerFrame(ui, t))} ${th.text(s.label)}`)
}

/**
 * @param {import('../ui/kit.js').UI} ui
 * @param {import('../core-contract.js').SyncSummary} sum
 */
export function renderSyncSummary(ui, sum) {
  const { theme: th, glyphs: g } = ui
  const gained = sum.xpGained > 0 ? th.success(`+${sum.xpGained} XP`) : th.muted('no new XP')
  return [
    '',
    `${th.reward(g.star)} ${th.bold(th.text('Sync complete'))}  ${gained} ${th.muted(g.bullet)} ${th.brand(`Lv ${sum.level}`)} ${th.reward(sum.className)}`,
    th.muted(
      `  ${g.arrow} commitquest profile to see your character${sum.xpGained > 0 ? `, commitquest battle to fight` : ''}`,
    ),
  ]
}

/**
 * @param {import('../cli/context.js').Ctx} ctx
 * @param {{ user?: string, summary?: boolean }} [o]
 * @returns {Promise<import('../core-contract.js').SyncSummary>}
 */
export async function presentSync(ctx, { user, summary = true } = {}) {
  const { term, clock } = ctx
  /** @type {StepView[]} */
  const steps = []
  let pct = 0
  const animated = ctx.caps.animation && !ctx.caps.json
  const start = clock.now()
  const draw = () => term.frame(renderSync(ctx.ui(), { pct, steps, t: clock.now() - start }))

  /** @param {import('../core-contract.js').SyncStep} s */
  const onStep = (s) => {
    const i = steps.findIndex((x) => x.id === s.id)
    if (i === -1) steps.push({ ...s })
    else steps[i] = { ...steps[i], ...s }
    if (s.state === 'done') ctx.sound.play('tick')
    if (!animated && !ctx.caps.json && s.state !== 'start') ctx.out(renderStep(ctx.ui(), s))
    if (animated) draw()
  }
  const onProgress = (p) => {
    pct = p
  }

  let ticker = null
  if (animated) {
    term.hideCursor()
    draw()
    ticker = setInterval(draw, 80)
  }
  const settle = () => {
    if (ticker) clearInterval(ticker)
    ticker = null
    if (animated) {
      draw()
      term.commit()
      term.showCursor()
    }
  }
  try {
    const result = await ctx.core.sync.run({ user, onStep, onProgress })
    pct = 100
    settle()
    if (result.xpGained > 0) ctx.sound.play('xp')
    if (summary && !ctx.caps.json) for (const l of renderSyncSummary(ctx.ui(), result)) ctx.out(l)
    return result
  } catch (e) {
    settle()
    throw e
  }
}
