// @ts-check
import { loadDashboard, renderDashboard, runDashboard } from '../screens/dashboard.js'
import { isCoreError } from '../core-contract.js'
import { box, screenHints } from '../ui/kit.js'
import { withLoading } from '../ui/loading.js'

const SCREENS = {
  character: () => import('./profile.js'),
  activity: () => import('./watch.js'),
  battle: () => import('./battle.js'),
  inventory: () => import('./inventory.js'),
  quests: () => import('./quests.js'),
  achievements: () => import('./achievements.js'),
  sync: () => import('./sync.js'),
  settings: () => import('./config.js'),
}

/** Screens that finish on their own: wait for a key before returning. */
const ONE_SHOT = new Set(['sync', 'battle'])

/** `commitquest` (no args). @param {import('../cli/context.js').Ctx} ctx */
export async function run(ctx) {
  if (ctx.caps.interactive && (await ctx.core.config.get('onboarded')) !== true) {
    const { runOnboarding } = await import('../screens/onboarding.js')
    const done = await runOnboarding(ctx)
    if (!done || ctx.signal.aborted) return
  }
  let data
  try {
    data = await withLoading(ctx, 'Loading your adventure…', () => loadDashboard(ctx))
  } catch (e) {
    // Signed out (distinct from a brand-new account): offer to sign in right here.
    if (!ctx.caps.interactive || !isCoreError(e) || e.code !== 'AUTH_REQUIRED') throw e
    if (!(await signedOut(ctx))) return
    data = await withLoading(ctx, 'Loading your adventure…', () => loadDashboard(ctx))
  }
  if (ctx.caps.json)
    return ctx.json({
      character: data.character,
      activity: data.activity,
      pendingBosses: data.bosses,
      activeQuests: data.quests,
    })
  if (!ctx.caps.interactive) {
    for (const l of renderDashboard(ctx.ui(), data, { interactive: false })) ctx.out(l)
    return
  }
  ctx.fromMenu = true
  await runDashboard(ctx, data, {
    reload: () => loadDashboard(ctx),
    open: async (id) => {
      const mod = await SCREENS[id]()
      await mod.run(ctx, [], {})
      if (ONE_SHOT.has(id) && !ctx.signal.aborted) {
        ctx.out('')
        ctx.out(ctx.ui().theme.muted('  Press any key to return to the dashboard'))
        await ctx.keys.next(ctx.signal)
      }
    },
  })
}

/** Signed-out card; Enter signs in. @param {import('../cli/context.js').Ctx} ctx @returns {Promise<boolean>} */
async function signedOut(ctx) {
  const ui = ctx.ui()
  const { theme: t } = ui
  ctx.term.frame([
    ...box(
      ui,
      [
        { text: t.bold(t.reward('You’re signed out')), align: 'center' },
        '',
        ' ' + t.text('Your character is safe. Sign in to keep'),
        ' ' + t.text('earning XP from your GitHub activity.'),
      ],
      { inner: 44, border: t.brand },
    ),
    '',
    screenHints(ui, ['Enter sign in', 'q quit']),
  ])
  ctx.term.commit()
  for (;;) {
    const a = await ctx.keys.next(ctx.signal)
    if (ctx.signal.aborted || a.type === 'back') return false
    if (a.type === 'select') break
  }
  const { presentLogin } = await import('../screens/login.js')
  ctx.out('')
  await presentLogin(ctx)
  return true
}
