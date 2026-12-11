// @ts-check
/**
 * In-memory fake of the full Engine interface (#36).
 *
 *   const engine = createFakeEngine({ scenario: 'mid-game' })
 *
 * Scenarios: 'new' (no character), 'mid-game', 'end-game' and 'corrupt'. Output is
 * deterministic (the clock defaults to a fixed instant) and every DTO is a fresh JSON copy.
 *
 * Test controls: `latencyMs` delays every call, `failNext(code)` makes the next call
 * reject with that error, and `holdLock()` simulates another running process.
 *
 * Behaviour the PRD leaves open is documented in docs/ENGINE_API.md and checked by the
 * contract suite. An unknown scenario is CQ_USAGE; an unknown `failNext` code is a
 * TypeError, since that is a mistake in the test, not in the environment.
 */
import { ENGINE_API_VERSION } from '../../shared/contracts.js'
import { CommitQuestError, isCommitQuestError, isErrorCode } from '../../shared/errors.js'
import { INIT_METHODS, QUEST_STATUSES, SLOTS, STATUS_PERIODS, SYNC_MODES, STAT_KEYS } from '../../shared/event-kinds.js'
import {
  DEFAULT_NOW,
  ITEMS,
  SCENARIOS,
  USERNAME,
  buildBattle,
  coverage,
  defaultConfig,
  freshCharacterState,
  isoDate,
  addDays,
  demoState,
  scenarioState,
  xpProgress,
} from './scenarios.js'

/** @typedef {import('../../shared/contracts.js').Engine} Engine */
/** @typedef {import('../../shared/contracts.js').ConfigDTO} ConfigDTO */
/** @typedef {import('../../shared/errors.js').ErrorCode} ErrorCode */

/**
 * @typedef {{
 *   scenario?: 'new'|'mid-game'|'end-game'|'corrupt',
 *   clock?: { now(): Date },
 *   latencyMs?: number,
 *   auth?: { method: 'env'|'keychain'|'gh', username?: string, scopes?: string[] } | null,
 *   paths?: { configDir: string, dataDir: string },
 *   environment?: Partial<import('../../shared/contracts.js').DoctorReport['environment']>,
 * }} FakeEngineOptions
 */

/**
 * @typedef {Engine & {
 *   readonly scenario: string,
 *   failNext(code: ErrorCode, options?: { message?: string, hint?: string, details?: object }): void,
 *   holdLock(): () => void,
 *   setLatency(ms: number): void,
 * }} FakeEngine
 */

/** Default message and hint per code. Typed by ErrorCode, so a new code can't be forgotten. */
const MESSAGES = /** @type {Record<ErrorCode, [string, string?]>} */ ({
  CQ_USAGE: ['Invalid command or option.', 'Run `commitquest --help`.'],
  CQ_GITHUB_ERROR: ['GitHub returned an unexpected error.', 'Try again in a moment.'],
  CQ_SCHEMA_MIGRATION: [
    'Saved data uses a different schema version.',
    'Update CommitQuest, or run `commitquest doctor`.',
  ],
  CQ_CONTENT_INVALID: ['Game content failed validation.', 'Run `npm run validate` and fix the reported files.'],
  CQ_STATE_CONFLICT: ['That action conflicts with the current state.', 'Check the current state and try again.'],
  CQ_NOT_FOUND: ['Not found.', 'Check the id and try again.'],
  CQ_CANCELLED: ['Cancelled.'],
  CQ_UNKNOWN: ['Something went wrong.', 'Run `commitquest doctor`.'],
  CQ_NOT_INITIALIZED: ['No character yet.', 'Run `commitquest init` to create one.'],
  CQ_ALREADY_INITIALIZED: ['A character already exists.', 'Use `commitquest init --overwrite` to start over.'],
  CQ_DATA_CORRUPT: ['Saved game data is damaged.', 'Run `commitquest doctor` for details.'],
  CQ_LOCKED: ['Another CommitQuest is running.', 'Wait for it to finish, then try again.'],
  CQ_AUTH_MISSING: ['Not signed in to GitHub.', 'Run `commitquest auth login` or set GITHUB_TOKEN.'],
  CQ_AUTH_INVALID: ['GitHub rejected the token.', 'Run `commitquest auth login` again.'],
  CQ_SCOPE_MISSING: ['The token cannot read private repositories.', 'Run `gh auth refresh -s repo`.'],
  CQ_RATE_LIMIT: ['GitHub rate limit reached.', 'Try again after the limit resets.'],
  CQ_NETWORK: ['Could not reach GitHub.', 'Check your connection and try again.'],
})

/** @param {ErrorCode} code @param {string} [message] @param {{ hint?: string, details?: object }} [options] */
function fail(code, message, options = {}) {
  const [defaultMessage, defaultHint] = MESSAGES[code] ?? MESSAGES.CQ_UNKNOWN
  return new CommitQuestError(code, message ?? defaultMessage, {
    hint: options.hint ?? defaultHint,
    details: options.details,
  })
}

/**
 * The calendar-quarter season (PRD section 19) that contains `date`, in UTC.
 * @param {Date} date
 */
