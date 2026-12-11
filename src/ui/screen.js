// @ts-check
/**
 * Interactive screen loop: render → key → update, with resize redraw and
 * guaranteed cursor restore. Non-interactive contexts print one static frame.
 */

/**
 * @param {import('../cli/context.js').Ctx} ctx
 * @param {{
 *   render: (o: { final: boolean }) => string[],
 *   onKey: (a: import('./keymap.js').KeyAction) => Promise<'exit' | void> | 'exit' | void,
 *   onEnter?: () => Promise<void>,
 * }} o
 */
export async function screenLoop(ctx, { render, onKey, onEnter }) {
  if (!ctx.caps.interactive) {
    for (const l of render({ final: true })) ctx.out(l)
    return
  }
  const { term } = ctx
  term.hideCursor()
  const off = term.onResize(() => {
    term.clear()
    term.frame(render({ final: false }))
  })
  try {
    term.frame(render({ final: false }))
    if (onEnter) await onEnter()
    for (;;) {
      term.frame(render({ final: false }))
      const a = await ctx.keys.next(ctx.signal)
      if (ctx.signal.aborted) break
      if ((await onKey(a)) === 'exit') break
    }
    term.frame(render({ final: true }))
    term.commit()
  } finally {
    off()
    term.showCursor()
  }
}

/**
 * Visible window of `count` rows around `sel` within `max` rows.
 * @param {number} count @param {number} sel @param {number} max
 */
export function windowRange(count, sel, max) {
  if (count <= max) return { start: 0, end: count }
  const start = Math.max(0, Math.min(count - max, sel - Math.floor(max / 2)))
  return { start, end: start + max }
}
