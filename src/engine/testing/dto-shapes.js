// @ts-check
/**
 * Runtime shapes for the engine DTOs in src/shared/contracts.js, used by the
 * contract suite to check that every method returns what the typedefs promise.
 * A small structural checker, not a general schema library; a schema library can
 * replace it later without changing the suite.
 *
 * Spec language:
 *   'string' | 'number' | 'integer' | 'boolean' | 'date' | 'date-time' | 'object' | 'any'
 *   nullable(spec)   oneOf(...values)   arrayOf(spec)   record(spec, keys?)
 *   { key: spec, 'optional?': spec }   (objects reject unknown keys)
 */
import {
  AUTH_METHODS,
  BATTLE_OUTCOMES,
  QUEST_STATUSES,
  RARITIES,
  SLOTS,
  STAT_KEYS,
  STATUS_PERIODS,
} from '../../shared/event-kinds.js'
import { EXIT_CODES } from '../../shared/errors.js'

const NULLABLE = Symbol('nullable')
const ONE_OF = Symbol('oneOf')
const ARRAY = Symbol('array')
const RECORD = Symbol('record')
const ANY_OF = Symbol('anyOf')

/** @param {any} spec */
export const nullable = (spec) => ({ [NULLABLE]: spec })
/** @param {...unknown} values */
export const oneOf = (...values) => ({ [ONE_OF]: values })
/** @param {any} spec */
export const arrayOf = (spec) => ({ [ARRAY]: spec })
/** @param {any} spec @param {readonly string[]} [keys] */
export const record = (spec, keys) => ({ [RECORD]: { spec, keys } })
/** A value that fits at least one of the shapes. @param {...any} specs */
export const anyOf = (...specs) => ({ [ANY_OF]: specs })

const DATE = /^\d{4}-\d{2}-\d{2}$/
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/

/**
 * @param {unknown} value @param {any} spec @param {string} [path]
 * @returns {string[]} problems, empty when the value fits
 */
