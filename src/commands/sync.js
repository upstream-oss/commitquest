// @ts-check
import { presentSync } from '../screens/sync.js'

/** `commitquest sync [--user <login>]` @param {import('../cli/context.js').Ctx} ctx @param {string[]} _a @param {{ user?: string }} opts */
export async function run(ctx, _a, opts) {
  const summary = await presentSync(ctx, { user: opts.user })
  if (ctx.caps.json) ctx.json(summary)
}
