// @ts-check
/**
 * Activity feed (spec §3.4): HUD line, then events in two beats
 * (left part, reward ~450 ms later with the HUD XP counting up).
 */
import { easeOut } from '../ui/clock.js'
import { screenHints, truncate } from '../ui/kit.js'
import { activityLayout, eventRow, reward } from './activity-format.js'

export const EVENT_GAP_MS = 1450
export const REWARD_DELAY_MS = 450
export const COUNT_MS = 700
export const BLINK_MS = 2000

/**
 * @typedef {{
 *   character: import('../core-contract.js').Character,
 *   events: import('../core-contract.js').ActivityEvent[],
 *   shown: number, rewardShown: boolean, hudXp: number,
 *   blinkOff?: boolean, prompt?: string, footer?: boolean, live?: boolean, interactive?: boolean,
 * }} WatchView
 */

/** @param {import('../ui/kit.js').UI} ui @param {import('../core-contract.js').Character} c @param {number} xp */
export function renderHud(ui, c, xp) {
  const { theme: t, glyphs: g } = ui
  const buff = c.buffs[0]
  const mult = buff ? `${g.times}${(1 + buff.xpBonusPct / 100).toFixed(1).replace(/\.0$/, '')}` : ''
  const left = `${t.success(c.name)} ${t.muted(g.bullet)} ${t.brand(`Lv ${c.level}`)} ${t.muted(g.bullet)} ${t.text('XP')} ${t.bold(t.success(String(Math.round(xp))))} ${t.text(`/ ${c.xpToNext}`)}`
  return truncate(
    buff ? `${left}   ${t.muted('Buff:')} ${t.success(`${buff.name} ${mult}`)}` : left,
    ui.cols,
    g.ellipsis,
  )
}

/** @param {import('../ui/kit.js').UI} ui @param {WatchView} v @returns {string[]} */
export function renderWatch(ui, v) {
  const t = ui.theme
  const c = v.character
  const buffPct = c.buffs[0]?.xpBonusPct ?? 50
  const lines = []
  if (v.prompt) lines.push(v.prompt)
  lines.push(renderHud(ui, c, v.hudXp), '')
  if (!v.events.length) {
    lines.push(
      t.muted(
        v.live
          ? 'Listening for new activity… push a commit to see it here.'
          : 'No activity yet. Push a commit, open a PR or review one, then run `commitquest sync`.',
      ),
    )
  }
  const visible = v.events.slice(0, v.shown)
  const maxRows = Math.max(3, ui.rows - lines.length - 4)
  const start = Math.max(0, visible.length - maxRows)
  const layout = activityLayout(ui, v.events.length ? v.events : visible, ui.cols, buffPct)
  let bossShown = false
  visible.forEach((e, i) => {
    if (i < start) return
    const isLast = i === visible.length - 1
    const rewardVisible = !isLast || v.rewardShown
    const blinkOff = isLast && v.blinkOff && e.effect === 'boss'
    lines.push(eventRow(ui, e, { streakDays: c.streakDays, buffPct, rewardVisible, blinkOff, layout }))
    if (e.effect === 'boss' && rewardVisible) bossShown = true
  })
  if (bossShown) {
    const cta = v.interactive === false ? 'Run `commitquest battle` to fight it' : 'Press B to fight now'
    lines.push('', `${t.bold(t.brand(ui.glyphs.swords))} ${t.reward(cta)}`)
  }
  if (v.footer) lines.push('', screenHints(ui, [...(bossShown ? ['b fight'] : []), 's skip', 'q back']))
  return lines
}

/** XP gained by an event (only plain XP rewards count up). @param {import('../ui/kit.js').UI} ui @param {import('../core-contract.js').ActivityEvent} e */
const gain = (ui, e) => reward(ui, e).xp

/**
 * @param {import('../cli/context.js').Ctx} ctx
 * @param {{
 *   character: import('../core-contract.js').Character,
 *   events: import('../core-contract.js').ActivityEvent[],
 *   prompt?: string, live?: boolean, wait?: boolean, speed?: number,
 * }} o
 * @returns {Promise<'fight' | 'back' | 'done'>}
 */
