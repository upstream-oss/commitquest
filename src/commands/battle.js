// @ts-check
import { CoreError } from '../core-contract.js'
import { withLoading } from '../ui/loading.js'
import { presentBattle } from '../screens/battle.js'

/** `commitquest battle [id]` @param {import('../cli/context.js').Ctx} ctx @param {string[]} args */
export async function run(ctx, args = [], _opts = {}) {
  const [id] = args
  const pending = await withLoading(ctx, 'Scouting for bosses…', () => ctx.core.battles.pending())
  const boss = id ? pending.find((b) => b.id === id) : pending[0]
  if (!boss) {
    if (id) throw new CoreError('NOT_FOUND', `No pending boss with id "${id}".`)
    if (ctx.caps.json) return ctx.json({ pending: [], result: null })
    const ui = ctx.ui()
    ctx.out(`${ui.theme.muted(`${ui.glyphs.swords} No boss to fight right now.`)}`)
    ctx.out(ui.theme.muted(`  ${ui.glyphs.arrow} Merge a pull request to summon one, then run \`commitquest sync\`.`))
    return
  }
  const result = await withLoading(ctx, 'Entering the arena…', () => ctx.core.battles.fight(boss.id))
  if (ctx.caps.json) return ctx.json({ boss, result })
  await presentBattle(ctx, boss, result, { speed: Number(ctx.env.CQ_BATTLE_SPEED) || 1 })
}
