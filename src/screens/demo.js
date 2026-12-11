// @ts-check
/**
 * Showcase (spec §3.12): the full storyline against a fresh mock core at
 * ~40 s pacing; `--fast` halves delays. Scenes are separated by a one-frame
 * purple flash (skipped without color).
 *
 *  0–6 s   prompt types `commitquest`, logo reveal, tagline
 *  6–13 s  sync, one step per ~1 s
 * 13–23 s  `commitquest profile`: sheet line by line (150 ms/line), XP fill
 * 23–32 s  `commitquest watch`: five events, one per ~1.45 s
 * 32–38 s  battle: -120, -140 crit, -160 final, victory, level up, item
 * 38–41 s  logo + CODE. COMMIT. LEVEL UP.
 */
import { center } from '../ui/kit.js'
import { renderLogo } from '../ui/logo.js'
import { PALETTE } from '../ui/theme.js'
import { presentWatch } from './activity.js'
import { presentBattle } from './battle.js'
import { presentLogo } from './launch.js'
import { presentSheet } from './sheet.js'
import { presentSync } from './sync.js'

export const PROMPT_USER = 'developer123@dev'
export const PROMPT_DIR = '~/projects'
export const OUTRO = 'CODE. COMMIT. LEVEL UP.'
export const FOOTNOTE = 'Illustrative demo · mock GitHub data'

/** @param {import('../ui/kit.js').UI} ui @param {string} typed @param {boolean} [caret] */
export function promptLine(ui, typed, caret = false) {
  const { theme: t, glyphs: g } = ui
  return `${t.success(PROMPT_USER)} ${t.info(PROMPT_DIR)} ${t.brand(g.prompt)} ${t.text(typed)}${caret ? t.muted(ui.ascii ? '_' : '█') : ''}`
}

/** "CODE." → "C O D E ." with wider gaps between words. @param {string} s */
export const spaced = (s) =>
  s
    .split(' ')
    .map((w) => [...w].join(' '))
    .join('   ')

/** @param {import('../ui/kit.js').UI} ui */
export function renderOutro(ui) {
  const t = ui.theme
  const line = ui.cols >= spaced(OUTRO).length + 2 ? spaced(OUTRO) : OUTRO
  return [
    ...renderLogo(ui, { tagline: '' }),
    '',
    center(t.bold(t.reward(line)), ui.cols).trimEnd(),
    '',
    center(t.muted(FOOTNOTE), ui.cols).trimEnd(),
  ]
}

/**
 * @param {import('../cli/context.js').Ctx} ctx  context whose core is the demo mock
 * @param {{ speed?: number }} [o]
 */
export async function runDemo(ctx, { speed = 1 } = {}) {
  const { term, clock } = ctx
  const animated = ctx.caps.animation
  const ms = (n) => n / speed
  const sleep = (n) => (animated && !ctx.signal.aborted ? clock.sleep(ms(n), ctx.signal) : Promise.resolve())
  const ui = () => ctx.ui()

  const flash = async () => {
    if (!animated) return ctx.out('')
    if (ui().theme.level > 0) {
      const u = ui()
      term.clear()
      term.frame(
        Array.from({ length: Math.max(1, u.rows - 1) }, () => u.theme.fgbg(null, PALETTE.brand, ' '.repeat(u.cols))),
      )
      await clock.sleep(ms(70), ctx.signal)
    }
    term.clear()
  }
  /** Type a command at the shell prompt (~90 ms/char), then "Enter". @param {string} cmd */
  const type = async (cmd) => {
    if (!animated) return ctx.out(promptLine(ui(), cmd))
    term.hideCursor()
    for (let n = 0; n <= cmd.length && !ctx.signal.aborted; n += 1) {
      term.frame([promptLine(ui(), cmd.slice(0, n), true)])
      await clock.sleep(ms(90), ctx.signal)
    }
    await sleep(250)
    term.frame([promptLine(ui(), cmd)])
    term.commit()
  }
  const t0 = clock.now()
  /** --debug: scene start times on stderr (pacing check). @param {string} name */
  const mark = (name) => ctx.caps.debug && ctx.err(`[demo] ${((clock.now() - t0) / 1000).toFixed(1)}s ${name}`)
  const stop = () => ctx.signal.aborted

  // Scene 1 — launch.
  mark('launch')
  term.clear()
  await type('commitquest')
  if (stop()) return
  ctx.out('')
  await presentLogo(ctx, { rowMs: ms(260), charMs: ms(45) })
  term.commit()
  await sleep(700)

  // Scene 2 — sync.
  mark('sync')
  if (stop()) return
  await flash()
  await type('commitquest sync')
  ctx.out('')
  await presentSync(ctx, { user: 'developer123', summary: false })
  await sleep(300)

  // Scene 3 — profile.
  mark('profile')
  if (stop()) return
  await flash()
  await type('commitquest profile')
  ctx.out('')
  const character = await ctx.core.character.get()
  await presentSheet(ctx, character, { lineByLine: animated ? ms(150) : 0, idleMs: ms(1600) })
  await sleep(500)

  // Scene 4 — watch.
  mark('watch')
  if (stop()) return
  await flash()
  await type('commitquest watch')
  ctx.out('')
  const events = await ctx.core.activity.recent({ limit: 5 })
  await presentWatch(ctx, { character, events, wait: false, speed })
  await sleep(200)

  // Scene 5 — battle.
  mark('battle')
  if (stop()) return
  await flash()
  await type('commitquest battle')
  ctx.out('')
  const [boss] = await ctx.core.battles.pending()
  if (boss) {
    const result = await ctx.core.battles.fight(boss.id)
    await presentBattle(ctx, boss, result, { speed: speed * 1.8 })
  }
  await sleep(500)

  // Scene 6 — outro.
  mark('outro')
  if (stop()) return
  await flash()
  term.frame(renderOutro(ui()))
  term.commit()
  await sleep(2400)
  mark('end')
  term.showCursor()
}
