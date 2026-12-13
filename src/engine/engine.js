// @ts-check
/**
 * The real engine (#39): wires GitHub ingestion, the sync pipeline, the journal store and the domain rules
 * behind the `Engine` contract in src/shared/contracts.js.
 *
 * Data flow of one sync (AGENTS.md "How the app runs"):
 *   1. connect to GitHub (token from env / keychain / `gh`), before any lock
 *   2. `runSync`: fetch events, normalize, plan XP awards + battle records, one durable append
 *   3. `reconcile` (second append, under the lock): battle rewards (XP, loot), achievements, quest claims
 *   4. only now commit the cached ETag, so a failure before the write never makes the next run skip events
 *
 * Step 3 is a separate append because the pipeline (#33) only writes the battle record. Every entry it plans
 * has a stable id, so a crash between 2 and 3 is repaired by the next sync's reconcile, and re-running it adds
 * nothing. If a single all-or-nothing batch is ever required, that is a pipeline change (raise it on #39).
 *
 * Everything the game shows is derived from the journal on read; nothing is cached outside the store except
 * `config.json` (settings and sign-in state, no token) and the ETag cache.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ENGINE_API_VERSION } from '../shared/contracts.js'
import { CommitQuestError, isCommitQuestError } from '../shared/errors.js'
import { achievementProgress, evaluateAchievements } from './domain/achievements.js'
import { challengeScore, planBattleEntries, resolveBattle } from './domain/combat.js'
import { detectClass } from './domain/class-detection.js'
import { InventoryError, SLOTS, inventoryView, planEquip, planUnequip } from './domain/inventory.js'
import { levelFromXp, levelUps, xpProgress } from './domain/levels.js'
import { QuestClaimError, planQuestClaim, questBoard } from './domain/quests.js'
import { resolveDuel } from './domain/duel.js'
import { effectiveStats, statInputs } from './domain/stats.js'
import { activeDates, currentStreak, longestStreak } from './domain/streak.js'
import { connectGithub, createFileEtagStore, resolveAuth } from './ingest/github/index.js'
import { localDate, normalizeEvents, planEntries, runSync, RULES_VERSION } from './sync/index.js'
import { openStore } from './store/index.js'

/** @typedef {import('../shared/contracts.js').Engine} Engine */

const CONFIG_FILE = 'config.json'
const ETAG_FILE = join('cache', 'github-etags.json')
const REWARD_LOOP_LIMIT = 5
const RECENT_ACTIVITY = 5

/** @returns {string} */
const systemTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

/** @param {string} timezone */
const defaultConfig = (timezone) => ({
  schemaVersion: /** @type {const} */ (1),
  username: /** @type {string|null} */ (null),
  timezone,
  scope: {
    includePrivate: false,
    repos: { mode: /** @type {'all'|'include'|'exclude'} */ ('all'), list: /** @type {string[]} */ ([]) },
  },
  backfill: { days: 90 },
  sync: { auto: false, staleAfterMinutes: 60, maxPages: 3 },
  gameplay: {
    streakActivity: /** @type {'any'|'commits'} */ ('any'),
    commitDailySoftCap: 20,
    commitDailyHardCap: 40,
    focusedAt: 7,
    maxStreakMultiplier: 2,
  },
  display: {
    color: /** @type {'auto'|'always'|'never'} */ ('auto'),
    unicode: /** @type {'auto'|'always'|'never'} */ ('auto'),
    animation: true,
    width: /** @type {'auto'|number} */ ('auto'),
  },
  // Additive (R7): UI state the CLI keeps between runs.
  ui: {
    onboarded: false,
    onboardingStep: /** @type {string|null} */ (null),
    seenBattles: /** @type {string[]} */ ([]),
    sound: true,
  },
})

/** @typedef {ReturnType<typeof defaultConfig>} Config */

const isPlain = (/** @type {unknown} */ v) => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Deep merge of a settings patch. Unknown keys and wrong types are refused, so a typo never saves silently.
 * @param {any} base @param {any} patch @param {string} [path]
 */
function mergeConfig(base, patch, path = '') {
  const out = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    const at = path ? `${path}.${key}` : key
    if (!(key in base) || key === 'schemaVersion') {
      throw new CommitQuestError('CQ_USAGE', `Unknown setting "${at}".`, {
        hint: 'Run `commitquest config` to list settings.',
      })
    }
    const current = base[key]
    if (isPlain(current) && isPlain(value)) out[key] = mergeConfig(current, value, at)
    else if (current !== null && typeof current !== 'object' && typeof current !== typeof value && key !== 'width') {
      throw new CommitQuestError('CQ_USAGE', `Setting "${at}" expects a ${typeof current}.`)
    } else out[key] = value
  }
  return out
}

/**
 * @param {{
 *   paths?: { configDir: string, dataDir: string },
 *   env?: Record<string, string|undefined>,
 *   clock?: { now(): Date },
 *   connect?: typeof connectGithub,
 *   content?: object,
 *   timezone?: string,
 * }} [options]
 * @returns {Engine}
 */
