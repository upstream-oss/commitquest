// @ts-check
/**
 * `commitquest config [key] [value]` — view or change settings.
 * From the dashboard (Settings) it is an interactive toggle list that
 * applies immediately.
 */
import { CliError } from '../ui/errors.js'
import { padEnd, screenHints, truncate } from '../ui/kit.js'
import { screenLoop } from '../ui/screen.js'

export const SETTINGS = Object.freeze([
  { key: 'animation', label: 'Animations', desc: 'Spinners, reveals and battle effects', def: true },
  { key: 'color', label: 'Colors', desc: 'Truecolor/256/16-color output', def: true },
  { key: 'sound', label: 'Sound effects', desc: '8-bit effects in interactive terminals', def: true },
  { key: 'ascii', label: 'ASCII mode', desc: 'Plain ASCII glyphs (no box drawing)', def: false },
  { key: 'onboarded', label: 'Onboarding done', desc: 'Set to false to see the intro again', def: false },
])
const KEYS = SETTINGS.map((s) => s.key)

/** @param {string} v */
export function parseBool(v) {
  const s = v.toLowerCase()
  if (['true', 'on', 'yes', '1'].includes(s)) return true
  if (['false', 'off', 'no', '0'].includes(s)) return false
  return null
}

/** @param {string} key */
function checkKey(key) {
  if (KEYS.includes(key)) return
  let best = null
  for (const k of KEYS) if (k.startsWith(key.slice(0, 2))) best = k
  throw new CliError('USAGE', `Unknown setting '${key}'.${best ? ` Did you mean '${best}'?` : ''}`, {
    title: 'Unknown setting',
    hint: `Settings: ${KEYS.join(', ')}.`,
  })
}

/** @param {import('../cli/context.js').Ctx} ctx */
async function readAll(ctx) {
  /** @type {Record<string, boolean>} */
  const out = {}
  for (const s of SETTINGS) {
    const v = await ctx.core.config.get(s.key)
    out[s.key] = typeof v === 'boolean' ? v : s.def
  }
  return out
}

/**
 * @param {import('../ui/kit.js').UI} ui
 * @param {Record<string, boolean>} values
 * @param {{ sel?: number, interactive?: boolean, toast?: string }} [o]
 */
export function renderSettings(ui, values, { sel = -1, interactive = false, toast } = {}) {
  const { theme: t, glyphs: g } = ui
  const lines = [t.bold(t.brand('Settings')), '']
  SETTINGS.forEach((s, i) => {
    const on = values[s.key]
    const val = on ? t.success(padEnd('on', 4)) : t.muted(padEnd('off', 4))
    const ptr = interactive && i === sel ? t.brand(g.pointer) : ' '
    lines.push(
      truncate(
        `${ptr} ${t.text(padEnd(s.label, 17))} ${val} ${t.muted(`${s.key} ${g.bullet} ${s.desc}`)}`,
        ui.cols,
        g.ellipsis,
      ),
    )
  })
  if (toast) lines.push('', toast)
  lines.push(
    '',
    interactive
      ? screenHints(ui, [`${g.up}/${g.down} move`, 'Enter toggle', 'q back'])
      : t.muted('Change with `commitquest config <key> <true|false>`.'),
  )
  return lines
}

/** @param {import('../cli/context.js').Ctx} ctx @param {string[]} args */
export async function run(ctx, args = []) {
  const [key, value] = args
  if (key === undefined) {
    const values = await readAll(ctx)
    if (ctx.caps.json) return ctx.json(values)
    if (!ctx.fromMenu || !ctx.caps.interactive) {
      for (const l of renderSettings(ctx.ui(), values)) ctx.out(l)
      return
    }
    let sel = 0
    /** @type {string | undefined} */
    let toast
    await screenLoop(ctx, {
      render: ({ final }) => renderSettings(ctx.ui(), values, { sel, interactive: !final, toast }),
      onKey: async (a) => {
        toast = undefined
        if (a.type === 'back') return 'exit'
        if (a.type === 'up') sel = (sel - 1 + SETTINGS.length) % SETTINGS.length
        if (a.type === 'down' || a.type === 'tab') sel = (sel + 1) % SETTINGS.length
        if (a.type === 'select' && a.n === undefined) {
          const s = SETTINGS[sel]
          values[s.key] = !values[s.key]
          await ctx.core.config.set(s.key, values[s.key])
          ctx.applySettings({ [s.key]: values[s.key] })
          const ui = ctx.ui()
          toast = ui.theme.success(`${ui.glyphs.ok} ${s.label} ${values[s.key] ? 'on' : 'off'}`)
        }
      },
    })
    return
  }
  checkKey(key)
  if (value === undefined) {
    const v = (await readAll(ctx))[key]
    if (ctx.caps.json) return ctx.json({ [key]: v })
    ctx.out(String(v))
    return
  }
  const b = parseBool(value)
  if (b === null)
    throw new CliError('USAGE', `'${value}' is not a valid value for ${key}.`, {
      hint: `Use true or false, e.g. \`commitquest config ${key} false\`.`,
    })
  await ctx.core.config.set(key, b)
  if (ctx.caps.json) return ctx.json({ [key]: b })
  const ui = ctx.ui()
  ctx.out(`${ui.theme.success(ui.glyphs.ok)} ${ui.theme.text(`${key} = ${b}`)}`)
}