function seasonOf(date) {
  const year = date.getUTCFullYear()
  const quarter = Math.floor(date.getUTCMonth() / 3) + 1
  return {
    id: `${year}-S${quarter}`,
    start: isoDate(new Date(Date.UTC(year, (quarter - 1) * 3, 1))),
    end: isoDate(new Date(Date.UTC(year, quarter * 3, 0))),
  }
}

/** @template T @param {T} value @returns {T} */
const copy = (value) => JSON.parse(JSON.stringify(value))

/** @param {unknown} value */
const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

/** @param {unknown} input @param {string} method @returns {Record<string, any>} */
function inputObject(input, method) {
  if (input === undefined) return {}
  if (!isPlainObject(input)) throw fail('CQ_USAGE', `${method} expects an options object.`)
  return /** @type {Record<string, any>} */ (input)
}

/** @param {unknown} value @param {number} min @param {number} max @param {string} name */
function optionalInt(value, min, max, name) {
  if (value === undefined) return
  if (!Number.isInteger(value) || /** @type {number} */ (value) < min || /** @type {number} */ (value) > max) {
    throw fail('CQ_USAGE', `${name} must be a whole number from ${min} to ${max}.`, { details: { field: name } })
  }
}

/** Flags must be real booleans: "false" is truthy, so a string would silently turn a flag on. @param {unknown} value @param {string} name */
function optionalBool(value, name) {
  if (value !== undefined && typeof value !== 'boolean') {
    throw fail('CQ_USAGE', `${name} must be true or false.`, { details: { field: name } })
  }
}

/** @param {unknown} value @param {readonly string[]} allowed @param {string} name */
function optionalEnum(value, allowed, name) {
  if (value !== undefined && !allowed.includes(/** @type {string} */ (value))) {
    throw fail('CQ_USAGE', `${name} must be one of: ${allowed.join(', ')}.`, { details: { field: name } })
  }
}

/** @param {unknown} value @param {string} name */
function requiredString(value, name) {
  if (typeof value !== 'string' || value.length === 0)
    throw fail('CQ_USAGE', `${name} is required.`, { details: { field: name } })
}

const TOKEN_PATTERN = /^(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})$/

/** Validators for ConfigDTO leaves, keyed by dotted path. */
const CONFIG_RULES = /** @type {Record<string, (v: unknown) => boolean>} */ ({
  username: (v) => v === null || (typeof v === 'string' && /^[A-Za-z0-9-]{1,39}$/.test(v)),
  timezone: (v) => typeof v === 'string' && v.length > 0,
  'scope.includePrivate': (v) => typeof v === 'boolean',
  'scope.repos.mode': (v) => v === 'all' || v === 'include' || v === 'exclude',
  'scope.repos.list': (v) => Array.isArray(v) && v.every((r) => typeof r === 'string' && /^[\w.-]+\/[\w.-]+$/.test(r)),
  'backfill.days': (v) => Number.isInteger(v) && /** @type {number} */ (v) >= 0 && /** @type {number} */ (v) <= 365,
  'sync.auto': (v) => typeof v === 'boolean',
  'sync.staleAfterMinutes': (v) => Number.isInteger(v) && /** @type {number} */ (v) >= 1,
  'sync.maxPages': (v) => Number.isInteger(v) && /** @type {number} */ (v) >= 1 && /** @type {number} */ (v) <= 10,
  'gameplay.streakActivity': (v) => v === 'any' || v === 'commits',
  'gameplay.commitDailySoftCap': (v) => Number.isInteger(v) && /** @type {number} */ (v) >= 0,
  'gameplay.commitDailyHardCap': (v) => Number.isInteger(v) && /** @type {number} */ (v) >= 0,
  'gameplay.focusedAt': (v) => Number.isInteger(v) && /** @type {number} */ (v) >= 1,
  'gameplay.maxStreakMultiplier': (v) => typeof v === 'number' && v >= 1 && v <= 5,
  'display.color': (v) => v === 'auto' || v === 'always' || v === 'never',
  'display.unicode': (v) => v === 'auto' || v === 'always' || v === 'never',
  'display.animation': (v) => typeof v === 'boolean',
  'display.width': (v) =>
    v === 'auto' || (Number.isInteger(v) && /** @type {number} */ (v) >= 20 && /** @type {number} */ (v) <= 400),
})

/**
 * Deep-merge a ConfigPatch, rejecting unknown keys and bad values.
 * @param {Record<string, any>} base @param {unknown} patch @param {string} [prefix]
 */
function mergeConfig(base, patch, prefix = '') {
  if (!isPlainObject(patch)) throw fail('CQ_USAGE', 'Config patch must be an object.')
  const out = { ...base }
  for (const [key, value] of Object.entries(/** @type {object} */ (patch))) {
    const path = prefix + key
    if (path === 'schemaVersion') throw fail('CQ_USAGE', 'schemaVersion cannot be changed.', { details: { path } })
    if (!Object.prototype.hasOwnProperty.call(base, key))
      throw fail('CQ_USAGE', `Unknown config key: ${path}`, { details: { path } })
    if (CONFIG_RULES[path]) {
      if (!CONFIG_RULES[path](value)) throw fail('CQ_USAGE', `Invalid value for ${path}.`, { details: { path } })
      out[key] = copy(value)
    } else {
      out[key] = mergeConfig(base[key], value, `${path}.`)
    }
  }
  return out
}

