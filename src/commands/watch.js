// @ts-check
import { withLoading } from '../ui/loading.js'
import { presentWatch } from '../screens/activity.js'

/** `commitquest watch [--live]` @param {import('../cli/context.js').Ctx} ctx @param {string[]} _a @param {{ live?: boolean }} opts */
export async function run(ctx, _a, opts = {}) {
  const [character, events] = await withLoading(ctx, 'Loading activity…', () =>
    Promise.all([ctx.core.character.get(), ctx.core.activity.recent({ limit: 20 })]),
  )
  if (ctx.caps.json) return ctx.json({ events })
  const result = await presentWatch(ctx, { character, events, live: Boolean(opts.live) })
  if (result === 'fight' && !ctx.signal.aborted) {
    const [boss] = await ctx.core.battles.pending()
    if (boss) {
      ctx.term.clear()
      const battle = await import('./battle.js')
      await battle.run(ctx, [boss.id], {})
    }
  }
}
