// @ts-check
/**
 * Loading state (spec §3.10): spinner while a core call is in flight.
 * Static contexts (non-TTY, --no-animation, instant clock) show nothing.
 */
import { spinnerFrame } from './motion.js'

/**
 * @template T
 * @param {import('../cli/context.js').Ctx} ctx
 * @param {string} label  e.g. "Loading character…"
 * @param {Promise<T> | (() => Promise<T>)} work
 * @returns {Promise<T>}
 */
export async function withLoading(ctx, label, work) {
  const p = typeof work === 'function' ? work() : work
  if (!ctx.caps.animation || ctx.clock.instant) return p
  let done = false
  p.then(
    () => (done = true),
    () => (done = true),
  )
  const start = ctx.clock.now()
  ctx.term.hideCursor()
  // Small grace period: fast calls never flash a spinner.
  await Promise.race([p.catch(() => {}), ctx.clock.sleep(120)])
  // Once the spinner is visible, keys pressed at it are discarded so they don't
  // replay into the next screen (a `q` here would otherwise quit it on arrival).
  // Ctrl+C still cancels: it is handled by the key reader's onInterrupt.
  const release = done ? () => {} : ctx.keys.onAny(() => {})
  while (!done && !ctx.signal.aborted) {
    const ui = ctx.ui()
    ctx.term.frame([`${ui.theme.brand(spinnerFrame(ui, ctx.clock.now() - start))} ${ui.theme.muted(label)}`])
    await Promise.race([p.catch(() => {}), ctx.clock.sleep(80)])
  }
  release()
  ctx.term.erase()
  return p
}