/**
 * @param {FakeEngineOptions} [options]
 * @returns {FakeEngine}
 */
export function createFakeEngine(options = {}) {
  const scenario = options.scenario ?? 'mid-game'
  if (!SCENARIOS.includes(scenario)) {
    throw new CommitQuestError('CQ_USAGE', `Unknown fake engine scenario "${scenario}".`, {
      hint: `Set COMMITQUEST_FAKE_SCENARIO to one of: ${SCENARIOS.join(', ')}.`,
      details: { scenario },
    })
  }
  const clock = options.clock ?? { now: () => new Date(DEFAULT_NOW) }
  const paths = options.paths ?? { configDir: '/fake/config', dataDir: '/fake/data' }
  let latencyMs = options.latencyMs ?? 0
  let locked = false
  let corrupt = scenario === 'corrupt'
  let journalSeq = scenario === 'new' ? 0 : 412
  let runCount = 0
  /** @type {{ code: ErrorCode, message?: string, hint?: string, details?: object }[]} */
  const failures = []

  const start = clock.now()
  /** @type {ReturnType<typeof scenarioState>} */
  let game = scenarioState(scenario, start)
  /** @type {ConfigDTO} */
  let config = { ...defaultConfig(), username: game ? game.character.username : null }
  if (game && scenario === 'end-game') config.scope.includePrivate = true
  /** @type {{ method: import('../../shared/event-kinds.js').AuthMethod, username: string|null, scopes: string[] }} */
  let auth =
    options.auth === null
      ? { method: 'none', username: null, scopes: [] }
      : {
          method: options.auth?.method ?? 'gh',
          username: options.auth?.username ?? USERNAME,
          scopes: options.auth?.scopes ?? ['read:user', 'repo'],
        }

  const now = () => clock.now()

  /**
   * Wrap a method: latency, injected failures, then the body. Bodies throw
   * synchronously; the wrapper turns that into a rejection.
   * Arguments are typed by the Engine interface the result is assigned to.
   * @template R
   * @param {(...args: any[]) => R} body
   * @returns {(...args: any[]) => Promise<R>}
   */
  const method =
    (body) =>
    async (...args) => {
      // Where the call came from is decided now, before any latency: a write started from a progress callback is
      // refused even if it would only run after the outer call has finished.
      const fromCallback = callingBack
      if (latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, latencyMs))
      const injected = failures.shift()
      if (injected) throw fail(injected.code, injected.message, injected)
      startedInCallback = fromCallback
      try {
        return copy(body(...args))
      } finally {
        startedInCallback = false
      }
    }

  function requireGame() {
    if (corrupt) throw fail('CQ_DATA_CORRUPT', undefined, { details: { file: 'state.json' } })
    if (!game) throw fail('CQ_NOT_INITIALIZED')
    return game
  }

  const lockedError = () => fail('CQ_LOCKED', undefined, { details: { lockFile: `${paths.dataDir}/commitquest.lock` } })

  // True while caller code (`onProgress`) runs inside init or sync. A write from that callback is refused, as
  // another process would be, so a later rollback can never erase a write the caller saw succeed.
  let callingBack = false
  /** True while running a call that was started from inside a callback. */
  let startedInCallback = false
  function requireUnlocked() {
    if (locked || callingBack || startedInCallback) throw lockedError()
  }

  let busy = false
  /**
   * Wrap a mutation that calls back into caller code (`onProgress`). While it runs, a nested mutation is
   * rejected with CQ_LOCKED, as a second process would be. If it throws, including from the callback, every
   * piece of state it may have touched is restored, so a failed call leaves no state behind.
   * @template R
   * @param {(...args: any[]) => R} body
   * @returns {(...args: any[]) => R}
   */
  const mutating =
    (body) =>
    (...args) => {
      if (busy) throw lockedError()
      busy = true
      const saved = { game: structuredClone(game), config: structuredClone(config), journalSeq, runCount, corrupt }
      try {
        return body(...args)
      } catch (error) {
        ;({ game, config, journalSeq, runCount, corrupt } = saved)
        throw error
      } finally {
        busy = false
      }
    }

  const ownsItem = (/** @type {string} */ id) => requireGame().inventory.items.some((entry) => entry.itemId === id)

  function characterDTO() {
    const g = requireGame()
    const c = g.character
    const { level, xp } = xpProgress(c.xpTotal)
    const equippedItems = SLOTS.map((slot) => g.inventory.equipped[slot])
      .filter(Boolean)
      .map((id) => ITEMS[/** @type {string} */ (id)])
    const bonus = (/** @type {import('../../shared/event-kinds.js').StatKey} */ key) =>
      equippedItems.reduce((sum, it) => sum + (it.statBonus[key] ?? 0), 0)
    const stat = (/** @type {import('../../shared/event-kinds.js').StatKey} */ key) => ({
      base: c.stats[key],
      bonus: bonus(key),
      effective: c.stats[key] + bonus(key),
    })
    const unlocked = g.achievements.filter((a) => a.unlocked)
    return {
      username: c.username,
      className: c.className,
      classId: c.classId,
      classProvisional: c.classProvisional,
      level,
      xp,
      stats: { str: stat('str'), int: stat('int'), dex: stat('dex'), con: stat('con') },
      streak: { ...c.streak, label: c.streak.currentDays ? `${c.streak.currentDays}-day streak` : 'No streak yet' },
      buffs: c.buffs,
      equipped: SLOTS.filter((slot) => g.inventory.equipped[slot]).map((slot) => {
        const it = ITEMS[/** @type {string} */ (g.inventory.equipped[slot])]
        return { slot, itemId: it.id, name: it.name, rarity: it.rarity }
      }),
      achievements: {
        unlocked: unlocked.length,
        total: g.achievements.length,
        recent: unlocked.slice(-3).reverse(),
      },
      season: seasonOf(now()),
      coverage: g.coverage,
      updatedAt: g.lastSyncAt,
    }
  }

  /**
   * @param {any} q
   * @returns {import('../../shared/contracts.js').QuestDTO}
   */
  function questDTO(q) {
    const current = Math.min(q.current, q.target)
    /** @type {import('../../shared/contracts.js').QuestStatus} */
    const status = q.claimedAt ? 'claimed' : q.locked ? 'locked' : current >= q.target ? 'completed' : 'active'
    return {
      id: q.id,
      title: q.title,
      description: q.description,
      type: q.type,
      status,
      progress: { current, target: q.target, percent: Math.floor((current / q.target) * 100) },
      objectives: [{ metric: q.metric, current, target: q.target }],
      reward: { xp: q.rewardXp, itemId: q.rewardItemId },
      periodKey: q.periodKey,
      expiresAt: q.expiresAt,
      claimable: status === 'completed',
      claimedAt: q.claimedAt,
    }
  }

  /** @returns {import('../../shared/contracts.js').InventoryDTO} */
  function inventoryDTO() {
    const g = requireGame()
    const equippedIn = (/** @type {string} */ id) => SLOTS.find((slot) => g.inventory.equipped[slot] === id) ?? null
    return {
      items: g.inventory.items.map((entry) => ({
        item: ITEMS[entry.itemId],
        quantity: entry.quantity,
        acquiredAt: entry.acquiredAt,
        equippedIn: equippedIn(entry.itemId),
        source: entry.source,
      })),
      equipped:
        /** @type {Record<import('../../shared/event-kinds.js').Slot, import('../../shared/contracts.js').ItemDTO | null>} */ (
          Object.fromEntries(
            SLOTS.map((slot) => [slot, g.inventory.equipped[slot] ? ITEMS[g.inventory.equipped[slot]] : null]),
          )
        ),
      slots: [...SLOTS],
      capacity: 50,
      used: g.inventory.items.length,
    }
  }

  /** @param {any} b */
  const battleSummary = (b) => ({
    id: b.id,
    occurredAt: b.occurredAt,
    monsterName: b.monster.name,
    tier: b.monster.tier,
    outcome: b.outcome,
    pullRequestTitle: b.pullRequest.title,
    repository: b.pullRequest.repository,
    xpEarned: b.rewards.xp,
    itemId: b.rewards.itemId,
  })

  function rateLimit() {
    return auth.method === 'none'
      ? { limit: 60, remaining: 60, resetAt: null, resource: 'core' }
      : {
          limit: 5000,
          remaining: 4987,
          resetAt: new Date(now().getTime() + 3_600_000).toISOString(),
          resource: 'core',
        }
  }

  function authStatus() {
    const authenticated = auth.method !== 'none'
    return {
      authenticated,
      method: auth.method,
      username: auth.username,
      scopes: auth.scopes,
      rateLimit: authenticated ? rateLimit() : null,
    }
  }

  /**
   * Totals over activity, battles and claims on or after the local date `from` (all time when omitted).
   * @param {string} [from]
   */
  function totals(from) {
    const g = requireGame()
    const inRange = (/** @type {string | null} */ at) =>
      Boolean(at) && (!from || isoDate(new Date(/** @type {string} */ (at))) >= from)
    const activity = g.activity.filter((a) => inRange(a.occurredAt))
    const battles = g.battles.filter((b) => inRange(b.occurredAt))
    const count = (/** @type {string} */ kind) => activity.filter((a) => a.kind === kind).length
    return {
      commits: count('commit'),
      prsOpened: count('pr_opened'),
      prsMerged: count('pr_merged'),
      reviews: count('review'),
      issuesOpened: 0,
      issuesClosed: count('issue_closed'),
      repos: new Set(activity.map((a) => a.repository)).size,
      xpEarned: activity.reduce((sum, a) => sum + a.xpAwarded, 0),
      battlesWon: battles.filter((b) => b.outcome === 'win').length,
      battlesLost: battles.filter((b) => b.outcome === 'loss').length,
      questsCompleted: g.quests.filter((q) => inRange(q.claimedAt)).length,
    }
  }

  /**
   * Apply any not-yet-seen activity. A second run finds nothing new, so it
   * awards nothing (exactly-once ingestion).
   * @param {(p: object) => void} [onProgress]
   * @param {{ offline?: boolean, contributionDays?: number }} [mode]
   */
  function runSync(onProgress, mode = {}) {
    const g = requireGame()
    const startedAt = now().toISOString()
    const report = (/** @type {string} */ phase, /** @type {string} */ message, /** @type {number} */ percent) => {
      if (typeof onProgress !== 'function') return
      callingBack = true
      try {
        // Synchronous only: a returned promise is never awaited, and its rejection is handled so it can't escape.
        const returned = /** @type {unknown} */ (onProgress({ phase, message, percent }))
        if (returned && typeof (/** @type {any} */ (returned).then) === 'function') {
          ;/** @type {Promise<unknown>} */ (returned).then(undefined, () => {})
        }
      } catch (error) {
        // Keep the error contract: a caller's own failure still reaches the caller as a CommitQuestError.
        if (isCommitQuestError(error)) throw error
        throw new CommitQuestError('CQ_UNKNOWN', 'The progress callback failed.', {
          cause: error,
          hint: 'Check the onProgress handler; nothing was saved.',
        })
      } finally {
        callingBack = false
      }
    }
    if (!mode.offline) {
      report('auth', `Signed in as ${auth.username}`, 5)
      report('fetch-events', 'Fetching recent events', 30)
      if (mode.contributionDays) report('fetch-contributions', `Fetching ${mode.contributionDays} days of history`, 45)
    }
    const fresh = g.pending.filter((a) => !g.activity.some((seen) => seen.id === a.id))
    const levelBefore = xpProgress(g.character.xpTotal).level
    report('normalize', `Found ${fresh.length} new activities`, 60)
    const xpAwarded = fresh.reduce((sum, a) => sum + a.xpAwarded, 0)
    report('award', `Awarding ${xpAwarded} XP`, 75)
    /** @type {any[]} */
    const battles = []
    if (fresh.some((a) => a.kind === 'pr_merged')) {
      const battle = buildBattle(g.battles.length + 50, now(), g.character.stats)
      battle.id = `battle-${String(g.battles.length + 1).padStart(4, '0')}`
      g.battles.push(battle)
      battles.push(battleSummary(battle))
    }
    report('battles', `${battles.length} battles fought`, 90)
    g.activity = [...fresh, ...g.activity]
    g.character.xpTotal += xpAwarded + battles.reduce((sum, b) => sum + b.xpEarned, 0)
    g.lastSyncAt = now().toISOString()
    const levelAfter = xpProgress(g.character.xpTotal).level
    journalSeq += fresh.length + battles.length
    runCount += 1
    report('save', 'Saving', 95)
    report('done', 'Sync complete', 100)
    return {
      runId: `run-${String(runCount).padStart(4, '0')}`,
      startedAt,
      finishedAt: now().toISOString(),
      fetched: mode.offline
        ? { events: 0, contributionDays: 0, pages: 0 }
        : { events: g.pending.length, contributionDays: mode.contributionDays ?? 0, pages: 1 },
      newActivities: fresh.length,
      duplicatesSkipped: g.pending.length - fresh.length,
      xpAwarded: xpAwarded + battles.reduce((sum, b) => sum + b.xpEarned, 0),
      levelUps: levelAfter > levelBefore ? [{ from: levelBefore, to: levelAfter }] : [],
      battles,
      achievements: [],
      items: [],
      questsCompleted: [],
      character: characterDTO(),
      coverage: g.coverage,
    }
  }

  /** @param {string} id @param {string} [periodKey] */
  function findQuest(id, periodKey) {
    requiredString(id, 'questId')
    const q = requireGame().quests.find((x) => x.id === id && (periodKey === undefined || x.periodKey === periodKey))
    if (!q)
      throw fail('CQ_NOT_FOUND', `No quest "${id}"${periodKey ? ` for ${periodKey}` : ''}.`, {
        details: { id, periodKey },
      })
    return q
  }

  /** @type {FakeEngine} */
  const engine = {
    apiVersion: ENGINE_API_VERSION,
    get scenario() {
      return scenario
    },

    // ---- onboarding / sync
    init: method(
      mutating((input) => {
        const opts = inputObject(input, 'init')
        optionalInt(opts.backfillDays, 0, 365, 'backfillDays')
        optionalEnum(opts.method, INIT_METHODS, 'method')
        for (const flag of ['overwrite', 'demo', 'includePrivate']) optionalBool(opts[flag], flag)
        if (opts.username !== undefined && !CONFIG_RULES.username(opts.username))
          throw fail('CQ_USAGE', 'username is not a valid GitHub login.')
        requireUnlocked()
        if (corrupt && !opts.overwrite)
          throw fail('CQ_DATA_CORRUPT', undefined, { hint: 'Run `commitquest init --overwrite` to start over.' })
        if (game && !corrupt && !opts.overwrite) throw fail('CQ_ALREADY_INITIALIZED')
        const demo = opts.demo === true
        if (!demo && auth.method === 'none') throw fail('CQ_AUTH_MISSING')
        const includePrivate = opts.includePrivate === true
        // Also for a demo: the saved choice carries over to the first real sync, which would then need the scope.
        if (includePrivate && !auth.scopes.includes('repo'))
          throw fail('CQ_SCOPE_MISSING', undefined, { details: { scope: 'repo' } })
        const backfillDays = opts.backfillDays ?? config.backfill.days
        const username = demo ? 'demo-hero' : (opts.username ?? /** @type {string} */ (auth.username))
        game = demo ? demoState(now()) : freshCharacterState(now(), { backfillDays, includePrivate, username })
        corrupt = false
        journalSeq = 1
        config = { ...config, username, scope: { ...config.scope, includePrivate }, backfill: { days: backfillDays } }
        const result = runSync(opts.onProgress, { offline: demo })
        return { ...result, created: true }
      }),
    ),

    sync: method(
      mutating((input) => {
        const opts = inputObject(input, 'sync')
        optionalEnum(opts.mode, SYNC_MODES, 'mode')
        optionalInt(opts.backfillDays, 0, 365, 'backfillDays')
        for (const flag of ['force', 'includePrivate']) optionalBool(opts[flag], flag)
        let g = requireGame()
        requireUnlocked()
        if (auth.method === 'none') throw fail('CQ_AUTH_MISSING')
        // An omitted includePrivate inherits the saved choice, so check the value that will actually apply.
        const includePrivate = opts.includePrivate ?? config.scope.includePrivate
        if (includePrivate && !auth.scopes.includes('repo')) {
          throw fail('CQ_SCOPE_MISSING', undefined, { details: { scope: 'repo' } })
        }
        const isDemo = Boolean(/** @type {any} */ (g.coverage).demo)
        if (isDemo && !opts.force) {
          throw fail('CQ_STATE_CONFLICT', 'This is a demo character.', {
            hint: 'Run `commitquest sync --force` to replace it with your GitHub data.',
          })
        }
        // Every check has passed. Nothing above changes state, so a rejected call leaves none behind.
        if (isDemo) {
          // Replace the demo character with the signed-in user's real one.
          const username = /** @type {string} */ (auth.username)
          g = freshCharacterState(now(), { backfillDays: config.backfill.days, includePrivate, username })
          game = g
          journalSeq = 1
          config = { ...config, username }
        }
        if (opts.includePrivate !== undefined) {
          // Opting in or out for this and later syncs, like `init`.
          config = { ...config, scope: { ...config.scope, includePrivate: opts.includePrivate } }
        }
        // Coverage reports what this sync actually read, including a choice inherited from the config.
        g.coverage = { ...g.coverage, privateIncluded: includePrivate }
        // incremental: events only. backfill: also re-reads the contribution calendar
        // for the window. full: backfill plus a fresh event read (no ETag), and it
        // records lastFullSyncAt.
        const mode = opts.mode ?? 'incremental'
        let contributionDays = 0
        if (mode !== 'incremental') {
          const days = opts.backfillDays ?? config.backfill.days
          contributionDays = days
          g.coverage = {
            ...g.coverage,
            backfillDays: days,
            backfillThrough: isoDate(addDays(now(), -days)),
            ...(mode === 'full' ? { lastFullSyncAt: now().toISOString() } : {}),
          }
        }
        return runSync(opts.onProgress, { contributionDays })
      }),
    ),

    // ---- read
    getDashboard: method(() => {
      const g = requireGame()
      const quests = g.quests.filter((q) => !q.locked).map(questDTO)
      const last = g.battles.length ? g.battles[g.battles.length - 1] : null
      const stale = now().getTime() - Date.parse(g.lastSyncAt) > config.sync.staleAfterMinutes * 60_000
      const hints = []
      if (quests.some((q) => q.claimable)) hints.push('A quest is ready: run `commitquest quests claim`.')
      if (stale) hints.push('Your data is out of date: run `commitquest sync`.')
      return {
        character: characterDTO(),
        recentActivity: g.activity.slice(0, 10),
        lastBattle: last ? battleSummary(last) : null,
        quests: { daily: quests.filter((q) => q.type === 'daily'), weekly: quests.filter((q) => q.type === 'weekly') },
        sync: { lastSyncAt: g.lastSyncAt, stale, staleAfterMinutes: config.sync.staleAfterMinutes },
        hints,
      }
    }),

    getProfile: method(() => characterDTO()),

    getStats: method((input) => {
      const opts = inputObject(input, 'getStats')
      optionalInt(opts.windowDays, 1, 365, 'windowDays')
      const windowDays = opts.windowDays ?? 30
      const c = characterDTO()
      const from = isoDate(addDays(now(), -(windowDays - 1)))
      const t = totals(from)
      const labels = { str: 'Strength', int: 'Intelligence', dex: 'Dexterity', con: 'Constitution' }
      const formulas = {
        str: 'commits / 4 + base',
        int: 'reviews / 2 + base',
        dex: 'repos * 2 + base',
        con: 'streak days / 3 + base',
      }
      const descriptor = (/** @type {number} */ v) =>
        v >= 60 ? 'legendary' : v >= 20 ? 'seasoned' : v >= 10 ? 'capable' : 'novice'
      return {
        stats: STAT_KEYS.map((key) => ({
          key,
          label: labels[key],
          value: c.stats[key].effective,
          base: c.stats[key].base,
          bonus: c.stats[key].bonus,
          formula: formulas[key],
          inputs: { commits: t.commits, reviews: t.reviews, repos: t.repos, streakDays: c.streak.currentDays },
          descriptor: descriptor(c.stats[key].effective),
        })),
        totals: {
          commits: t.commits,
          prsOpened: t.prsOpened,
          prsMerged: t.prsMerged,
          reviews: t.reviews,
          issuesClosed: t.issuesClosed,
          repos: t.repos,
          xp: c.xp.total,
          battlesWon: t.battlesWon,
        },
        window: { from, to: isoDate(now()) },
      }
    }),

    getStatus: method((input) => {
      const opts = inputObject(input, 'getStatus')
      optionalEnum(opts.period, STATUS_PERIODS, 'period')
      const period = opts.period ?? 'week'
      // A season is the calendar quarter (PRD section 19); the other periods count back from today.
      const days = { week: 7, month: 30, all: 3650 }[/** @type {'week'} */ (period)]
      const from = period === 'season' ? seasonOf(now()).start : isoDate(addDays(now(), -(days - 1)))
      const c = characterDTO()
      const t = totals(from)
      return {
        period: { from, to: isoDate(now()), label: period },
        totals: t,
        deltas: period === 'all' ? null : { commits: 3, xpEarned: 120, reviews: -1 },
        streak: c.streak,
        level: c.level,
        coverage: c.coverage,
        generatedAt: now().toISOString(),
      }
    }),

    listQuests: method((input) => {
      const opts = inputObject(input, 'listQuests')
      optionalBool(opts.includeLocked, 'includeLocked')
      optionalEnum(opts.type, ['daily', 'weekly'], 'type')
      optionalEnum(opts.status, QUEST_STATUSES, 'status')
      return requireGame()
        .quests.map(questDTO)
        .filter((q) => (opts.includeLocked || opts.status === 'locked' ? true : q.status !== 'locked'))
        .filter((q) => opts.type === undefined || q.type === opts.type)
        .filter((q) => opts.status === undefined || q.status === opts.status)
    }),

    getQuest: method((id, input) => {
      const opts = inputObject(input, 'getQuest')
      return questDTO(findQuest(id, opts.periodKey))
    }),

    listInventory: method(() => inventoryDTO()),

    getItem: method((id) => {
      requiredString(id, 'itemId')
      requireGame()
      if (!Object.hasOwn(ITEMS, id)) throw fail('CQ_NOT_FOUND', `No item "${id}".`, { details: { id } })
      return ITEMS[id]
    }),

    listAchievements: method((input) => {
      const opts = inputObject(input, 'listAchievements')
      optionalBool(opts.unlocked, 'unlocked')
      return requireGame().achievements.filter((a) => opts.unlocked === undefined || a.unlocked === opts.unlocked)
    }),

    getAchievement: method((id) => {
      requiredString(id, 'achievementId')
      const a = requireGame().achievements.find((x) => x.id === id)
      if (!a) throw fail('CQ_NOT_FOUND', `No achievement "${id}".`, { details: { id } })
      return a
    }),

    listBattles: method((input) => {
      const opts = inputObject(input, 'listBattles')
      optionalInt(opts.limit, 1, 200, 'limit')
      optionalEnum(opts.outcome, ['win', 'loss'], 'outcome')
      return requireGame()
        .battles.filter((b) => opts.outcome === undefined || b.outcome === opts.outcome)
        .slice()
        .reverse()
        .slice(0, opts.limit ?? 10)
        .map(battleSummary)
    }),

    getBattle: method((id) => {
      requiredString(id, 'battleId')
      const b = requireGame().battles.find((x) => x.id === id)
      if (!b) throw fail('CQ_NOT_FOUND', `No battle "${id}".`, { details: { id } })
      return b
    }),

    // ---- mutations
    claimQuest: method((input) => {
      const opts = inputObject(input, 'claimQuest')
      optionalBool(opts.dryRun, 'dryRun')
      requiredString(opts.questId, 'questId')
      const g = requireGame()
      requireUnlocked()
      const q = findQuest(opts.questId, opts.periodKey)
      const dto = questDTO(q)
      if (dto.status === 'claimed')
        throw fail('CQ_STATE_CONFLICT', `"${q.title}" was already claimed.`, {
          details: { id: q.id, periodKey: q.periodKey },
        })
      if (dto.status !== 'completed')
        throw fail('CQ_STATE_CONFLICT', `"${q.title}" is not complete yet.`, {
          details: { id: q.id, status: dto.status },
        })
      const claimedAt = now().toISOString()
      if (opts.dryRun) return { ...dto, status: /** @type {const} */ ('claimed'), claimable: false, claimedAt }
      q.claimedAt = claimedAt
      g.character.xpTotal += q.rewardXp
      if (q.rewardItemId && !ownsItem(q.rewardItemId)) {
        g.inventory.items.push({ itemId: q.rewardItemId, quantity: 1, acquiredAt: claimedAt, source: 'quest' })
      }
      journalSeq += 1
      return questDTO(q)
    }),

    equipItem: method((input) => {
      const opts = inputObject(input, 'equipItem')
      requiredString(opts.itemId, 'itemId')
      optionalEnum(opts.slot, SLOTS, 'slot')
      const g = requireGame()
      requireUnlocked()
      if (!ownsItem(opts.itemId))
        throw fail('CQ_NOT_FOUND', `You don't own "${opts.itemId}".`, { details: { id: opts.itemId } })
      const it = ITEMS[opts.itemId]
      if (opts.slot !== undefined && opts.slot !== it.slot) {
        throw fail('CQ_USAGE', `${it.name} goes in the ${it.slot} slot, not ${opts.slot}.`, {
          details: { id: it.id, slot: it.slot },
        })
      }
      g.inventory.equipped[it.slot] = it.id // swaps out the previous item in one step
      journalSeq += 1
      return inventoryDTO()
    }),

    unequipItem: method((input) => {
      const opts = inputObject(input, 'unequipItem')
      requiredString(opts.slot, 'slot')
      optionalEnum(opts.slot, SLOTS, 'slot')
      const g = requireGame()
      requireUnlocked()
      if (g.inventory.equipped[opts.slot]) {
        g.inventory.equipped[opts.slot] = null
        journalSeq += 1
      }
      return inventoryDTO()
    }),

    // ---- auth / config / diagnostics
    auth: {
      status: method(() => authStatus()),
      login: method((input) => {
        const opts = inputObject(input, 'auth.login')
        optionalBool(opts.useKeychain, 'useKeychain')
        requireUnlocked()
        if (opts.token !== undefined) {
          if (typeof opts.token !== 'string' || !TOKEN_PATTERN.test(opts.token)) throw fail('CQ_AUTH_INVALID')
          // The token itself is never stored or returned.
          auth = {
            method: opts.useKeychain === false ? 'env' : 'keychain',
            username: USERNAME,
            scopes: ['read:user', 'repo'],
          }
        } else {
          // No token: the fake simulates the `gh` / device-flow sign-in; useKeychain has no effect.
          auth = { method: 'gh', username: USERNAME, scopes: ['read:user', 'repo'] }
        }
        return authStatus()
      }),
      logout: method(() => {
        requireUnlocked()
        auth = { method: 'none', username: null, scopes: [] }
        return authStatus()
      }),
    },

    getConfig: method(() => config),

    updateConfig: method((patch) => {
      requireUnlocked()
      const next = /** @type {ConfigDTO} */ (mergeConfig(config, patch))
      if (next.gameplay.commitDailySoftCap > next.gameplay.commitDailyHardCap) {
        throw fail('CQ_USAGE', 'gameplay.commitDailySoftCap cannot be above commitDailyHardCap.', {
          details: { path: 'gameplay.commitDailySoftCap' },
        })
      }
      config = next
      return config
    }),

    doctor: method(() => {
      /** @type {import('../../shared/contracts.js').DoctorReport['checks']} */
      const checks = [
        { id: 'node', status: 'pass', message: 'Node.js 22 or newer' },
        { id: 'storage', status: 'pass', message: `Data folder is writable: ${paths.dataDir}` },
        auth.method === 'none'
          ? { id: 'auth', status: 'warn', message: 'Not signed in to GitHub', hint: 'Run `commitquest auth login`.' }
          : { id: 'auth', status: 'pass', message: `Signed in as ${auth.username} (${auth.method})` },
        corrupt
          ? {
              id: 'state',
              status: 'fail',
              message: 'state.json is damaged and the journal could not rebuild it',
              hint: 'Run `commitquest init --overwrite`.',
            }
          : game
            ? { id: 'state', status: 'pass', message: `Save data OK (${journalSeq} journal entries)` }
            : { id: 'state', status: 'warn', message: 'No character yet', hint: 'Run `commitquest init`.' },
        { id: 'content', status: 'pass', message: 'Game content is valid' },
      ]
      return {
        ok: checks.every((c) => c.status !== 'fail'),
        checks,
        environment: {
          node: 'v22.12.0',
          os: 'linux',
          terminal: 'xterm-256color',
          color: true,
          unicode: true,
          tty: false,
          ...options.environment,
        },
        auth:
          auth.method === 'none'
            ? { method: 'none' }
            : { method: auth.method, username: auth.username ?? undefined, scopes: auth.scopes },
        rateLimit: rateLimit(),
        storage: {
          dataDir: paths.dataDir,
          configDir: paths.configDir,
          writable: true,
          journalBytes: journalSeq * 180,
          lastSeq: journalSeq,
        },
        coverage:
          game && !corrupt
            ? game.coverage
            : coverage(now(), { backfillDays: config.backfill.days, includePrivate: false, synced: false }),
      }
    }),

    exportData: method(() => {
      const g = requireGame()
      const createdAt = now().toISOString()
      const bundle = JSON.stringify({ schemaVersion: 1, createdAt, config, game: g })
      return {
        path: `${paths.dataDir}/exports/commitquest-export-${createdAt.replace(/[:.]/g, '-')}.json`,
        bytes: Buffer.byteLength(bundle),
        createdAt,
      }
    }),

    // ---- fake-only controls
    failNext(code, opts = {}) {
      if (!isErrorCode(code)) throw new TypeError(`failNext: unknown error code ${String(code)}`)
      failures.push({ code, ...opts })
    },
    holdLock() {
      locked = true
      return () => {
        locked = false
      }
    },
    setLatency(ms) {
      latencyMs = Math.max(0, Number(ms) || 0)
    },
  }

  return engine
}
