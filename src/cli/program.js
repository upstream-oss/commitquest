// @ts-check
/**
 * Program setup + routing (UX spec §5). Commands are thin modules in
 * src/commands, loaded lazily so `--version`/`--help` stay instant.
 * run() never calls process.exit; it returns the exit code.
 */
import { Command, Option } from 'commander'
import { APP_VERSION, SCHEMA_VERSION } from '../shared/version.js'
import { createGlyphs, detectAscii } from '../ui/glyphs.js'
import { createUI } from '../ui/kit.js'
import { createTheme, detectColorLevel } from '../ui/theme.js'
import { CliError, describeError, EXIT, renderError, toErrorDTO } from '../ui/errors.js'
import { createContext, disposeContext } from './context.js'
import { redactString, redactValue } from './redact.js'

/**
 * @typedef {{
 *   name: string, alias?: string, args?: string, summary: string,
 *   options?: [flags: string, desc: string][], examples: string[],
 *   load: () => Promise<{ run: (ctx: import('./context.js').Ctx, args: string[], opts: any) => Promise<void> }>,
 * }} CommandDef
 */

/** @type {CommandDef[]} */
export const COMMANDS = [
  {
    name: 'init',
    summary: 'First-time setup: sign in, first sync, meet your character',
    examples: ['commitquest init'],
    load: () => import('../commands/init.js'),
  },
  {
    name: 'login',
    summary: 'Sign in to GitHub (device code flow)',
    examples: ['commitquest login'],
    load: () => import('../commands/login.js'),
  },
  {
    name: 'logout',
    summary: 'Sign out and forget the stored session',
    examples: ['commitquest logout'],
    load: () => import('../commands/logout.js'),
  },
  {
    name: 'sync',
    summary: 'Fetch new GitHub activity and level up',
    options: [['--user <login>', 'GitHub username to sync (default: signed-in user)']],
    examples: ['commitquest sync', 'commitquest sync --user developer123', 'commitquest sync --json | jq .data'],
    load: () => import('../commands/sync.js'),
  },
  {
    name: 'profile',
    alias: 'sheet',
    summary: 'Show your character sheet',
    examples: ['commitquest profile', 'commitquest sheet --ascii'],
    load: () => import('../commands/profile.js'),
  },
  {
    name: 'watch',
    summary: 'Live activity feed: see contributions turn into rewards',
    options: [['--live', 'keep listening for new events instead of replaying recent ones']],
    examples: ['commitquest watch', 'commitquest watch --no-animation'],
    load: () => import('../commands/watch.js'),
  },
  {
    name: 'battle',
    args: '[id]',
    summary: 'Fight a pending boss spawned by a merged PR',
    examples: ['commitquest battle', 'commitquest battle boss-pr-128 --no-animation'],
    load: () => import('../commands/battle.js'),
  },
  {
    name: 'duel',
    args: '<opponent> [challenger]',
    summary: 'Duel another GitHub user on public activity (same inputs, same fight)',
    options: [['--days <n>', 'activity window in days, 1 to 90 (default 30)']],
    examples: ['commitquest duel torvalds', 'commitquest duel alice bob', 'commitquest duel alice --days 14 --json'],
    load: () => import('../commands/duel.js'),
  },
  {
    name: 'inventory',
    summary: 'Browse, equip and unequip items',
    examples: ['commitquest inventory', 'commitquest inventory --json'],
    load: () => import('../commands/inventory.js'),
  },
  {
    name: 'quests',
    summary: 'Active and completed quests',
    options: [['--status <status>', 'only "active" or "done" quests']],
    examples: ['commitquest quests', 'commitquest quests --status done'],
    load: () => import('../commands/quests.js'),
  },
  {
    name: 'achievements',
    summary: 'Unlocked, in-progress and locked achievements',
    examples: ['commitquest achievements'],
    load: () => import('../commands/achievements.js'),
  },
  {
    name: 'config',
    args: '[key] [value]',
    summary: 'View or change settings (animation, ascii, color, onboarded)',
    examples: ['commitquest config', 'commitquest config animation false', 'commitquest config ascii'],
    load: () => import('../commands/config.js'),
  },
  {
    name: 'demo',
    summary: 'Showcase: the full CommitQuest story in ~40 seconds',
    options: [['--fast', 'halve all delays']],
    examples: ['commitquest demo', 'commitquest demo --fast'],
    load: () => import('../commands/demo.js'),
  },
]

const NAMES = [...COMMANDS.flatMap((c) => (c.alias ? [c.name, c.alias] : [c.name])), 'help', 'dashboard']

/** Levenshtein distance. @param {string} a @param {string} b */
export function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j += 1) d[0][j] = j
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
  }
  return d[a.length][b.length]
}

