// @ts-check

/** `commitquest logout` @param {import('../cli/context.js').Ctx} ctx */
export async function run(ctx) {
  await ctx.core.auth.logout()
  if (ctx.caps.json) return ctx.json({ signedOut: true })
  const ui = ctx.ui()
  ctx.out(
    `${ui.theme.success(ui.glyphs.ok)} ${ui.theme.text('Signed out.')} ${ui.theme.muted('Run `commitquest login` to sign back in.')}`,
  )
}
