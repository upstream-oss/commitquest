// @ts-check
/**
 * Builds the per-run context: capabilities (flags > env > config), theme,
 * glyphs, terminal, clock, core, key reader. Commands receive only this.
 */
import { createCore } from '../core.js'
import { createSoundStore } from '../platform/sound-cache.js'
import { createSound, silent } from '../ui/sound.js'
import { realClock } from '../ui/clock.js'
import { createGlyphs, detectAscii } from '../ui/glyphs.js'
import { createKeyReader, nullKeyReader } from '../ui/keymap.js'
import { createUI } from '../ui/kit.js'
import { createTerminal } from '../ui/terminal.js'
import { createTheme, detectColorLevel } from '../ui/theme.js'
import { redactString } from './redact.js'

/**
 * @typedef {{
 *   json: boolean, debug: boolean, isTTY: boolean, interactive: boolean,
 *   animation: boolean, ascii: boolean, colorLevel: import('../ui/theme.js').ColorLevel,
 * }} Caps
 */

/**
 * @typedef {{
 *   env: Record<string, string|undefined>,
 *   caps: Caps,
 *   core: import('../core-contract.js').Core,
 *   term: import('../ui/terminal.js').Terminal,
 *   clock: import('../ui/clock.js').Clock,
 *   sound: { enabled: boolean, play(name: import('../ui/sound.js').SoundName): void },
 *   keys: import('../ui/keymap.js').KeyReader,
 *   signal: AbortSignal,
 *   ui: () => import('../ui/kit.js').UI,
 *   out: (line?: string) => void,
 *   err: (line?: string) => void,
 *   json: (data: unknown) => void,
 *   redact: (s: string) => string,
 *   jsonResult?: unknown,
 *   fromMenu?: boolean,
 *   applySettings: (s: { animation?: boolean, ascii?: boolean, color?: boolean, sound?: boolean }) => void,
 * }} Ctx
 */

/**
 * @typedef {{
 *   stdout?: any, stderr?: any, stdin?: any,
 *   env?: Record<string, string|undefined>,
 *   isTTY?: boolean, stdinIsTTY?: boolean,
 *   clock?: import('../ui/clock.js').Clock,
 *   core?: import('../core-contract.js').Core,
 *   sound?: { enabled: boolean, play(name: import('../ui/sound.js').SoundName): void },
 *   keyInput?: any,
 *   signal?: AbortSignal,
 *   platform?: string,
 *   hooks?: boolean,
 * }} Deps
 */

const envOn = (env, k) => {
  const v = env[k]
  return v !== undefined && v !== '' && v !== '0' && v.toLowerCase() !== 'false'
}

/**
 * @param {{ json?: boolean, debug?: boolean, color?: boolean, ascii?: boolean, animation?: boolean, sound?: boolean }} flags
 * @param {Deps} deps
 * @returns {Promise<Ctx>}
 */
export async function createContext(flags, deps = {}) {
  const env = deps.env ?? process.env
  const stdout = deps.stdout ?? process.stdout
  const stderr = deps.stderr ?? process.stderr
  const stdin = deps.stdin ?? process.stdin
  const isTTY = deps.isTTY ?? Boolean(stdout.isTTY)
  const stdinIsTTY = deps.stdinIsTTY ?? Boolean(stdin?.isTTY)
  const clock = deps.clock ?? realClock({ speed: env.CQ_SPEED ? Number(env.CQ_SPEED) || 1 : 1 })
  const core = deps.core ?? createCore({ env, clock })

  // Persisted user settings (lowest precedence).
  /** @type {{ animation?: unknown, ascii?: unknown, color?: unknown }} */
  let cfg = {}
  try {
    cfg = {
      animation: await core.config.get('animation'),
      ascii: await core.config.get('ascii'),
      color: await core.config.get('color'),
    }
  } catch {
    /* config unavailable: defaults */
  }

  const json = Boolean(flags.json)
  const ci = envOn(env, 'CI')
  const dumb = env.TERM === 'dumb'
  const interactive = isTTY && (stdinIsTTY || Boolean(deps.keyInput)) && !json && !ci && !dumb
  const noColor = flags.color === false || (cfg.color === false && env.FORCE_COLOR === undefined)
  const colorLevel = json ? 0 : detectColorLevel({ isTTY, env, noColor, platform: deps.platform })
  const ascii = detectAscii({ ascii: Boolean(flags.ascii) || cfg.ascii === true, env, platform: deps.platform })
  let soundOn = true
  try {
    soundOn = (await core.config.get('sound')) !== false
  } catch {
    /* default on */
  }
  // Tests inject key input; they never make noise unless they inject a sound too.
  const sound =
    deps.sound ??
    (interactive && !deps.keyInput && soundOn && flags.sound !== false && !envOn(env, 'CQ_NO_SOUND')
      ? createSound({ enabled: true, store: createSoundStore(), platform: deps.platform })
      : silent)
  const animation = interactive && flags.animation !== false && cfg.animation !== false && !envOn(env, 'NO_ANIMATION')

  const term = createTerminal({ stdout, isTTY: isTTY && !json && !dumb, env, hooks: deps.hooks ?? true })
  let theme = createTheme({ level: colorLevel })
  let glyphs = createGlyphs(ascii)
  const redact = (s) => redactString(s, env)

  const controller = new AbortController()
  deps.signal?.addEventListener('abort', () => controller.abort(), { once: true })

  /** @type {Ctx} */
  const ctx = {
    env,
    caps: { json, debug: Boolean(flags.debug), isTTY, interactive, animation, ascii, colorLevel },
    core,
    term,
    clock,
    sound,
    keys: nullKeyReader(),
    signal: controller.signal,
    ui: () => createUI({ theme, glyphs, ascii: ctx.caps.ascii, cols: term.cols(), rows: term.rows() }),
    out: (line = '') => void stdout.write(`${line}\n`),
    err: (line = '') => void stderr.write(`${line}\n`),
    json: (data) => {
      ctx.jsonResult = data
    },
    redact,
    applySettings: (st) => {
      if (st.sound !== undefined && interactive && !deps.keyInput) {
        ctx.sound =
          st.sound && flags.sound !== false && !envOn(env, 'CQ_NO_SOUND')
            ? createSound({ enabled: true, store: createSoundStore(), platform: deps.platform })
            : silent
      }
      if (st.animation !== undefined) ctx.caps.animation = interactive && st.animation && !envOn(env, 'NO_ANIMATION')
      if (st.ascii !== undefined) {
        ctx.caps.ascii = detectAscii({ ascii: st.ascii || Boolean(flags.ascii), env, platform: deps.platform })
        glyphs = createGlyphs(ctx.caps.ascii)
      }
      if (st.color !== undefined && !json) {
        ctx.caps.colorLevel = detectColorLevel({
          isTTY,
          env,
          noColor: flags.color === false || !st.color,
          platform: deps.platform,
        })
        theme = createTheme({ level: ctx.caps.colorLevel })
      }
    },
  }

  if (interactive) {
    const input = deps.keyInput ?? stdin
    ctx.keys = createKeyReader({
      input,
      raw: !deps.keyInput,
      onInterrupt: () => controller.abort(),
    })
  }
  return ctx
}

/** Release terminal state. @param {Ctx} ctx */
export function disposeContext(ctx) {
  ctx.keys.close()
  ctx.term.restore()
}
