// @ts-check
import { CliError } from '../ui/errors.js'
import { withLoading } from '../ui/loading.js'
import { presentQuests } from '../screens/quests.js'

/** `commitquest quests [--status active|done]` @param {import('../cli/context.js').Ctx} ctx @param {string[]} _a @param {{ status?: string }} opts */
export async function run(ctx, _a, opts = {}) {
  const status = opts.status
  if (status !== undefined && status !== 'active' && status !== 'done') {
    throw new CliError('USAGE', `Unknown status '${status}'. Use 'active' or 'done'.`, {
      hint: 'Example: `commitquest quests --status done`',
    })
  }
  const quests = await withLoading(ctx, 'Loading quests…', () => ctx.core.quests.list(status ? { status } : {}))
  if (ctx.caps.json) return ctx.json(quests)
  await presentQuests(ctx, quests, { tab: status === 'done' ? 'done' : 'active' })
}
