// @ts-check
/**
 * Device-code sign-in (spec §3.11): code + URL in a box, spinner
 * "Waiting for authorization…", copy hint. Piped: plain lines.
 */
import { box } from '../ui/kit.js'
import { spinnerFrame } from '../ui/motion.js'

/** @param {import('../ui/kit.js').UI} ui @param {{ code: string, url: string }} d */
export function renderDeviceCode(ui, d) {
  const { theme: t, glyphs: g } = ui
  const inner = Math.min(46, Math.max(30, ui.cols - 4))
  return box(
    ui,
    [
      { text: t.bold(t.text('Sign in with GitHub')), align: 'center' },
      { divider: true },
      '',
      ` ${t.muted('1. Open')}  ${t.info(d.url)}`,
      ` ${t.muted('2. Enter')} ${t.bold(t.reward(d.code))}`,
      '',
      ` ${t.muted(`${g.sparkle} Tip: select the code to copy it`)}`,
    ],
    { inner, border: t.brand },
  )
}

/**
 * @param {import('../cli/context.js').Ctx} ctx
 * @returns {Promise<import('../core-contract.js').Profile>}
 */
export async function presentLogin(ctx) {
  const { term, clock } = ctx
  /** @type {{ code: string, url: string } | null} */
  let device = null
  const animated = ctx.caps.animation
  const say = (l) => (ctx.caps.json ? ctx.err(l) : ctx.out(l))
  const start = clock.now()
  const draw = () => {
    const ui = ctx.ui()
    const lines = device ? renderDeviceCode(ui, device) : []
    lines.push(
      '',
      `${ui.theme.brand(spinnerFrame(ui, clock.now() - start))} ${ui.theme.muted('Waiting for authorization…')}`,
    )
    term.frame(lines)
  }
  let ticker = null
  const promise = ctx.core.auth.login({
    onDeviceCode: (d) => {
      device = d
      if (animated) return
      const ui = ctx.ui()
      if (ctx.caps.json) {
        say(`Open ${d.url} and enter code ${d.code}`)
        return
      }
      for (const l of renderDeviceCode(ui, d)) say(l)
      say('')
      say(ui.theme.muted('Waiting for authorization…'))
    },
  })
  if (animated) {
    term.hideCursor()
    draw()
    ticker = setInterval(draw, 80)
  }
  try {
    const profile = await promise
    if (animated) {
      if (ticker) clearInterval(ticker)
      ticker = null
      const ui = ctx.ui()
      term.frame([
        ...(device ? renderDeviceCode(ui, device) : []),
        '',
        `${ui.theme.success(ui.glyphs.ok)} ${ui.theme.text(`Signed in as ${profile.login}`)}`,
      ])
      term.commit()
    } else if (!ctx.caps.json) {
      const ui = ctx.ui()
      ctx.out(`${ui.theme.success(ui.glyphs.ok)} ${ui.theme.text(`Signed in as ${profile.login}`)}`)
    }
    return profile
  } finally {
    if (ticker) clearInterval(ticker)
    if (animated) term.showCursor()
  }
}