export function createRealEngine(options = {}) {
  const env = options.env ?? process.env
  const clock = options.clock ?? { now: () => new Date() }
  const home = env.CQ_HOME || join(homedir(), '.commitquest')
  const paths = options.paths ?? { configDir: home, dataDir: join(home, 'data') }
  const connect = options.connect ?? connectGithub
  const timezone = options.timezone ?? env.TZ ?? systemTimezone()
  const configFile = join(paths.configDir, CONFIG_FILE)

  /** @typedef {{ items: any[], monsters: any[], achievements: any[], classes: any[], quests: any[] }} Content */
  /** @type {Content|null} */
  let contentCache = /** @type {any} */ (options.content) ?? null
  // Loaded on first use through a variable specifier: content-loader.js is untyped JS outside the typechecked tree.
  async function ensureContent() {
    if (contentCache) return
    try {
      const specifier = '../content-loader.js'
      contentCache = /** @type {Content} */ ((await import(specifier)).loadContent())
    } catch (e) {
      throw new CommitQuestError('CQ_CONTENT_INVALID', 'Game content failed validation.', {
        details: { errors: /** @type {any} */ (e)?.errors ?? String(e) },
      })
    }
  }
  const content = () => /** @type {Content} */ (contentCache)

  /** @type {ReturnType<typeof openStore>|null} */
  let storeCache = null
  const store = () => (storeCache ??= openStore({ dataDir: paths.dataDir, clock }))

  // ------------------------------------------------------------------ config

  /** @returns {Config & { auth?: { signedOut?: boolean } }} */
  function readConfig() {
    let saved = {}
    try {
      saved = JSON.parse(readFileSync(configFile, 'utf8'))
    } catch (e) {
      if (/** @type {any} */ (e)?.code !== 'ENOENT') {
        throw new CommitQuestError('CQ_DATA_CORRUPT', `Settings file ${configFile} is unreadable.`, {
          hint: 'Fix or delete it; your game data is not affected.',
          cause: e,
        })
      }
    }
    const defaults = defaultConfig(timezone)
    // Merge leniently: a key from a newer version is kept as is, a missing one takes its default.
    return /** @type {any} */ (deepFill(defaults, saved))
  }

  /** @param {any} base @param {any} saved */
  function deepFill(base, saved) {
    if (!isPlain(saved)) return base
    const out = { ...base }
    for (const [k, v] of Object.entries(saved)) out[k] = isPlain(v) && isPlain(base[k]) ? deepFill(base[k], v) : v
    return out
  }

  /** @param {object} config */
  function writeConfig(config) {
    mkdirSync(paths.configDir, { recursive: true, mode: 0o700 })
    const tmp = `${configFile}.${process.pid}.tmp`
    writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
    renameSync(tmp, configFile)
  }

  /** @returns {Config & { auth?: { signedOut?: boolean } }} */
  function requireInit() {
    const cfg = readConfig()
    if (!cfg.username) {
      throw new CommitQuestError('CQ_NOT_INITIALIZED', 'CommitQuest is not set up yet.', {
        hint: 'Run `commitquest init` to sign in and meet your character.',
      })
    }
    return cfg
  }

  // -------------------------------------------------------------- derivation

  /**
   * Everything the DTOs need, derived from one read of the journal.
   * @param {Config} cfg
   */
  function view(cfg) {
    const { state } = store().load()
    if (!state) {
      throw new CommitQuestError('CQ_NOT_INITIALIZED', 'No game data yet.', { hint: 'Run `commitquest sync`.' })
    }
    const entries = store().entries()
    const c = content()
    const now = clock.now()
    const today = localDate(now.toISOString(), cfg.timezone)
    /** @type {Map<string, any>} */
    const activities = new Map()
    /** @type {Map<string, number>} */
    const xpByActivity = new Map()
    /** @type {Map<string, any>} */
    const battleExtras = new Map()
    for (const e of entries) {
      if (e.type === 'activity') activities.set(e.id, { id: e.id, ...e.payload })
      else if (e.type === 'xp_award' || e.type === 'xp_correction') {
        const key = e.payload.activityId
        if (key) xpByActivity.set(key, (xpByActivity.get(key) ?? 0) + e.payload.awardedXp)
        if (e.payload.entryType === 'battle') battleExtras.set(e.payload.battleId, { xp: e.payload.awardedXp })
      } else if (e.type === 'item_grant' && String(e.payload.source ?? '').startsWith('battle:')) {
        battleExtras.set(e.payload.source, { ...battleExtras.get(e.payload.source), itemId: e.payload.itemId })
      }
    }
    const list = [...activities.values()]
    const dates = activeDates(list, { streakActivity: cfg.gameplay.streakActivity })
    const streak = currentStreak(dates, today, {
      maxMultiplier: cfg.gameplay.maxStreakMultiplier,
      focusedAt: cfg.gameplay.focusedAt,
    })
    const totalXp = state.xp.total
    const { level, xp } = xpProgress(totalXp)
    const inventory = { items: state.inventory.items, equipped: state.inventory.equipped }
    const equippedItems = SLOTS.flatMap((slot) => {
      const id = inventory.equipped[slot]
      const item = id ? c.items.find((i) => i.id === id) : null
      return item ? [{ slot, itemId: item.id, stat_bonus: item.stat_bonus }] : []
    })
    const statWindow = statInputs(
      list.map((a) => ({
        kind: a.kind,
        localDate: a.localDate,
        units: a.units,
        repo: a.repository?.nameWithOwner ?? null,
        prNodeId: a.details?.prNodeId ?? null,
        coverage: a.coverage,
      })),
      { today, currentStreakDays: streak.currentDays },
    )
    // No file data comes from the events API, so there is no class evidence yet: the fallback class, provisional.
    const klass = detectClass({ classes: c.classes, touched: {}, today })
    const classDef = c.classes.find((k) => k.id === klass.classId)
    const stats = effectiveStats({
      inputs: statWindow.inputs,
      classPrimary: /** @type {any} */ (classDef?.primary_stat ?? null),
      items: equippedItems,
    })
    const counters = {
      commits: list.filter((a) => a.kind === 'commit').reduce((n, a) => n + (a.units ?? 1), 0),
      prsMerged: list.filter((a) => a.kind === 'pr_merged').length,
      reviews: list.filter((a) => a.kind === 'pr_reviewed').length,
      issuesClosed: list.filter((a) => a.kind === 'issue_closed').length,
      longestStreakDays: longestStreak(dates),
      level,
    }
    const unlocked = new Map(state.achievements.unlocked.map((a) => [a.id, a.unlockedAt]))
    return {
      state,
      entries,
      today,
      now,
      activities: list,
      xpByActivity,
      battleExtras,
      dates,
      streak,
      totalXp,
      level,
      xp,
      inventory,
      stats,
      statWindow,
      klass,
      classDef,
      counters,
      unlocked,
    }
  }

  /** @typedef {ReturnType<typeof view>} View */

  // -------------------------------------------------------------- DTO builders

  /** @param {any} i @returns {import('../shared/contracts.js').ItemDTO} */
  const itemDto = (i) => ({
    id: i.id,
    name: i.name,
    description: i.description,
    rarity: i.rarity,
    slot: i.slot,
    statBonus: { ...(i.stat_bonus ?? {}) },
    effects: [],
    flavor: i.effect ?? null,
    unique: Boolean(i.unique),
  })

  /** @param {string} id */
  function itemById(id) {
    const item = content().items.find((i) => i.id === id)
    if (!item) throw new CommitQuestError('CQ_NOT_FOUND', `No item "${id}".`)
    return item
  }

  /** @param {any} a @param {View} v @returns {import('../shared/contracts.js').AchievementDTO} */
  function achievementDto(a, v) {
    const done = v.unlocked.has(a.id)
    const p = achievementProgress(a, v.counters)
    const masked = Boolean(a.hidden) && !done
    const item = a.item_reward ? content().items.find((i) => i.id === a.item_reward || i.name === a.item_reward) : null
    return {
      id: a.id,
      name: masked ? '???' : a.name,
      description: masked ? '???' : a.description,
      hidden: Boolean(a.hidden),
      unlocked: done,
      unlockedAt: v.unlocked.get(a.id) ?? null,
      progress: masked ? { current: 0, target: 1 } : { current: p.value, target: p.target },
      reward: { xp: a.xp_reward ?? 0, itemId: item?.id ?? null },
    }
  }

  /** @param {View} v @param {Config} cfg @returns {import('../shared/contracts.js').CoverageDTO} */
  function coverageDto(v, cfg) {
    const first = v.activities.map((a) => a.occurredAt).sort()[0] ?? null
    return {
      mode: 'event',
      eventWindowDays: 90,
      backfillDays: cfg.backfill.days,
      earliestEventAt: first,
      backfillThrough: null,
      privateIncluded: cfg.scope.includePrivate,
      lastFullSyncAt: /** @type {any} */ (v.state.coverage)?.lastFullSyncAt ?? null,
      labels: { events: 'event', backfill: 'aggregate' },
    }
  }

  /** @param {View} v @param {Config} cfg @returns {import('../shared/contracts.js').CharacterDTO} */
  function characterDto(v, cfg) {
    const c = content()
    const statDto = (/** @type {'str'|'int'|'dex'|'con'} */ k) => ({
      base: v.stats[k].base,
      bonus: v.stats[k].value - v.stats[k].base,
      effective: v.stats[k].value,
    })
    const { streak } = v
    const bonus = Math.round((streak.multiplier - 1) * 100) / 100
    const recent = c.achievements
      .filter((a) => v.unlocked.has(a.id))
      .sort((a, b) => String(v.unlocked.get(b.id)).localeCompare(String(v.unlocked.get(a.id))))
      .slice(0, 3)
    const year = v.today.slice(0, 4)
    const q = Math.floor((Number(v.today.slice(5, 7)) - 1) / 3)
    const qStart = ['01-01', '04-01', '07-01', '10-01'][q]
    const qEnd = ['03-31', '06-30', '09-30', '12-31'][q]
    return {
      username: cfg.username ?? '',
      className: v.classDef?.name ?? 'Full Stack Ranger',
      classId: v.klass.classId ?? 'full-stack-ranger',
      classProvisional: v.klass.provisional,
      level: v.level,
      xp: v.xp,
      stats: { str: statDto('str'), int: statDto('int'), dex: statDto('dex'), con: statDto('con') },
      streak: {
        currentDays: streak.currentDays,
        longestDays: streak.longestDays,
        multiplier: streak.multiplier,
        lastActiveDate: streak.lastActiveDate,
        timezone: cfg.timezone,
        activeToday: streak.activeToday,
        label: streak.currentDays > 0 ? `${streak.currentDays}-day streak` : 'No streak yet',
      },
      buffs:
        streak.currentDays > 0
          ? [
              {
                id: streak.focused ? 'focused' : 'streak',
                name: streak.focused ? 'Focused' : 'Streak',
                description: `Streak bonus: +${Math.round(bonus * 100)}% XP`,
                source: 'streak',
                grantedAt: v.now.toISOString(),
                expiresAt: null,
                // R3: `xp_multiplier` value is the bonus as a fraction (0.35 = +35%).
                effects: [{ type: 'xp_multiplier', value: bonus }],
                labelOnly: true,
              },
            ]
          : [],
      equipped: SLOTS.flatMap((slot) => {
        const id = v.inventory.equipped[slot]
        const item = id ? c.items.find((i) => i.id === id) : null
        return item ? [{ slot, itemId: item.id, name: item.name, rarity: item.rarity }] : []
      }),
      achievements: {
        unlocked: v.unlocked.size,
        total: c.achievements.length,
        recent: recent.map((a) => achievementDto(a, v)),
      },
      season: { id: `${year}-Q${q + 1}`, start: `${year}-${qStart}`, end: `${year}-${qEnd}` },
      coverage: coverageDto(v, cfg),
      updatedAt: v.state.meta.updatedAt ?? v.now.toISOString(),
    }
  }

  /** @param {any} a @returns {string} */
  function activityTitle(a) {
    const d = a.details ?? {}
    switch (a.kind) {
      case 'commit':
        return `${a.units} commit${a.units === 1 ? '' : 's'}`
      case 'pr_opened':
      case 'pr_merged':
        return d.title ?? `Pull request #${d.prNumber ?? '?'}`
      case 'pr_reviewed':
        return `Reviewed pull request #${d.prNumber ?? '?'}`
      default:
        return d.title ?? `Issue #${d.issueNumber ?? '?'}`
    }
  }

  /** @param {any} a @param {View} v */
  function activityDto(a, v) {
    return {
      id: a.id,
      kind: a.kind,
      repository: a.repository?.nameWithOwner ?? 'unknown',
      title: activityTitle(a),
      occurredAt: a.occurredAt,
      localDate: a.localDate,
      xpAwarded: v.xpByActivity.get(a.id) ?? 0,
      coverage: /** @type {'event'} */ ('event'),
    }
  }

  /** @param {any} b @param {View} v @returns {import('../shared/contracts.js').BattleSummaryDTO} */
  function battleSummary(b, v) {
    const extra = v.battleExtras.get(b.id) ?? {}
    return {
      id: b.id,
      occurredAt: b.occurredAt,
      monsterName: b.monster.name,
      tier: b.monster.tier,
      outcome: b.outcome,
      pullRequestTitle: b.pullRequest?.title ?? 'Pull request',
      repository: b.pullRequest?.repository ?? 'unknown',
      xpEarned: extra.xp ?? 0,
      itemId: extra.itemId ?? null,
    }
  }

  /** @param {View} v @param {Config} cfg */
  function questDtos(v, cfg) {
    const board = questBoard({
      quests: /** @type {any} */ (content().quests).filter((/** @type {any} */ q) => q.goal),
      activities: v.activities.map((a) => ({
        kind: a.kind,
        localDate: a.localDate,
        units: a.units,
        repo: a.repository?.nameWithOwner ?? null,
      })),
      today: v.today,
      claims: v.state.quests.claims,
    })
    /** @param {any} q @returns {import('../shared/contracts.js').QuestDTO} */
    const dto = (q) => {
      const claim = v.state.quests.claims.find((c) => c.questId === q.questId && c.periodKey === q.periodKey)
      return {
        id: q.questId,
        title: q.name,
        description: q.description,
        type: q.period,
        status: q.status,
        progress: {
          current: q.progress,
          target: q.target,
          percent: Math.min(100, Math.floor((q.progress / q.target) * 100)),
        },
        objectives: [{ metric: q.counter, current: q.progress, target: q.target }],
        reward: { xp: q.xpReward, itemId: null },
        periodKey: q.periodKey,
        expiresAt: `${q.endsOn}T23:59:59.000Z`,
        claimable: q.status === 'completed',
        claimedAt: claim?.claimedAt ?? null,
      }
    }
    void cfg
    return { daily: board.daily.quests.map(dto), weekly: board.weekly.quests.map(dto) }
  }

  // ------------------------------------------------------------------ writes

  /** The player as the battle rules see them, taken from the journal before the sync runs. */
  function playerForBattle(cfg) {
    let v
    try {
      v = view(cfg)
    } catch {
      // First sync: nothing stored yet, so a level-1 character with the base stats.
      const base = effectiveStats({ inputs: { commits: 0, reviews: 0, streakDays: 0, repos: 0 } })
      return { level: 1, stats: { str: base.str.value, con: base.con.value, dex: base.dex.value } }
    }
    return { level: v.level, stats: { str: v.stats.str.value, con: v.stats.con.value, dex: v.stats.dex.value } }
  }

  /**
   * Second write of a sync, under the lock: battle rewards, achievements and quest claims. Idempotent.
   * @param {Config} cfg @param {string} runId
   */
  async function reconcile(cfg, runId) {
    const c = content()
    return store().transaction((state) => {
      if (!state) return {}
      const entries = store().entries()
      const known = new Set(entries.map((e) => e.id))
      /** @type {{ type: string, id?: string, payload: object }[]} */
      const out = []
      const push = (/** @type {typeof out} */ list) => {
        for (const e of list) {
          if (e.id && known.has(e.id)) continue
          if (e.id) known.add(e.id)
          out.push(e)
          // Keep the in-memory state in step, so later rules in this pass see what this pass grants.
          const p = /** @type {any} */ (e.payload)
          if (e.type === 'xp_award' || e.type === 'xp_correction') state.xp.total += p.awardedXp
          if (e.type === 'item_grant') {
            const owned = state.inventory.items.find((i) => i.itemId === p.itemId)
            if (owned) owned.quantity += p.quantity ?? 1
            else
              state.inventory.items.push({
                itemId: p.itemId,
                quantity: p.quantity ?? 1,
                acquiredAt: '',
                source: p.source ?? null,
              })
          }
          if (e.type === 'achievement_unlock')
            state.achievements.unlocked.push({ id: p.achievementId, unlockedAt: clock.now().toISOString() })
        }
      }
      const awardMultiplier = (/** @type {string} */ activityId) => {
        const a = entries.find((e) => e.id === `award:${activityId}:pr_merged`)
        return a?.payload.multiplier ?? 1
      }
      // 1. Battle rewards for battles whose award is still missing.
      for (const e of entries) {
        if (e.type !== 'battle' || e.payload.outcome !== 'win') continue
        if (known.has(`award:battle:${e.payload.prNodeId}`)) continue
        const planned = planBattleEntries({
          battle: /** @type {any} */ (e.payload),
          activityId: e.payload.activityId,
          inventory: state.inventory,
          items: /** @type {any} */ (c.items),
          multiplier: awardMultiplier(e.payload.activityId),
          rulesVersion: RULES_VERSION,
        })
        push(/** @type {any} */ (planned.slice(1)))
      }
      // 2. Achievements, until no new one unlocks (a reward can lift the level past another).
      /** @type {any[]} */
      const list = entries.filter((e) => e.type === 'activity').map((e) => ({ id: e.id, ...e.payload }))
      const dates = activeDates(/** @type {any} */ (list), { streakActivity: cfg.gameplay.streakActivity })
      const base = {
        commits: list.filter((a) => a.kind === 'commit').reduce((n, a) => n + (a.units ?? 1), 0),
        prsMerged: list.filter((a) => a.kind === 'pr_merged').length,
        reviews: list.filter((a) => a.kind === 'pr_reviewed').length,
        issuesClosed: list.filter((a) => a.kind === 'issue_closed').length,
        longestStreakDays: longestStreak(dates),
      }
      for (let i = 0; i < REWARD_LOOP_LIMIT; i += 1) {
        const { entries: planned } = evaluateAchievements({
          achievements: /** @type {any} */ (c.achievements),
          counters: { ...base, level: levelFromXp(state.xp.total) },
          unlocked: state.achievements.unlocked.map((a) => a.id),
          items: /** @type {any} */ (c.items),
          rulesVersion: RULES_VERSION,
        })
        if (!planned.length) break
        push(planned)
      }
      // 3. Claim today's completed quests. There is no `claim` command, so a completed quest pays out on the
      //    sync that sees it complete (a claim only exists for the current period, see planQuestClaim).
      const today = localDate(clock.now().toISOString(), cfg.timezone)
      const questActivities = list.map((a) => ({
        kind: a.kind,
        localDate: a.localDate,
        units: a.units,
        repo: a.repository?.nameWithOwner ?? null,
      }))
      const quests = /** @type {any} */ (c.quests).filter((/** @type {any} */ q) => q.goal)
      const board = questBoard({ quests, activities: questActivities, today, claims: state.quests.claims })
      for (const q of [...board.daily.quests, ...board.weekly.quests]) {
        if (q.status !== 'completed') continue
        const claims = [...state.quests.claims]
        const { entries: planned } = planQuestClaim({
          quests,
          activities: questActivities,
          today,
          claims,
          questId: q.questId,
          rulesVersion: RULES_VERSION,
        })
        push(planned)
        state.quests.claims.push({ questId: q.questId, periodKey: q.periodKey, claimedAt: '' })
      }
      return {
        entries: /** @type {any} */ (out),
        set: { coverage: { lastFullSyncAt: clock.now().toISOString() } },
        setId: `coverage:${runId}`,
      }
    })
  }

  /** @param {Config & { auth?: { signedOut?: boolean } }} cfg @param {{ includePrivate?: boolean }} o */
  async function connectLive(cfg, o) {
    if (cfg.auth?.signedOut) {
      throw new CommitQuestError('CQ_AUTH_MISSING', 'You are signed out.', { hint: 'Run `commitquest login`.' })
    }
    const etagStore = createFileEtagStore(join(paths.dataDir, ETAG_FILE))
    /** ETags are held back until the sync's write has committed (AGENTS.md: advance the cache only after the write). */
    /** @type {{ key: string, entry: any }[]} */
    const pending = []
    const etags = {
      get: (/** @type {string} */ k) => etagStore.get(k),
      set: async (/** @type {string} */ key, /** @type {any} */ entry) => void pending.push({ key, entry }),
    }
    const conn = await connect({ env, includePrivate: o.includePrivate, allowDemo: false, client: { etags } })
    if (conn.mode !== 'live') {
      throw new CommitQuestError('CQ_AUTH_MISSING', 'No GitHub token found.', {
        hint: 'Set GITHUB_TOKEN, or run `gh auth login`.',
      })
    }
    return {
      conn,
      commitEtags: async () => {
        for (const p of pending) await etagStore.set(p.key, p.entry)
      },
    }
  }

  /**
   * @param {Config & { auth?: { signedOut?: boolean } }} cfg
   * @param {import('../shared/contracts.js').SyncInput} input
   */
  async function runOneSync(cfg, input) {
    const includePrivate = input.includePrivate ?? cfg.scope.includePrivate
    const { conn, commitEtags } = await connectLive(cfg, { includePrivate })
    const c = content()
    const before = store().load().state?.xp.total ?? 0
    const battleCountBefore = store().load().state?.battles.counters
    const player = playerForBattle(cfg)
    const monsters = /** @type {any} */ (c.monsters)
    const run = await runSync({
      client: /** @type {any} */ (conn.client),
      store: /** @type {any} */ (store()),
      username: cfg.username ?? conn.viewer.login,
      timezone: cfg.timezone,
      includePrivate,
      force: input.force || input.mode === 'full',
      maxPages: cfg.sync.maxPages,
      clock,
      onProgress: /** @type {any} */ (input.onProgress),
      resolveBattle: (activity) => {
        const d = /** @type {any} */ (activity.payload.details)
        const battle = resolveBattle({
          prNodeId: d.prNodeId,
          pr: {
            additions: d.linesAdded,
            deletions: d.linesRemoved,
            changedFiles: d.filesChanged,
            reviewCount: null,
            languageDiversity: null,
          },
          player,
          monsters,
        })
        if (!battle) return null
        return {
          ...battle,
          occurredAt: activity.payload.occurredAt,
          rulesVersion: RULES_VERSION,
          pullRequest: {
            number: d.prNumber ?? 0,
            title: d.title ?? 'Pull request',
            repository: activity.payload.repository.nameWithOwner,
            nodeId: d.prNodeId,
            linesAdded: d.linesAdded ?? 0,
            linesRemoved: d.linesRemoved ?? 0,
            filesChanged: d.filesChanged ?? 0,
            languages: [],
          },
        }
      },
    })
    input.onProgress?.({ phase: 'award', message: 'Settling battle rewards and achievements', percent: 95 })
    const settled = await reconcile(cfg, run.runId)
    // Both writes are durable: now the ETag may advance.
    await commitEtags()
    void battleCountBefore
    return { run, settled, before, includePrivate }
  }

  /**
   * @param {Config} cfg
   * @param {Awaited<ReturnType<typeof runOneSync>>} r
   */
  function syncResult(cfg, r) {
    const v = view(cfg)
    const appended = r.settled.appended ?? []
    const newIds = new Set([...r.run.battles.map((/** @type {any} */ b) => b.id), ...appended.map((e) => e.id)])
    const awardedXp = v.totalXp - r.before
    const unlockedNow = appended.filter((e) => e.type === 'achievement_unlock').map((e) => e.payload.achievementId)
    const granted = appended.filter((e) => e.type === 'item_grant').map((e) => e.payload.itemId)
    const c = content()
    return {
      runId: r.run.runId,
      startedAt: r.run.startedAt,
      finishedAt: r.run.finishedAt,
      fetched: r.run.fetched,
      newActivities: r.run.newActivities,
      duplicatesSkipped: r.run.duplicatesSkipped,
      xpAwarded: awardedXp,
      levelUps: levelUps(r.before, v.totalXp),
      battles: v.state.battles.recent.filter((b) => newIds.has(b.id)).map((b) => battleSummary(b, v)),
      achievements: c.achievements.filter((a) => unlockedNow.includes(a.id)).map((a) => achievementDto(a, v)),
      items: granted.map((id) => itemDto(itemById(id))),
      questsCompleted: [],
      character: characterDto(v, cfg),
      coverage: coverageDto(v, cfg),
      // Additive: per-kind counts for the CLI's sync summary (R2).
      newByKind: countKinds(r.run.activities),
    }
  }

  /** @param {{ kind: string, units?: number }[]} activities */
  function countKinds(activities) {
    /** @type {Record<string, number>} */
    const out = {}
    for (const a of activities) out[a.kind] = (out[a.kind] ?? 0) + (a.kind === 'commit' ? (a.units ?? 1) : 1)
    return out
  }

  /** @param {unknown} e */
  const asEngineError = (e) =>
    isCommitQuestError(e)
      ? e
      : new CommitQuestError('CQ_UNKNOWN', e instanceof Error ? e.message : String(e), { cause: e })

  /** @template T @param {() => Promise<T>|T} fn @returns {Promise<T>} */
  async function guarded(fn) {
    try {
      await ensureContent()
      return await fn()
    } catch (e) {
      throw asEngineError(e)
    }
  }

  // ------------------------------------------------------------------ methods

  /** @type {any} */
  const engine = {
    apiVersion: ENGINE_API_VERSION,

    init: (input = {}) =>
      guarded(async () => {
        if (input.demo) {
          throw new CommitQuestError('CQ_USAGE', 'Demo mode is not part of the real engine.', {
            hint: 'Run `commitquest demo`, or set COMMITQUEST_ENGINE=fake.',
          })
        }
        const existing = readConfig()
        if (existing.username && !input.overwrite) {
          throw new CommitQuestError('CQ_ALREADY_INITIALIZED', `Already set up as ${existing.username}.`, {
            hint: 'Run `commitquest sync`, or pass --overwrite to start over.',
          })
        }
        if (input.overwrite) rmSync(paths.dataDir, { recursive: true, force: true })
        const includePrivate = input.includePrivate ?? false
        // Validate the token before anything is written (AGENTS.md "Auth").
        const { conn } = await connectLive({ ...existing, auth: {} }, { includePrivate })
        const username = input.username ?? conn.viewer.login
        const cfg = { ...existing, username, scope: { ...existing.scope, includePrivate }, auth: {} }
        if (input.backfillDays) cfg.backfill = { days: input.backfillDays }
        writeConfig(cfg)
        const result = await runOneSync(cfg, { onProgress: input.onProgress })
        return { ...syncResult(cfg, result), created: /** @type {const} */ (true) }
      }),

    sync: (input = {}) =>
      guarded(async () => {
        const cfg = requireInit()
        return syncResult(cfg, await runOneSync(cfg, input))
      }),

    getDashboard: () =>
      guarded(async () => {
        const cfg = requireInit()
        const v = view(cfg)
        const lastSyncAt = /** @type {any} */ (v.state.coverage)?.lastFullSyncAt ?? null
        const ageMin = lastSyncAt ? (v.now.getTime() - Date.parse(lastSyncAt)) / 60000 : Infinity
        const last = v.state.battles.recent.at(-1)
        const recent = [...v.activities]
          .sort((a, b) => (a.occurredAt < b.occurredAt ? 1 : -1))
          .slice(0, RECENT_ACTIVITY)
        return {
          character: characterDto(v, cfg),
          recentActivity: recent.map((a) => activityDto(a, v)),
          lastBattle: last ? battleSummary(last, v) : null,
          quests: questDtos(v, cfg),
          sync: {
            lastSyncAt,
            stale: ageMin > cfg.sync.staleAfterMinutes,
            staleAfterMinutes: cfg.sync.staleAfterMinutes,
          },
          hints: v.activities.length === 0 ? ['No activity yet. Push a commit, then run `commitquest sync`.'] : [],
        }
      }),

    getProfile: () =>
      guarded(async () => {
        const cfg = requireInit()
        return characterDto(view(cfg), cfg)
      }),

    getStats: () =>
      guarded(async () => {
        const cfg = requireInit()
        const v = view(cfg)
        const labels = { str: 'Strength', int: 'Intellect', dex: 'Dexterity', con: 'Constitution' }
        const t = v.activities
        return {
          stats: /** @type {const} */ (['str', 'int', 'dex', 'con']).map((key) => ({
            key,
            label: labels[key],
            value: v.stats[key].value,
            base: v.stats[key].base,
            bonus: v.stats[key].value - v.stats[key].base,
            formula: v.stats[key].formula,
            inputs: { [v.stats[key].input.name]: v.stats[key].input.value },
            descriptor: `${v.stats[key].input.name}: ${v.stats[key].input.value}`,
          })),
          totals: {
            commits: v.counters.commits,
            prsOpened: t.filter((a) => a.kind === 'pr_opened').length,
            prsMerged: v.counters.prsMerged,
            reviews: v.counters.reviews,
            issuesClosed: v.counters.issuesClosed,
            repos: new Set(t.map((a) => a.repository?.nameWithOwner)).size,
            xp: v.totalXp,
            battlesWon: v.state.battles.counters.won,
          },
          window: { from: v.statWindow.window.start, to: v.statWindow.window.end },
        }
      }),

    getStatus: () => Promise.reject(new CommitQuestError('CQ_UNKNOWN', 'getStatus is not implemented yet.')),

    listQuests: (input = {}) =>
      guarded(async () => {
        const cfg = requireInit()
        const q = questDtos(view(cfg), cfg)
        return [...q.daily, ...q.weekly].filter(
          (x) => (!input.status || x.status === input.status) && (!input.type || x.type === input.type),
        )
      }),

    getQuest: (/** @type {string} */ id) =>
      guarded(async () => {
        const cfg = requireInit()
        const q = questDtos(view(cfg), cfg)
        const found = [...q.daily, ...q.weekly].find((x) => x.id === id)
        if (!found) throw new CommitQuestError('CQ_NOT_FOUND', `Quest "${id}" is not on today's board.`)
        return found
      }),

    listInventory: () =>
      guarded(async () => {
        const cfg = requireInit()
        return inventoryDto(view(cfg))
      }),

    getItem: (/** @type {string} */ id) => guarded(async () => itemDto(itemById(id))),

    listAchievements: (input = {}) =>
      guarded(async () => {
        const cfg = requireInit()
        const v = view(cfg)
        const all = content().achievements.map((a) => achievementDto(a, v))
        return input.unlocked === undefined ? all : all.filter((a) => a.unlocked === input.unlocked)
      }),

    getAchievement: (/** @type {string} */ id) =>
      guarded(async () => {
        const cfg = requireInit()
        const a = content().achievements.find((x) => x.id === id)
        if (!a) throw new CommitQuestError('CQ_NOT_FOUND', `No achievement "${id}".`)
        return achievementDto(a, view(cfg))
      }),

    listBattles: (input = {}) =>
      guarded(async () => {
        const cfg = requireInit()
        const v = view(cfg)
        const all = [...v.state.battles.recent].reverse().filter((b) => !input.outcome || b.outcome === input.outcome)
        return all.slice(0, input.limit ?? 20).map((b) => battleSummary(b, v))
      }),

    getBattle: (/** @type {string} */ id) =>
      guarded(async () => {
        const cfg = requireInit()
        const v = view(cfg)
        const b = v.state.battles.recent.find((x) => x.id === id)
        if (!b) throw new CommitQuestError('CQ_NOT_FOUND', `No battle "${id}".`)
        return battleDto(b, v)
      }),

    claimQuest: (/** @type {any} */ input) =>
      guarded(async () => {
        const cfg = requireInit()
        const c = content()
        const quests = /** @type {any} */ (c.quests).filter((/** @type {any} */ q) => q.goal)
        const result = await store().transaction((state) => {
          if (!state) return {}
          const v = view(cfg)
          try {
            const plan = planQuestClaim({
              quests,
              activities: v.activities.map((a) => ({
                kind: a.kind,
                localDate: a.localDate,
                units: a.units,
                repo: a.repository?.nameWithOwner ?? null,
              })),
              today: v.today,
              claims: state.quests.claims,
              questId: input.questId,
              rulesVersion: RULES_VERSION,
            })
            return input.dryRun ? {} : { entries: /** @type {any} */ (plan.entries) }
          } catch (e) {
            if (e instanceof QuestClaimError) {
              throw new CommitQuestError(
                e.reason === 'not-on-board' ? 'CQ_NOT_FOUND' : 'CQ_STATE_CONFLICT',
                e.message,
                { details: e.details },
              )
            }
            throw e
          }
        })
        void result
        return engine.getQuest(input.questId)
      }),

    equipItem: (/** @type {any} */ input) =>
      guarded(async () => {
        const cfg = requireInit()
        await store().transaction((state) => {
          if (!state) return {}
          try {
            const plan = planEquip({
              inventory: state.inventory,
              catalog: /** @type {any} */ (content().items),
              itemId: input.itemId,
              slot: input.slot,
            })
            return { entries: withOpId(plan.entries) }
          } catch (e) {
            throw inventoryError(e)
          }
        })
        return inventoryDto(view(cfg))
      }),

    unequipItem: (/** @type {any} */ input) =>
      guarded(async () => {
        const cfg = requireInit()
        await store().transaction((state) => {
          if (!state) return {}
          try {
            return { entries: withOpId(planUnequip({ inventory: state.inventory, slot: input.slot }).entries) }
          } catch (e) {
            throw inventoryError(e)
          }
        })
        return inventoryDto(view(cfg))
      }),

    auth: {
      status: () =>
        guarded(async () => {
          const cfg = readConfig()
          if (cfg.auth?.signedOut) return noAuth(cfg.username)
          const auth = await resolveAuth({ env, allowDemo: true })
          if (!auth.token) return noAuth(cfg.username)
          return {
            authenticated: true,
            method: /** @type {'env'|'keychain'|'gh'} */ (auth.source === 'prompt' ? 'env' : auth.source),
            username: cfg.username,
            scopes: [],
            rateLimit: null,
          }
        }),
      login: () =>
        guarded(async () => {
          const cfg = readConfig()
          // Validates the token against GitHub (getViewer) before anything is saved.
          const { conn } = await connectLive({ ...cfg, auth: {} }, { includePrivate: cfg.scope.includePrivate })
          const next = { ...cfg, auth: {}, username: cfg.username ?? conn.viewer.login }
          writeConfig(next)
          return {
            authenticated: true,
            method: /** @type {'env'|'keychain'|'gh'} */ (conn.source === 'prompt' ? 'env' : conn.source),
            username: next.username,
            scopes: conn.viewer.scopes ?? [],
            rateLimit: null,
          }
        }),
      // Tokens live in the environment, the keychain or `gh`, none of which CommitQuest owns, so signing out
      // only stops using them until the next login.
      logout: () =>
        guarded(async () => {
          const cfg = readConfig()
          writeConfig({ ...cfg, auth: { signedOut: true } })
          return noAuth(cfg.username)
        }),
    },

    getConfig: () =>
      guarded(async () => {
        const { auth: _auth, ...cfg } = readConfig()
        return cfg
      }),

    updateConfig: (/** @type {any} */ patch) =>
      guarded(async () => {
        if (!isPlain(patch)) throw new CommitQuestError('CQ_USAGE', 'A settings patch must be an object.')
        const current = readConfig()
        const { auth, ...rest } = current
        const merged = mergeConfig(rest, patch)
        writeConfig({ ...merged, ...(auth ? { auth } : {}) })
        return merged
      }),

    doctor: () =>
      guarded(async () => {
        const cfg = readConfig()
        const auth = await engine.auth.status()
        let lastSeq = 0
        let journalBytes = 0
        try {
          lastSeq = store().load().state?.meta.lastSeq ?? 0
          journalBytes = readdirSync(paths.dataDir)
            .filter((f) => /^journal.*\.jsonl$/.test(f))
            .reduce((n, f) => n + statSync(join(paths.dataDir, f)).size, 0)
        } catch {
          /* no data yet */
        }
        return {
          ok: auth.authenticated,
          checks: [
            {
              id: 'auth',
              status: auth.authenticated ? 'pass' : 'fail',
              message: auth.authenticated ? `Token via ${auth.method}` : 'No GitHub token',
              ...(auth.authenticated ? {} : { hint: 'Set GITHUB_TOKEN or run `gh auth login`.' }),
            },
            {
              id: 'init',
              status: cfg.username ? 'pass' : 'warn',
              message: cfg.username ? `Set up as ${cfg.username}` : 'Not set up yet',
            },
          ],
          environment: {
            node: process.version,
            os: process.platform,
            terminal: env.TERM ?? 'unknown',
            color: true,
            unicode: true,
            tty: Boolean(process.stdout.isTTY),
          },
          auth: { method: auth.method, ...(auth.username ? { username: auth.username } : {}) },
          rateLimit: { limit: 0, remaining: 0, resetAt: null, resource: 'core' },
          storage: { dataDir: paths.dataDir, configDir: paths.configDir, writable: true, journalBytes, lastSeq },
          coverage: {
            mode: 'event',
            eventWindowDays: 90,
            backfillDays: cfg.backfill.days,
            earliestEventAt: null,
            backfillThrough: null,
            privateIncluded: cfg.scope.includePrivate,
            lastFullSyncAt: null,
            labels: { events: 'event', backfill: 'aggregate' },
          },
        }
      }),

    exportData: () =>
      guarded(async () => {
        requireInit()
        const entries = store().entries()
        const path = join(paths.configDir, `export-${clock.now().toISOString().replace(/[:.]/g, '-')}.json`)
        const body = JSON.stringify({ exportedAt: clock.now().toISOString(), entries }, null, 2)
        writeFileSync(path, body, { mode: 0o600 })
        return { path, bytes: Buffer.byteLength(body), createdAt: clock.now().toISOString() }
      }),

    /**
     * Additive (online duels): two GitHub users fight on their public activity over one shared window. Read-only:
     * nothing is written to the journal, and neither side's private data or equipment takes part. The result is a
     * pure function of the two logins and the window, so anyone can replay it (domain/duel.js).
     * @param {{ opponent: string, challenger?: string, windowDays?: number }} input
     */
    duel: (input) =>
      guarded(async () => {
        const cfg = readConfig()
        if (!isPlain(input) || typeof input.opponent !== 'string' || !input.opponent.trim()) {
          throw new CommitQuestError('CQ_USAGE', 'Name a GitHub user to duel.', {
            hint: 'commitquest duel <github-user>',
          })
        }
        const days = input.windowDays ?? 30
        if (!Number.isInteger(days) || days < 1 || days > 90) {
          throw new CommitQuestError('CQ_USAGE', 'The duel window is 1 to 90 days.')
        }
        const { conn } = await connectLive({ ...cfg, auth: {} }, { includePrivate: false })
        const challenger = (input.challenger ?? cfg.username ?? conn.viewer.login).trim()
        const opponent = input.opponent.trim().replace(/^@/, '')
        if (challenger.toLowerCase() === opponent.toLowerCase()) {
          throw new CommitQuestError('CQ_USAGE', 'A duel needs two different players.')
        }
        // UTC for both, so neither side's time zone decides which day an activity falls on.
        const to = localDate(clock.now().toISOString(), 'UTC')
        const from = localDate(new Date(clock.now().getTime() - (days - 1) * 86400000).toISOString(), 'UTC')
        const profiles = []
        for (const login of [challenger, opponent]) {
          profiles.push(await duelProfile(conn.client, login, { from, to, days }))
        }
        const [a, b] = profiles
        const fight = resolveDuel({
          a: { login: a.login, level: a.level, stats: a.stats },
          b: { login: b.login, level: b.level, stats: b.stats },
          windowEnd: to,
        })
        const evidence = new Map(profiles.map((p) => [p.login, p]))
        return {
          window: { from, to, days },
          challenger: a.login,
          complete: profiles.every((p) => p.complete),
          ...fight,
          fighters: fight.fighters.map((f) => ({ ...f, ...evidence.get(f.login)?.evidence })),
        }
      }),

    /**
     * Additive (R4): activity beyond the dashboard's five, with the PR/issue number and what the activity did.
     * @param {{ limit?: number }} [input]
     */
    listActivity: (input = {}) =>
      guarded(async () => {
        const cfg = requireInit()
        const v = view(cfg)
        const battleIds = new Set(v.state.battles.recent.map((b) => b.activityId))
        return [...v.activities]
          .sort((a, b) => (a.occurredAt < b.occurredAt ? 1 : -1))
          .slice(0, input.limit ?? 20)
          .map((a) => ({
            ...activityDto(a, v),
            ref:
              (a.details?.prNumber ?? a.details?.issueNumber)
                ? `#${a.details.prNumber ?? a.details.issueNumber}`
                : null,
            effect: battleIds.has(a.id) ? 'boss' : null,
          }))
      }),
  }

  /**
   * A fighter from public events only, rated with the same XP and stat rules as a player's own character.
   * @param {any} client @param {string} login @param {{ from: string, to: string, days: number }} window
   */
  async function duelProfile(client, login, window) {
    const fetched = await client.listEvents({ username: login, includePrivate: false, maxPages: 3, etag: '' })
    const { activities } = normalizeEvents(fetched.events, { username: login, timezone: 'UTC' })
    const inWindow = activities.filter((a) => a.payload.localDate >= window.from && a.payload.localDate <= window.to)
    const plan = planEntries(inWindow, [], {})
    const xp = plan.awards.reduce((sum, a) => sum + a.payload.awardedXp, 0)
    const list = inWindow.map((a) => ({ ...a.payload, id: a.id }))
    const dates = activeDates(/** @type {any} */ (list))
    const streak = currentStreak(dates, window.to)
    const { inputs } = statInputs(
      list.map((a) => ({
        kind: a.kind,
        localDate: a.localDate,
        units: a.units,
        repo: a.repository?.nameWithOwner ?? null,
        prNodeId: a.details?.prNodeId ?? null,
      })),
      { today: window.to, currentStreakDays: streak.currentDays, windowDays: window.days },
    )
    const stats = effectiveStats({ inputs })
    // Use GitHub's own capitalisation when the activity shows it.
    const shown = fetched.events.find((e) => e.actor?.toLowerCase() === login.toLowerCase())?.actor ?? login
    // The events API keeps the newest ~300 events: a very active user's window can be cut short.
    const oldest = fetched.events.reduce((min, e) => (e.createdAt < min ? e.createdAt : min), '9999')
    const complete = !(fetched.events.length >= 300 && localDate(oldest, 'UTC') > window.from)
    return {
      login: shown,
      level: levelFromXp(xp),
      stats: { str: stats.str.value, con: stats.con.value, dex: stats.dex.value },
      complete,
      evidence: {
        xp,
        activities: list.length,
        activeDays: dates.size,
        streakDays: streak.currentDays,
        int: stats.int.value,
      },
    }
  }

  /** @param {View} v @returns {import('../shared/contracts.js').InventoryDTO} */
  function inventoryDto(v) {
    const c = content()
    const view_ = inventoryView(/** @type {any} */ (v.inventory))
    const find = (/** @type {string} */ id) => c.items.find((i) => i.id === id)
    return {
      items: v.inventory.items.flatMap((o) => {
        const item = find(o.itemId)
        if (!item) return []
        const slot = SLOTS.find((s) => v.inventory.equipped[s] === o.itemId) ?? null
        return [
          {
            item: itemDto(item),
            quantity: o.quantity,
            acquiredAt: o.acquiredAt,
            equippedIn: slot,
            source: o.source ?? 'unknown',
          },
        ]
      }),
      equipped: /** @type {any} */ (
        Object.fromEntries(
          SLOTS.map((s) => [s, v.inventory.equipped[s] ? itemDto(find(v.inventory.equipped[s]) ?? {}) : null]),
        )
      ),
      slots: [...SLOTS],
      capacity: 50,
      used: view_.items.length + view_.stash.length,
    }
  }

  /** @param {any} b @param {View} v @returns {import('../shared/contracts.js').BattleDTO} */
  function battleDto(b, v) {
    const extra = v.battleExtras.get(b.id) ?? {}
    /** @type {import('../shared/contracts.js').BattleDTO['rounds']} */
    const rounds = []
    let hp = b.player.maxHp
    for (const r of b.rounds) {
      rounds.push({
        n: rounds.length + 1,
        attacker: 'player',
        damage: r.playerDamage,
        crit: Boolean(r.crit),
        playerHp: hp,
        monsterHp: r.monsterHp,
        text: `You hit ${b.monster.name} for ${r.playerDamage}${r.crit ? ' (critical!)' : ''}`,
      })
      if (r.monsterDamage > 0) {
        hp = r.playerHp
        rounds.push({
          n: rounds.length + 1,
          attacker: 'monster',
          damage: r.monsterDamage,
          crit: false,
          playerHp: r.playerHp,
          monsterHp: r.monsterHp,
          text: `${b.monster.name} hits you for ${r.monsterDamage}`,
        })
      }
    }
    const pr = b.pullRequest ?? {}
    const score = challengeScore({
      additions: pr.linesAdded,
      deletions: pr.linesRemoved,
      changedFiles: pr.filesChanged,
    })
    return {
      id: b.id,
      occurredAt: b.occurredAt,
      pullRequest: {
        number: pr.number ?? 0,
        title: pr.title ?? 'Pull request',
        repository: pr.repository ?? 'unknown',
        nodeId: pr.nodeId ?? b.prNodeId,
        linesAdded: pr.linesAdded ?? 0,
        linesRemoved: pr.linesRemoved ?? 0,
        filesChanged: pr.filesChanged ?? 0,
        languages: pr.languages ?? [],
      },
      challenge: {
        score: b.challenge?.score ?? score.score,
        tier: b.challenge?.tier ?? score.tier,
        factors: {
          size: b.challenge?.inputs?.linesChanged ?? 0,
          files: b.challenge?.inputs?.filesChanged ?? 0,
          reviews: b.challenge?.inputs?.reviewCount ?? 0,
          languageDiversity: b.challenge?.inputs?.languageDiversity ?? 0,
        },
      },
      monster: { id: b.monster.id, name: b.monster.name, tier: b.monster.tier, maxHp: b.monster.hp },
      player: { maxHp: b.player.maxHp, attack: b.player.atk, defense: b.player.def, critChance: b.player.critPct },
      rounds,
      outcome: b.outcome,
      rewards: { xp: extra.xp ?? 0, itemId: extra.itemId ?? null, achievementIds: [] },
      seed: b.seed,
      rulesVersion: b.combatRulesVersion ?? 1,
    }
  }

  /**
   * Equip changes are state changes, not facts, so the same change may repeat (A, B, A). Each gets a fresh id,
   * made once here and kept for any retry of this call by the store (domain planEquip leaves the id to the engine).
   * @param {{ type: string, id?: string, payload: object }[]} entries
   * @returns {any}
   */
  const withOpId = (entries) => entries.map((e) => ({ ...e, id: e.id ?? `equip:${randomUUID()}` }))

  /** @param {unknown} e */
  function inventoryError(e) {
    if (e instanceof InventoryError) {
      return new CommitQuestError(e.reason === 'unknown-item' ? 'CQ_NOT_FOUND' : 'CQ_STATE_CONFLICT', e.message, {
        details: e.details,
      })
    }
    return e
  }

  /** @param {string|null} username */
  function noAuth(username) {
    return { authenticated: false, method: /** @type {const} */ ('none'), username, scopes: [], rateLimit: null }
  }

  return /** @type {Engine} */ (engine)
}
