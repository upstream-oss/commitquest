// @ts-check
import { withLoading } from '../ui/loading.js'
import { presentInventory } from '../screens/inventory.js'

/** `commitquest inventory` @param {import('../cli/context.js').Ctx} ctx */
export async function run(ctx) {
  if (ctx.caps.json) return ctx.json(await ctx.core.inventory.list())
  await withLoading(ctx, 'Opening your bag…', () => ctx.core.inventory.list())
  await presentInventory(ctx)
}
