// @ts-check
import { runOnboarding } from '../screens/onboarding.js'

/** `commitquest init`: run first-time setup again. @param {import('../cli/context.js').Ctx} ctx */
export async function run(ctx) {
  if (ctx.caps.json) {
    const st = await ctx.core.auth.status()
    return ctx.json({ onboarded: (await ctx.core.config.get('onboarded')) === true, authenticated: st.authenticated })
  }
  await runOnboarding(ctx, { force: true })
}
