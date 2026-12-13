// @ts-check
import { withLoading } from '../ui/loading.js'
import { presentDuel } from '../screens/duel.js'

/**
 * `commitquest duel <opponent> [challenger]`: fight another GitHub user on public activity.
 * @param {import('../cli/context.js').Ctx} ctx @param {string[]} args @param {{ days?: string }} opts
 */
export async function run(ctx, args = [], opts = {}) {
  const [opponent, challenger] = args
  const days = opts.days === undefined ? undefined : Number(opts.days)
  const result = await withLoading(ctx, 'Gathering both players’ public activity…', () =>
    ctx.core.duel.run({ opponent, challenger, windowDays: days }),
  )
  if (ctx.caps.json) return ctx.json(result)
  // The challenger is the first fighter listed under their own name; the engine keeps the order it was given.
  const me = challenger ?? result.challenger ?? result.fighters[0].login
  await presentDuel(ctx, result, me)
}
