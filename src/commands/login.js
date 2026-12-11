// @ts-check
import { presentLogin } from '../screens/login.js'

/** `commitquest login` @param {import('../cli/context.js').Ctx} ctx */
export async function run(ctx) {
  const st = await ctx.core.auth.status()
  if (st.authenticated) {
    if (ctx.caps.json) return ctx.json({ login: st.login, alreadySignedIn: true })
    const ui = ctx.ui()
    ctx.out(
      `${ui.theme.success(ui.glyphs.ok)} ${ui.theme.text(`Already signed in as ${st.login}.`)} ${ui.theme.muted('Run `commitquest logout` to switch accounts.')}`,
    )
    return
  }
  const profile = await presentLogin(ctx)
  if (ctx.caps.json) ctx.json({ login: profile.login, alreadySignedIn: false })
}