export function checkShape(value, spec, path = '$') {
  const bad = (/** @type {string} */ want) => [
    `${path}: expected ${want}, got ${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}`,
  ]
  if (typeof spec === 'string') {
    switch (spec) {
      case 'any':
        return value === undefined ? bad('a value') : []
      case 'object':
        return typeof value === 'object' && value !== null && !Array.isArray(value) ? [] : bad('object')
      case 'string':
        return typeof value === 'string' ? [] : bad('string')
      case 'number':
        return typeof value === 'number' && Number.isFinite(value) ? [] : bad('finite number')
      case 'integer':
        return Number.isInteger(value) ? [] : bad('integer')
      case 'boolean':
        return typeof value === 'boolean' ? [] : bad('boolean')
      case 'date':
        return typeof value === 'string' && DATE.test(value) ? [] : bad('YYYY-MM-DD date')
      case 'date-time':
        return typeof value === 'string' && DATE_TIME.test(value) && !Number.isNaN(Date.parse(value))
          ? []
          : bad('ISO date-time')
      default:
        throw new TypeError(`Unknown shape ${spec}`)
    }
  }
  if (spec[NULLABLE] !== undefined) return value === null ? [] : checkShape(value, spec[NULLABLE], path)
  if (spec[ANY_OF]) {
    const fits = spec[ANY_OF].some((/** @type {any} */ inner) => checkShape(value, inner, path).length === 0)
    return fits ? [] : bad('a value of the declared types')
  }
  if (spec[ONE_OF]) return spec[ONE_OF].includes(value) ? [] : bad(`one of ${JSON.stringify(spec[ONE_OF])}`)
  if (spec[ARRAY]) {
    if (!Array.isArray(value)) return bad('array')
    return value.flatMap((v, i) => checkShape(v, spec[ARRAY], `${path}[${i}]`))
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return bad('object')
  if (spec[RECORD]) {
    const { spec: inner, keys } = spec[RECORD]
    const entries = Object.entries(value)
    const problems = entries.flatMap(([k, v]) => [
      ...(keys && !keys.includes(k) ? [`${path}.${k}: unexpected key`] : []),
      ...checkShape(v, inner, `${path}.${k}`),
    ])
    return problems
  }
  const problems = []
  const allowed = new Set()
  for (const [rawKey, inner] of Object.entries(spec)) {
    const optional = rawKey.endsWith('?')
    const key = optional ? rawKey.slice(0, -1) : rawKey
    allowed.add(key)
    const v = /** @type {Record<string, unknown>} */ (value)[key]
    if (v === undefined) {
      if (!optional) problems.push(`${path}.${key}: missing`)
      continue
    }
    problems.push(...checkShape(v, inner, `${path}.${key}`))
  }
  for (const key of Object.keys(value)) if (!allowed.has(key)) problems.push(`${path}.${key}: unexpected key`)
  return problems
}

const slot = oneOf(...SLOTS)
const rarity = oneOf(...RARITIES)
const statKey = oneOf(...STAT_KEYS)
const authMethod = oneOf(...AUTH_METHODS)
const progress = { current: 'integer', target: 'integer' }

const CoverageDTO = {
  mode: oneOf('event', 'aggregate'),
  eventWindowDays: 'integer',
  backfillDays: 'integer',
  earliestEventAt: nullable('date-time'),
  backfillThrough: nullable('date'),
  privateIncluded: 'boolean',
  lastFullSyncAt: nullable('date-time'),
  labels: { events: oneOf('event'), backfill: oneOf('aggregate') },
  'demo?': 'boolean', // set by `init({ demo: true })`
}

const BuffDTO = {
  id: 'string',
  name: 'string',
  description: 'string',
  source: oneOf('streak', 'item', 'quest', 'system'),
  grantedAt: 'date-time',
  expiresAt: nullable('date-time'),
  effects: arrayOf({ type: 'string', 'stat?': nullable(statKey), 'value?': 'number' }),
  labelOnly: 'boolean',
}

const AchievementDTO = {
  id: 'string',
  name: 'string',
  description: 'string',
  hidden: 'boolean',
  unlocked: 'boolean',
  unlockedAt: nullable('date-time'),
  progress,
  reward: { xp: 'integer', itemId: nullable('string') },
}

const BattleSummaryDTO = {
  id: 'string',
  occurredAt: 'date-time',
  monsterName: 'string',
  tier: oneOf('easy', 'medium', 'hard', 'boss'),
  outcome: oneOf(...BATTLE_OUTCOMES),
  pullRequestTitle: 'string',
  repository: 'string',
  xpEarned: 'integer',
  itemId: nullable('string'),
}

const StreakDTO = {
  currentDays: 'integer',
  longestDays: 'integer',
  multiplier: 'number',
  lastActiveDate: nullable('date'),
  timezone: 'string',
  activeToday: 'boolean',
  label: 'string',
}

const statValue = { base: 'number', bonus: 'number', effective: 'number' }

const CharacterDTO = {
  username: 'string',
  className: 'string',
  classId: 'string',
  classProvisional: 'boolean',
  level: 'integer',
  xp: {
    total: 'integer',
    currentLevelXp: 'integer',
    nextLevelXp: 'integer',
    intoLevel: 'integer',
    span: 'integer',
    percent: 'number',
  },
  stats: { str: statValue, int: statValue, dex: statValue, con: statValue },
  streak: StreakDTO,
  buffs: arrayOf(BuffDTO),
  equipped: arrayOf({ slot, itemId: 'string', name: 'string', rarity }),
  achievements: { unlocked: 'integer', total: 'integer', recent: arrayOf(AchievementDTO) },
  season: { id: 'string', start: 'date', end: 'date' },
  coverage: CoverageDTO,
  updatedAt: 'date-time',
}

const QuestDTO = {
  id: 'string',
  title: 'string',
  description: 'string',
  type: 'string',
  status: oneOf(...QUEST_STATUSES),
  progress: { current: 'number', target: 'number', percent: 'number' },
  objectives: arrayOf({ metric: 'string', current: 'number', target: 'number' }),
  reward: { xp: 'integer', itemId: nullable('string') },
  periodKey: 'string',
  expiresAt: nullable('date-time'),
  claimable: 'boolean',
  claimedAt: nullable('date-time'),
}

const ActivitySummaryDTO = {
  id: 'string',
  kind: 'string',
  repository: 'string',
  title: 'string',
  occurredAt: 'date-time',
  localDate: 'date',
  xpAwarded: 'integer',
  coverage: oneOf('event', 'aggregate'),
}

const ItemDTO = {
  id: 'string',
  name: 'string',
  description: 'string',
  rarity,
  slot,
  statBonus: record('number', STAT_KEYS),
  effects: arrayOf('object'),
  flavor: nullable('string'),
  unique: 'boolean',
}

const RateLimitDTO = { limit: 'integer', remaining: 'integer', resetAt: nullable('date-time'), resource: 'string' }

const SyncResult = {
  runId: 'string',
  startedAt: 'date-time',
  finishedAt: 'date-time',
  fetched: { events: 'integer', contributionDays: 'integer', pages: 'integer' },
  newActivities: 'integer',
  duplicatesSkipped: 'integer',
  xpAwarded: 'integer',
  levelUps: arrayOf({ from: 'integer', to: 'integer' }),
  battles: arrayOf(BattleSummaryDTO),
  achievements: arrayOf(AchievementDTO),
  items: arrayOf(ItemDTO),
  questsCompleted: arrayOf(QuestDTO),
  character: CharacterDTO,
  coverage: CoverageDTO,
}

const statusTotals = {
  commits: 'integer',
  prsOpened: 'integer',
  prsMerged: 'integer',
  reviews: 'integer',
  issuesOpened: 'integer',
  issuesClosed: 'integer',
  repos: 'integer',
  xpEarned: 'integer',
  battlesWon: 'integer',
  battlesLost: 'integer',
  questsCompleted: 'integer',
}

/** Shapes keyed by the typedef name in src/shared/contracts.js. */
export const SHAPES = Object.freeze({
  CoverageDTO,
  AchievementDTO,
  BattleSummaryDTO,
  CharacterDTO,
  QuestDTO,
  ItemDTO,
  SyncResult,
  InitResult: { ...SyncResult, created: oneOf(true) },
  DashboardDTO: {
    character: CharacterDTO,
    recentActivity: arrayOf(ActivitySummaryDTO),
    lastBattle: nullable(BattleSummaryDTO),
    quests: { daily: arrayOf(QuestDTO), weekly: arrayOf(QuestDTO) },
    sync: { lastSyncAt: nullable('date-time'), stale: 'boolean', staleAfterMinutes: 'integer' },
    hints: arrayOf('string'),
  },
  InventoryDTO: {
    items: arrayOf({
      item: ItemDTO,
      quantity: 'integer',
      acquiredAt: 'date-time',
      equippedIn: nullable(slot),
      source: 'string',
    }),
    equipped: Object.fromEntries(SLOTS.map((name) => [name, nullable(ItemDTO)])), // every slot is required
    slots: arrayOf(slot),
    capacity: 'integer',
    used: 'integer',
  },
  BattleDTO: {
    id: 'string',
    occurredAt: 'date-time',
    pullRequest: {
      number: 'integer',
      title: 'string',
      repository: 'string',
      nodeId: 'string',
      linesAdded: 'integer',
      linesRemoved: 'integer',
      filesChanged: 'integer',
      languages: arrayOf('string'),
    },
    challenge: {
      score: 'number',
      tier: 'string',
      factors: { size: 'number', files: 'number', reviews: 'number', languageDiversity: 'number' },
    },
    monster: { id: 'string', name: 'string', tier: 'string', maxHp: 'integer' },
    player: { maxHp: 'integer', attack: 'number', defense: 'number', critChance: 'number' },
    rounds: arrayOf({
      n: 'integer',
      attacker: oneOf('player', 'monster'),
      damage: 'number',
      crit: 'boolean',
      playerHp: 'number',
      monsterHp: 'number',
      text: 'string',
    }),
    outcome: oneOf(...BATTLE_OUTCOMES),
    rewards: { xp: 'integer', itemId: nullable('string'), achievementIds: arrayOf('string') },
    seed: 'integer',
    rulesVersion: 'integer',
  },
  StatsDTO: {
    stats: arrayOf({
      key: statKey,
      label: 'string',
      value: 'number',
      base: 'number',
      bonus: 'number',
      formula: 'string',
      inputs: record('number'),
      descriptor: 'string',
    }),
    totals: {
      commits: 'integer',
      prsOpened: 'integer',
      prsMerged: 'integer',
      reviews: 'integer',
      issuesClosed: 'integer',
      repos: 'integer',
      xp: 'integer',
      battlesWon: 'integer',
    },
    window: { from: 'date', to: 'date' },
  },
  StatusDTO: {
    period: { from: 'date', to: 'date', label: oneOf(...STATUS_PERIODS) },
    totals: statusTotals,
    deltas: nullable(record('number')),
    streak: StreakDTO,
    level: 'integer',
    coverage: CoverageDTO,
    generatedAt: 'date-time',
  },
  AuthStatusDTO: {
    authenticated: 'boolean',
    method: authMethod,
    username: nullable('string'),
    scopes: arrayOf('string'),
    rateLimit: nullable(RateLimitDTO),
  },
  DoctorReport: {
    ok: 'boolean',
    checks: arrayOf({ id: 'string', status: oneOf('pass', 'warn', 'fail'), message: 'string', 'hint?': 'string' }),
    environment: {
      node: 'string',
      os: 'string',
      terminal: 'string',
      color: anyOf('boolean', 'string'),
      unicode: 'boolean',
      tty: 'boolean',
    },
    auth: { method: authMethod, 'username?': 'string', 'scopes?': arrayOf('string') },
    rateLimit: RateLimitDTO,
    storage: {
      dataDir: 'string',
      configDir: 'string',
      writable: 'boolean',
      journalBytes: 'integer',
      lastSeq: 'integer',
    },
    coverage: CoverageDTO,
  },
  ConfigDTO: {
    schemaVersion: oneOf(1),
    username: nullable('string'),
    timezone: 'string',
    scope: {
      includePrivate: 'boolean',
      repos: { mode: oneOf('all', 'include', 'exclude'), list: arrayOf('string') },
    },
    backfill: { days: 'integer' },
    sync: { auto: 'boolean', staleAfterMinutes: 'integer', maxPages: 'integer' },
    gameplay: {
      streakActivity: oneOf('any', 'commits'),
      commitDailySoftCap: 'integer',
      commitDailyHardCap: 'integer',
      focusedAt: 'integer',
      maxStreakMultiplier: 'number',
    },
    display: {
      color: oneOf('auto', 'always', 'never'),
      unicode: oneOf('auto', 'always', 'never'),
      animation: 'boolean',
      width: anyOf(oneOf('auto'), 'number'),
    },
    'ui?': {
      onboarded: 'boolean',
      onboardingStep: nullable('string'),
      seenBattles: arrayOf('string'),
      'sound?': 'boolean',
    },
  },
  ExportResult: { path: 'string', bytes: 'integer', createdAt: 'date-time' },
  ErrorDTO: {
    code: oneOf(...Object.keys(EXIT_CODES)),
    message: 'string',
    'hint?': 'string',
    'details?': 'object',
    exitCode: 'integer',
  },
})