export async function presentWatch(ctx, { character, events, prompt, live = false, wait = true, speed = 1 }) {
  const gapMs = EVENT_GAP_MS / speed
  const rewardMs = REWARD_DELAY_MS / speed
  const countMs = COUNT_MS / speed
  const blinkMs = BLINK_MS / speed
  const { term, clock } = ctx
  const startXp = character.xp
  const finalXp = startXp + events.reduce((s, e) => s + gain(ctx.ui(), e), 0)

  if (!ctx.caps.animation) {
    const lines = renderWatch(ctx.ui(), {
      character,
      events,
      shown: events.length,
      rewardShown: true,
      hudXp: finalXp,
      prompt,
      interactive: ctx.caps.interactive,
    })
    for (const l of lines) ctx.out(l)
    return 'done'
  }

  /** @type {WatchView} */
  const v = {
    character,
    events: [...events],
    shown: 0,
    rewardShown: false,
    hudXp: startXp,
    prompt,
    footer: true,
    live,
  }
  const draw = () => term.frame(renderWatch(ctx.ui(), v))
  const skip = new AbortController()
  /** @type {'fight'|'back'|null} */
  let exit = null
  const unsub = ctx.keys.onAny((a) => {
    if (a.type === 'skip') skip.abort()
    else if (a.type === 'back') {
      exit = 'back'
      skip.abort()
    } else if (a.type === 'fight' && v.events.slice(0, v.shown).some((e) => e.effect === 'boss')) {
      exit = 'fight'
      skip.abort()
    }
  })
  const abortAll = () => skip.abort()
  ctx.signal.addEventListener('abort', abortAll, { once: true })
  const sleep = (ms) => (skip.signal.aborted ? Promise.resolve() : clock.sleep(ms, skip.signal))

  term.hideCursor()
  try {
    for (let i = 0; i < v.events.length && !skip.signal.aborted; i += 1) {
      const e = v.events[i]
      v.shown = i + 1
      v.rewardShown = false
      draw()
      await sleep(rewardMs)
      v.rewardShown = true
      const from = v.hudXp
      const to = from + gain(ctx.ui(), e)
      const t0 = clock.now()
      let elapsed = 0
      const tail = Math.max(countMs, e.effect === 'boss' ? blinkMs : 0, gapMs - rewardMs)
      while (elapsed < tail && !skip.signal.aborted) {
        v.hudXp = from + (to - from) * easeOut(Math.min(1, elapsed / countMs))
        v.blinkOff = e.effect === 'boss' && elapsed < blinkMs && Math.floor((elapsed * speed) / 250) % 2 === 1
        draw()
        if (clock.instant) break
        await sleep(50)
        elapsed = clock.now() - t0
      }
      v.hudXp = to
      v.blinkOff = false
    }
    // Skipped or finished: final frame.
    v.shown = v.events.length
    v.rewardShown = true
    v.hudXp = finalXp
    v.blinkOff = false
    draw()

    if (live && ctx.core.activity.subscribe && !exit && !ctx.signal.aborted) {
      const off = ctx.core.activity.subscribe((e) => {
        v.events.push(e)
        v.shown = v.events.length
        v.hudXp += gain(ctx.ui(), e)
        draw()
      })
      while (!exit && !ctx.signal.aborted) {
        const a = await ctx.keys.next(ctx.signal)
        if (a.type === 'back') exit = 'back'
        if (a.type === 'fight' && v.events.some((x) => x.effect === 'boss')) exit = 'fight'
      }
      off()
    }
    while (wait && !exit && !ctx.signal.aborted && ctx.caps.interactive) {
      const a = await ctx.keys.next(ctx.signal)
      if (a.type === 'back' || a.type === 'select') exit = 'back'
      if (a.type === 'fight' && v.events.some((x) => x.effect === 'boss')) exit = 'fight'
    }
    v.footer = false
    draw()
    term.commit()
    return exit ?? 'done'
  } finally {
    unsub()
    ctx.signal.removeEventListener('abort', abortAll)
    term.showCursor()
  }
}
