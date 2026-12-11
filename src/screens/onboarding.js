// @ts-check
/**
 * First-run onboarding (spec §3.11): logo + tagline → XP rules → sign-in →
 * first sync → animated character reveal. `s` skips the intro, progress is
 * saved per step (resumable), and the flag is stored via core.config.
 */
import { box, screenHints } from '../ui/kit.js'
import { presentLogo } from './launch.js'
import { presentLogin } from './login.js'
import { presentSheet } from './sheet.js'
import { presentSync } from './sync.js'

export const STEPS = /** @type {const} */ (['welcome', 'rules', 'login', 'sync', 'reveal'])

/** @param {import('../ui/kit.js').UI} ui */
export function renderRules(ui) {
  const { theme: t, glyphs: g } = ui
  const rule = (label, reward) => ` ${t.success(g.dot)} ${t.text(label.padEnd(15))} ${t.muted(g.arrow)} ${reward}`
  return [
    ...box(
      ui,
      [
        { text: t.bold(t.brand('How you level up')), align: 'center' },
        { divider: true },
        '',
        rule('Commit pushed', t.success('+10 XP')),
        rule('PR merged', t.brand(`${g.swords} Boss battle`)),
        rule('PR review', t.success('+25 XP')),
        rule('Issue closed', t.reward(`${g.ok} Quest completed`)),
        rule('7-day streak', t.reward(`${g.bolt} XP multiplier (+50%)`)),
        '',
        ` ${t.muted('Your real GitHub work is the game. No grinding.')}`,
      ],
      { inner: Math.min(52, Math.max(36, ui.cols - 4)), border: t.brand },
    ),
  ]
}

/** @param {import('../ui/kit.js').UI} ui */
const introHints = (ui) => screenHints(ui, ['Enter continue', 's skip intro', 'q quit'])

/**
 * @param {import('../cli/context.js').Ctx} ctx
 * @param {{ force?: boolean }} [o] force: run even if already onboarded (init)
 * @returns {Promise<boolean>} true when complete
 */
export async function runOnboarding(ctx, { force = false } = {}) {
  const cfg = ctx.core.config
  if (!force && (await cfg.get('onboarded')) === true) return true
  const saved = /** @type {string | undefined} */ (await cfg.get('onboardingStep'))
  let i = Math.max(0, STEPS.indexOf(/** @type {any} */ (saved)))
  if (force) i = 0
  const resumed = i > 0
  const { term } = ctx
  const interactive = ctx.caps.interactive
  /** Wait for continue/skip/quit on intro screens. */
  const choose = async () => {
    if (!interactive) return 'next'
    for (;;) {
      const a = await ctx.keys.next(ctx.signal)
      if (ctx.signal.aborted || a.type === 'back') return 'quit'
      if (a.type === 'skip') return 'skip'
      if (a.type === 'select') return 'next'
    }
  }

  term.clear()
  if (resumed && interactive) {
    const ui = ctx.ui()
    ctx.out(ui.theme.muted(`${ui.glyphs.sparkle} Welcome back — picking up where you left off.`))
    ctx.out('')
  }
  while (i < STEPS.length) {
    if (ctx.signal.aborted) return false
    const step = STEPS[i]
    await cfg.set('onboardingStep', step)
    if (step === 'welcome') {
      const cutBy = await presentLogo(ctx, { extra: interactive ? ['', introHints(ctx.ui())] : [] })
      term.commit()
      const c = cutBy?.type === 'skip' ? 'skip' : cutBy?.type === 'back' ? 'quit' : await choose()
      if (c === 'quit') return false
      i = c === 'skip' ? STEPS.indexOf('login') : i + 1
      continue
    }
    if (step === 'rules') {
      term.clear()
      ctx.out('')
      for (const l of [...renderRules(ctx.ui()), '', ...(interactive ? [introHints(ctx.ui())] : [])]) ctx.out(l)
      const c = await choose()
      if (c === 'quit') return false
      i += 1
      continue
    }
    if (step === 'login') {
      term.clear()
      const st = await ctx.core.auth.status()
      if (!st.authenticated) await presentLogin(ctx)
      i += 1
      continue
    }
    if (step === 'sync') {
      ctx.out('')
      await presentSync(ctx, { summary: false })
      i += 1
      continue
    }
    if (step === 'reveal') {
      const character = await ctx.core.character.get()
      term.clear()
      const ui = ctx.ui()
      ctx.out('')
      ctx.out(`${ui.theme.bold(ui.theme.reward(`${ui.glyphs.star} Your character awakens…`))}`)
      ctx.out('')
      await presentSheet(ctx, character, { lineByLine: ctx.caps.animation ? 60 : 0 })
      if (ctx.signal.aborted) return false
      await cfg.set('onboarded', true)
      await cfg.set('onboardingStep', undefined)
      ctx.out('')
      ctx.out(
        `${ui.theme.success(ui.glyphs.ok)} ${ui.theme.text('You’re all set!')} ${ui.theme.muted(interactive ? 'Press Enter to open your dashboard.' : 'Run `commitquest` to open your dashboard.')}`,
      )
      if (interactive) await ctx.keys.next(ctx.signal)
      i += 1
    }
  }
  return !ctx.signal.aborted
}
