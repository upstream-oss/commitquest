// @ts-check
import { withLoading } from '../ui/loading.js'
import { presentSheet } from '../screens/sheet.js'

/** `commitquest profile` (alias `sheet`). @param {import('../cli/context.js').Ctx} ctx */
export async function run(ctx) {
  const character = await withLoading(ctx, 'Loading character…', () => ctx.core.character.get())
  if (ctx.caps.json) return ctx.json(character)
  await presentSheet(ctx, character, { live: Boolean(ctx.fromMenu) })
}
