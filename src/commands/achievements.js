// @ts-check
import { withLoading } from '../ui/loading.js'
import { renderAchievements } from '../screens/achievements.js'
import { screenLoop } from '../ui/screen.js'

/** `commitquest achievements` @param {import('../cli/context.js').Ctx} ctx */
export async function run(ctx) {
  const list = await withLoading(ctx, 'Loading achievements…', () => ctx.core.achievements.list())
  if (ctx.caps.json) return ctx.json(list)
  let scroll = 0
  await screenLoop(ctx, {
    render: ({ final }) => renderAchievements(ctx.ui(), list, { scroll, interactive: !final && ctx.caps.interactive }),
    onKey: (a) => {
      if (a.type === 'back' || a.type === 'select') return 'exit'
      if (a.type === 'up') scroll = Math.max(0, scroll - 1)
      if (a.type === 'down') scroll = Math.min(list.length + 3, scroll + 1)
    },
  })
}