/** Closest command name, or null. @param {string} word */
export function suggest(word) {
  const w = word.toLowerCase()
  let best = null
  let bestD = Infinity
  for (const n of NAMES) {
    const dd = n.startsWith(w) && w.length >= 2 ? 0.5 : distance(w, n)
    if (dd < bestD) {
      best = n
      bestD = dd
    }
  }
  return bestD <= Math.max(2, Math.floor(w.length / 3)) ? best : null
}

/** @param {string} word */
function unknownCommand(word) {
  const s = suggest(word)
  return new CliError('USAGE', s ? `Unknown command '${word}'. Did you mean '${s}'?` : `Unknown command '${word}'.`, {
    title: 'Unknown command',
    hint: 'Run `commitquest help` to see all commands.',
  })
}

/** @param {string[]} argv @param {string} flag */
const has = (argv, flag) => {
  for (const a of argv) {
    if (a === '--') return false
    if (a === flag) return true
  }
  return false
}

/**
 * @param {string[]} argv
 * @param {import('./context.js').Deps} [deps]
 * @returns {Promise<number>}
 */
export async function run(argv, deps = {}) {
  const env = deps.env ?? process.env
  const stdout = deps.stdout ?? process.stdout
  const stderr = deps.stderr ?? process.stderr
  const isTTY = deps.isTTY ?? Boolean(stdout.isTTY)
  const preJson = has(argv, '--json')
  const preDebug = has(argv, '--debug')

  // Theme for help/errors before a context exists.
  const level = preJson
    ? 0
    : detectColorLevel({ isTTY, env, noColor: has(argv, '--no-color'), platform: deps.platform })
  const helpTheme = createTheme({ level })
  const helpAscii = detectAscii({ ascii: has(argv, '--ascii'), env, platform: deps.platform })
  const helpGlyphs = createGlyphs(helpAscii)
  const cols = Number(env.COLUMNS) || stdout.columns || 80

  /** @type {import('./context.js').Ctx | null} */
  let ctx = null
  /** @type {unknown} */
  let failure

  const program = new Command('commitquest')
  program
    .description(`${helpTheme.reward('Your GitHub Journey, Your RPG Adventure!')}`)
    .version(APP_VERSION, '-v, --version', 'print the version')
    .helpOption('-h, --help', 'show help')
    .addOption(new Option('--json', 'machine-readable JSON on stdout (no prompts, no color)'))
    .addOption(new Option('--no-color', 'disable colors (also NO_COLOR)'))
    .addOption(new Option('--ascii', 'ASCII-only glyphs (no box drawing or blocks)'))
    .addOption(new Option('--no-animation', 'print final frames instantly'))
    .addOption(new Option('--no-sound', 'turn off sound effects (also CQ_NO_SOUND)'))
    .addOption(new Option('--debug', 'show error codes and stack traces'))
    .allowExcessArguments(true)
    .exitOverride()
    .configureOutput({
      writeOut: (s) => void stdout.write(s),
      writeErr: (s) => void stderr.write(s),
      outputError: () => {},
    })
    .configureHelp({
      styleTitle: (s) => helpTheme.brand(helpTheme.bold(s)),
      styleCommandText: (s) => helpTheme.success(s),
      styleSubcommandText: (s) => helpTheme.success(s),
      styleOptionText: (s) => helpTheme.info(s),
      styleArgumentText: (s) => helpTheme.reward(s),
      styleDescriptionText: (s) => s,
      helpWidth: Math.min(cols, 100),
      showGlobalOptions: true,
    })
    .addHelpText(
      'before',
      `${helpTheme.bold(helpTheme.brand('COMMIT') + helpTheme.success('QUEST'))}  ${helpTheme.muted(`v${APP_VERSION}`)}\n`,
    )
    .addHelpText(
      'after',
      [
        '',
        helpTheme.brand(helpTheme.bold('Examples:')),
        `  ${helpTheme.muted('$')} commitquest                 ${helpTheme.muted('# dashboard (first run starts onboarding)')}`,
        `  ${helpTheme.muted('$')} commitquest sync            ${helpTheme.muted('# pull new GitHub activity')}`,
        `  ${helpTheme.muted('$')} commitquest battle          ${helpTheme.muted(`# fight the boss your merged PR summoned`)}`,
        `  ${helpTheme.muted('$')} commitquest profile --json  ${helpTheme.muted('# script it')}`,
        '',
        helpTheme.brand(helpTheme.bold('Keys:')) +
          helpTheme.muted(
            ` ${helpGlyphs.up}/${helpGlyphs.down} or j/k move ${helpGlyphs.bullet} Enter select ${helpGlyphs.bullet} 1-9 jump ${helpGlyphs.bullet} ? help ${helpGlyphs.bullet} q back`,
          ),
        helpTheme.muted(
          'Exit codes: 0 ok, 1 error/usage, 2 not signed in, 3 rate limited, 4 network, 5 not found, 6 invalid state, 130 cancelled.',
        ),
      ].join('\n'),
    )

  /**
   * @param {() => Promise<{ run: Function }>} load
   * @param {string[]} args
   * @param {Command} command
   */
  const execute = async (load, args, command) => {
    const flags = command.optsWithGlobals()
    ctx = await createContext(flags, deps)
    const mod = await load()
    await mod.run(ctx, args, command.opts())
  }

  for (const def of COMMANDS) {
    const cmd = program.command(def.args ? `${def.name} ${def.args}` : def.name).description(def.summary)
    if (def.alias) cmd.alias(def.alias)
    for (const [flags, desc] of def.options ?? []) cmd.option(flags, desc)
    cmd.addHelpText(
      'after',
      `\n${helpTheme.brand(helpTheme.bold('Examples:'))}\n${def.examples.map((e) => `  ${helpTheme.muted('$')} ${e}`).join('\n')}`,
    )
    cmd.action(async (...a) => {
      const command = /** @type {Command} */ (a[a.length - 1])
      const positionals = /** @type {string[]} */ (a.slice(0, -2)).filter((x) => x !== undefined)
      await execute(def.load, positionals, command)
    })
  }
  // Explicit: Commander skips its implicit help command when the program has a default action.
  program.helpCommand(false)
  program
    .command('help [command]')
    .description('show help for a command')
    .action((name) => {
      if (!name) return program.outputHelp()
      const sub = program.commands.find((c) => c.name() === name || c.aliases().includes(name))
      if (!sub || name === 'help') throw unknownCommand(name)
      sub.outputHelp()
    })
  program
    .command('dashboard', { hidden: true })
    .action(async (...a) => execute(() => import('../commands/dashboard.js'), [], a[a.length - 1]))
  program.action(async (_opts, command) => {
    if (command.args.length > 0) throw unknownCommand(command.args[0])
    await execute(() => import('../commands/dashboard.js'), [], command)
  })

  try {
    await program.parseAsync(argv, { from: 'user' })
  } catch (e) {
    failure = e
  } finally {
    if (ctx) disposeContext(ctx)
  }

  const c = /** @type {import('./context.js').Ctx | null} */ (ctx)
  // Ctrl+C wins: whatever was in flight when the user cancelled is moot.
  if (c?.signal.aborted) return EXIT.CANCELLED

  if (
    failure !== undefined &&
    typeof failure === 'object' &&
    failure !== null &&
    String(/** @type {any} */ (failure).code).startsWith('commander.')
  ) {
    const ce = /** @type {{ code: string, message: string, exitCode: number }} */ (failure)
    if (ce.code === 'commander.helpDisplayed' || ce.code === 'commander.version' || ce.code === 'commander.help') {
      return ce.code === 'commander.help' ? EXIT.USAGE : EXIT.OK
    }
    if (ce.code === 'commander.unknownCommand') {
      const word = /'([^']+)'/.exec(ce.message)?.[1] ?? ''
      failure = unknownCommand(word)
    } else {
      const msg = ce.message.replace(/^error:\s*/i, '')
      const sub = argv.find((a) => COMMANDS.some((c) => c.name === a || c.alias === a))
      const sentence = `${msg.charAt(0).toUpperCase()}${msg.slice(1)}${/[.!?]$/.test(msg) ? '' : '.'}`
      failure = new CliError('USAGE', sentence, {
        hint: `Run \`commitquest ${sub ? `${sub} ` : ''}--help\` for usage.`,
      })
    }
  }

  if (failure !== undefined) {
    const d = describeError(failure)
    if (preJson || c?.caps.json) {
      const error = toErrorDTO(
        d,
        (s) => redactString(s, env),
        (v) => /** @type {object} */ (redactValue(v, env)),
      )
      // Error meta is { appVersion }, as documented in MODULE_CONTRACTS §5.
      stdout.write(`${JSON.stringify({ ok: false, data: null, meta: { appVersion: APP_VERSION }, error }, null, 2)}\n`)
    } else {
      const ui = c ? c.ui() : createUI({ theme: helpTheme, glyphs: helpGlyphs, ascii: helpAscii, cols })
      const lines = renderError(ui, failure, { debug: c?.caps.debug ?? preDebug, redact: (s) => redactString(s, env) })
      stderr.write(`${lines.join('\n')}\n`)
      c?.sound.play('error')
    }
    return d.exitCode
  }

  if (c?.caps.json) {
    const data = c.jsonResult === undefined ? null : c.jsonResult
    stdout.write(
      `${JSON.stringify({ ok: true, data, meta: { appVersion: APP_VERSION, schemaVersion: SCHEMA_VERSION, generatedAt: new Date(c.clock.instant ? 0 : Date.now()).toISOString() }, error: null }, null, 2)}\n`,
    )
  }
  return EXIT.OK
}
