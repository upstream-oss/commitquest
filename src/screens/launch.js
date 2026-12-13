// @ts-check
/**
 * Launch / logo (spec §3.1): rows reveal top-to-bottom every ~260 ms, then
 * the gold tagline types out at ~45 ms/char. Any key finishes instantly.
 */
import { renderLogo, TAGLINE } from '../ui/logo.js'

export const ROW_MS = 260
export const CHAR_MS = 45

/**
 * @param {import('../cli/context.js').Ctx} ctx
 * @param {{ tagline?: string, extra?: string[], rowMs?: number, charMs?: number }} [o]
 * @returns {Promise<import('../ui/keymap.js').KeyAction | null>} the key that cut the animation short, if any
 */
export async function presentLogo(ctx, { tagline = TAGLINE, extra = [], rowMs = ROW_MS, charMs = CHAR_MS } = {}) {
  const { term, clock } = ctx
  if (!ctx.caps.animation) {
    for (const l of [...renderLogo(ctx.ui(), { tagline }), ...extra]) ctx.out(l)
    return null
  }
  const cut = new AbortController()
  /** @type {import('../ui/keymap.js').KeyAction | null} */
  let key = null
  const unsub = ctx.keys.onAny((a) => {
    if (a.type === 'interrupt') return
    key = a
    cut.abort()
  })
  const onAbort = () => cut.abort()
  ctx.signal.addEventListener('abort', onAbort, { once: true })
  term.hideCursor()
  ctx.sound.play('boot')
  try {
    for (let r = 1; r <= 5 && !cut.signal.aborted; r += 1) {
      term.frame(renderLogo(ctx.ui(), { revealedRows: r, tagline, typed: 0 }))
      await clock.sleep(rowMs, cut.signal)
    }
    for (let n = 1; n <= tagline.length && !cut.signal.aborted; n += 1) {
      term.frame(renderLogo(ctx.ui(), { tagline, typed: n }))
      await clock.sleep(charMs, cut.signal)
    }
    term.frame([...renderLogo(ctx.ui(), { tagline }), ...extra])
    return key
  } finally {
    unsub()
    ctx.signal.removeEventListener('abort', onAbort)
  }
}
