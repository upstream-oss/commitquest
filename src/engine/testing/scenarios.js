// @ts-check
/**
 * Deterministic in-memory fixtures for the fake engine.
 * Every value is derived from the scenario name and the injected clock, so the
 * same scenario produces the same data on every run and every machine.
 *
 * The numbers are illustrative, not game rules. The real rules are owned by the
 * engine (#32, #34); only the level curve follows the canonical formula so the
 * UI renders believable progress bars.
 */
import { SLOTS } from '../../shared/event-kinds.js'

/** @typedef {import('../../shared/contracts.js').ItemDTO} ItemDTO */
/** @typedef {import('../../shared/contracts.js').BattleDTO} BattleDTO */
/** @typedef {import('../../shared/contracts.js').ConfigDTO} ConfigDTO */
/** @typedef {import('../../shared/event-kinds.js').Slot} Slot */
/** @typedef {import('../../shared/event-kinds.js').StatKey} StatKey */

export const SCENARIOS = Object.freeze(['new', 'mid-game', 'end-game', 'corrupt'])
export const DEFAULT_NOW = '2026-12-07T12:00:00.000Z'
export const MAX_LEVEL = 99
export const USERNAME = 'octo-dev'

/** Total XP needed to reach `level`: round(100 * (level - 1)^1.5). */
export function xpForLevel(level) {
  return Math.round(100 * Math.pow(Math.max(1, level) - 1, 1.5))
}

/** Highest level whose threshold is <= `totalXp`, capped at 99. */
export function levelForXp(totalXp) {
  let level = 1
  while (level < MAX_LEVEL && xpForLevel(level + 1) <= totalXp) level += 1
  return level
}

/** The `CharacterDTO.xp` block for a total. */
export function xpProgress(totalXp) {
  const level = levelForXp(totalXp)
  const currentLevelXp = xpForLevel(level)
  const nextLevelXp = level >= MAX_LEVEL ? currentLevelXp : xpForLevel(level + 1)
  const span = nextLevelXp - currentLevelXp
  const intoLevel = totalXp - currentLevelXp
  const percent = span === 0 ? 100 : Math.min(100, Math.floor((intoLevel / span) * 100))
  return { level, xp: { total: totalXp, currentLevelXp, nextLevelXp, intoLevel, span, percent } }
}

const DAY_MS = 86_400_000

/** @param {Date} date */
export function isoDate(date) {
  return date.toISOString().slice(0, 10)
}

/** @param {Date} date @param {number} days */
export function addDays(date, days) {
  return new Date(date.getTime() + days * DAY_MS)
}

/** ISO-8601 week key such as `2026-W50` (UTC, Monday-based). @param {Date} date */
export function isoWeekKey(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const weekday = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - weekday)
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1)
  const week = Math.ceil(((d.getTime() - yearStart) / DAY_MS + 1) / 7)
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

/** Start of the next UTC day. @param {Date} date */
export function endOfDay(date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1))
}

/** Start of the next ISO week (UTC Monday). @param {Date} date */
export function endOfWeek(date) {
  const weekday = date.getUTCDay() || 7
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 8 - weekday))
}

/** @param {string} id @param {string} name @param {ItemDTO['rarity']} rarity @param {Slot} slot @param {Partial<Record<StatKey, number>>} statBonus @param {string} description */
function item(id, name, rarity, slot, statBonus, description, unique = false) {
  return { id, name, description, rarity, slot, statBonus, effects: [], flavor: null, unique }
}

/** Item names come from data/items; slots and bonuses are fake-engine values. @type {Readonly<Record<string, ItemDTO>>} */
export const ITEMS = Object.freeze({
  'stack-trace-compass': item(
    'stack-trace-compass',
    'Stack Trace Compass',
    'uncommon',
    'weapon',
    { str: 2 },
    'Points straight at the line that threw.',
  ),
  'parser-prism': item(
    'parser-prism',
    'Parser Prism',
    'rare',
    'weapon',
    { int: 3 },
    'Splits tangled input into clean tokens.',
  ),
  'lockfile-buckler': item(
    'lockfile-buckler',
    'Lockfile Buckler',
    'rare',
    'offhand',
    { con: 3 },
    'Holds every dependency exactly where it was.',
  ),
  'debuggers-lens': item(
    'debuggers-lens',
    "Debugger's Lens",
    'uncommon',
    'head',
    { int: 2 },
    'Reveals the state hiding between breakpoints.',
  ),
  'immutable-tag': item(
    'immutable-tag',
    'Immutable Tag',
    'legendary',
    'head',
    { str: 3, int: 3, dex: 3, con: 3 },
    'Once written, never moved.',
    true,
  ),
  'synchronization-charm': item(
    'synchronization-charm',
    'Synchronization Charm',
    'uncommon',
    'body',
    { dex: 2 },
    'Keeps every thread in step.',
  ),
  'cache-crystal': item(
    'cache-crystal',
    'Cache Crystal',
    'common',
    'trinket',
    { int: 1 },
    'Remembers what you already fetched.',
  ),
  'branching-compass': item(
    'branching-compass',
    'Branching Compass',
    'rare',
    'trinket',
    { dex: 2 },
    'Always finds the way back to main.',
  ),
  'green-build-talisman': item(
    'green-build-talisman',
    'Green Build Talisman',
    'epic',
    'trinket',
    { dex: 2, con: 2 },
    'Glows while every check passes.',
  ),
  'coffee-of-infinite-focus': item(
    'coffee-of-infinite-focus',
    'Coffee of Infinite Focus',
    'rare',
    'trinket',
    { str: 1, dex: 1 },
    'Never goes cold.',
  ),
})

const ACHIEVEMENTS = [
  ['first-blood', 'First Blood', 'You pushed your very first commit.', 1, 50],
  ['ten-commits', 'Ten Commits', 'Ten commits mark the beginning of a well-traveled branch.', 10, 75],
  ['merged-pr', 'Merged at Last', 'Your first pull request landed safely in the shared history.', 1, 50],
  ['first-review', 'First Review', 'You gave your first pull request review.', 1, 40],
  ['issue-closer', 'Issue Closer', 'You closed your first issue.', 1, 40],
  ['level-five', 'Level Five', 'You reached level five.', 5, 100],
  ['week-of-code', 'Week of Code', 'A full week of commits turned a streak into a habit.', 7, 100],
  ['five-pull-requests', 'Five Pull Requests', 'Five merged pull requests.', 5, 120],
  ['twenty-reviews', 'Helpful Colleague', 'Twenty reviews shared your attention with other projects.', 20, 150],
  ['streak-master', 'Streak Master', 'Maintained a 30-day commit streak.', 30, 250],
]

const QUESTS = [
  ['branch-warmup', 'Branch Warmup', 'Make your first commit of the day.', 'daily', 'commits', 1, 20],
  ['offer-guidance', 'Offer Guidance', "Review a teammate's pull request.", 'daily', 'reviews', 1, 35],
  [
    'resolve-a-question',
    'Resolve a Question',
    'Close an issue whose question has been answered.',
    'daily',
    'issuesClosed',
    1,
    30,
  ],
  ['leave-a-trail', 'Leave a Trail', 'Build on your first commit with a second clear step.', 'daily', 'commits', 2, 25],
  [
    'keep-the-streak',
    'Keep the Streak',
    'Make at least one commit on three consecutive days.',
    'weekly',
    'streakDays',
    3,
    45,
  ],
  ['merge-the-path', 'Merge the Path', 'Merge a reviewed pull request.', 'weekly', 'prsMerged', 1, 50],
  [
    'tend-the-garden',
    'Tend the Garden',
    'Contribute to a repository you have not worked in before.',
    'weekly',
    'newRepos',
    1,
    40,
  ],
]

const MONSTERS = [
  ['null-pointer-phantom', 'Null Pointer Phantom', 'easy', 60, 8],
  ['regex-wraith', 'Regex Wraith', 'medium', 80, 11],
  ['merge-conflict-dragon', 'Merge Conflict Dragon', 'hard', 110, 15],
  ['ci-golem', 'CI Golem', 'hard', 120, 18],
  ['release-hydra', 'Release Hydra', 'boss', 160, 22],
]

const REPOS = ['octo-dev/commitquest', 'octo-dev/dotfiles', 'acme/payments-api', 'acme/web']
const KINDS = [
  ['commit', 'Fix flaky timeout in sync test', 10],
  ['pr_merged', 'Add retry to webhook client', 50],
  ['review', 'Review: tidy config loader', 15],
  ['commit', 'Refactor status bar layout', 10],
  ['issue_closed', 'Crash when HOME is unset', 10],
  ['pr_opened', 'Draft: dark theme tokens', 15],
]

/** mulberry32: small seeded PRNG so battles replay identically. @param {number} seed */
function prng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * @param {number} n  battle index (seed source)
 * @param {Date} occurredAt
 * @param {{ str: number, con: number, dex: number }} stats
 * @returns {BattleDTO}
 */
export function buildBattle(n, occurredAt, stats) {
  const [monsterId, monsterName, tier, maxHp, monsterAttack] = MONSTERS[n % MONSTERS.length]
  const seed = 1000 + n * 7919
  const rand = prng(seed)
  const player = {
    maxHp: 80 + stats.con * 4,
    attack: 8 + stats.str,
    defense: 2 + Math.floor(stats.con / 2),
    critChance: 0.1,
  }
  const rounds = []
  let playerHp = player.maxHp
  let monsterHp = /** @type {number} */ (maxHp)
  for (let r = 1; r <= 30 && playerHp > 0 && monsterHp > 0; r += 1) {
    const playerTurn = r % 2 === 1
    const crit = rand() < player.critChance
    const base = playerTurn ? player.attack : Math.max(1, /** @type {number} */ (monsterAttack) - player.defense)
    const damage = Math.round((base + Math.floor(rand() * 4)) * (crit ? 2 : 1))
    if (playerTurn) monsterHp = Math.max(0, monsterHp - damage)
    else playerHp = Math.max(0, playerHp - damage)
    rounds.push({
      n: r,
      attacker: /** @type {'player'|'monster'} */ (playerTurn ? 'player' : 'monster'),
      damage,
      crit,
      playerHp,
      monsterHp,
      text: `${playerTurn ? 'You hit' : `${monsterName} hits`} for ${damage}${crit ? ' (critical!)' : ''}.`,
    })
  }
  const outcome = monsterHp === 0 ? 'win' : 'loss'
  const linesAdded = 40 + ((n * 37) % 400)
  const linesRemoved = 10 + ((n * 13) % 120)
  const filesChanged = 2 + (n % 9)
  const score = Math.min(100, Math.round(linesAdded / 6 + filesChanged * 2))
  const drop = outcome === 'win' && n % 3 === 0 ? Object.keys(ITEMS)[n % Object.keys(ITEMS).length] : null
  return {
    id: `battle-${String(n + 1).padStart(4, '0')}`,
    occurredAt: occurredAt.toISOString(),
    pullRequest: {
      number: 100 + n,
      title: `${KINDS[n % KINDS.length][1]} (#${100 + n})`,
      repository: REPOS[n % REPOS.length],
      nodeId: `PR_kwDOfake${String(n + 1).padStart(4, '0')}`,
      linesAdded,
      linesRemoved,
      filesChanged,
      languages: n % 2 === 0 ? ['JavaScript'] : ['JavaScript', 'TypeScript'],
    },
    challenge: {
      score,
      tier: /** @type {string} */ (tier),
      factors: { size: Math.round(linesAdded / 6), files: filesChanged * 2, reviews: n % 3, languageDiversity: n % 2 },
    },
    monster: {
      id: /** @type {string} */ (monsterId),
      name: /** @type {string} */ (monsterName),
      tier: /** @type {string} */ (tier),
      maxHp: /** @type {number} */ (maxHp),
    },
    player,
    rounds,
    outcome,
    rewards: { xp: outcome === 'win' ? 10 : 0, itemId: drop, achievementIds: [] },
    seed,
    rulesVersion: 1,
  }
}

/**
 * @param {Date} now  activities are dated before this instant
 * @param {number} count @param {number} offset
 * @param {number} [stepHours]  gap between consecutive activities
 */
function buildActivity(now, count, offset = 0, stepHours = 5) {
  return Array.from({ length: count }, (_, i) => {
    const [kind, title, xp] = KINDS[(i + offset) % KINDS.length]
    const occurred = new Date(now.getTime() - (i + 1) * stepHours * 3_600_000)
    return {
      id: `act-${String(i + offset + 1).padStart(4, '0')}`,
      kind: /** @type {string} */ (kind),
      repository: REPOS[(i + offset) % REPOS.length],
      title: /** @type {string} */ (title),
      occurredAt: occurred.toISOString(),
      localDate: isoDate(occurred),
      xpAwarded: /** @type {number} */ (xp),
      coverage: /** @type {'event'} */ ('event'),
    }
  })
}

/** @returns {ConfigDTO} */
export function defaultConfig() {
  return {
    schemaVersion: 1,
    username: null,
    timezone: 'system',
    scope: { includePrivate: false, repos: { mode: 'all', list: [] } },
    backfill: { days: 90 },
    sync: { auto: true, staleAfterMinutes: 60, maxPages: 3 },
    gameplay: {
      streakActivity: 'any',
      commitDailySoftCap: 20,
      commitDailyHardCap: 40,
      focusedAt: 7,
      maxStreakMultiplier: 2,
    },
    display: { color: 'auto', unicode: 'auto', animation: true, width: 'auto' },
  }
}

/**
 * @param {Date} now
 * @param {{ claimed: string[], completed: string[], locked: string[] }} plan
 */
function buildQuests(now, plan) {
  return QUESTS.map(([rawId, title, description, type, metric, target, xp]) => {
    const id = /** @type {string} */ (rawId)
    const done = plan.claimed.includes(id) || plan.completed.includes(id)
    const current = done ? /** @type {number} */ (target) : 0
    return {
      id,
      title: /** @type {string} */ (title),
      description: /** @type {string} */ (description),
      type: /** @type {string} */ (type),
      metric: /** @type {string} */ (metric),
      current,
      target: /** @type {number} */ (target),
      rewardXp: /** @type {number} */ (xp),
      rewardItemId: id === 'merge-the-path' ? 'cache-crystal' : null,
      periodKey: type === 'daily' ? isoDate(now) : isoWeekKey(now),
      expiresAt: (type === 'daily' ? endOfDay(now) : endOfWeek(now)).toISOString(),
      locked: plan.locked.includes(id),
      claimedAt: plan.claimed.includes(id) ? new Date(now.getTime() - 2 * 3_600_000).toISOString() : null,
    }
  })
}

/** @param {Date} now @param {number} unlockedCount */
function buildAchievements(now, unlockedCount) {
  return ACHIEVEMENTS.map(([id, name, description, target, xp], i) => {
    const unlocked = i < unlockedCount
    return {
      id: /** @type {string} */ (id),
      name: /** @type {string} */ (name),
      description: /** @type {string} */ (description),
      hidden: false,
      unlocked,
      unlockedAt: unlocked ? addDays(now, -(unlockedCount - i) * 6).toISOString() : null,
      progress: {
        current: unlocked ? /** @type {number} */ (target) : Math.floor(/** @type {number} */ (target) / 2),
        target: /** @type {number} */ (target),
      },
      reward: { xp: /** @type {number} */ (xp), itemId: null },
    }
  })
}

/** @param {Date} now @param {string[]} ids @param {Partial<Record<Slot, string>>} equipped */
function buildInventory(now, ids, equipped) {
  return {
    items: ids.map((itemId, i) => ({
      itemId,
      quantity: 1,
      acquiredAt: addDays(now, -(ids.length - i) * 3).toISOString(),
      source: i % 2 ? 'battle' : 'quest',
    })),
    equipped: Object.fromEntries(SLOTS.map((slot) => [slot, equipped[slot] ?? null])),
  }
}

/** @param {Date} now @param {number} days @param {number} multiplier */
function streak(now, days, multiplier) {
  return {
    currentDays: days,
    longestDays: Math.max(days, 21),
    multiplier,
    lastActiveDate: days ? isoDate(now) : null,
    timezone: 'UTC',
    activeToday: days > 0,
  }
}

/**
 * A freshly created character after a live `init`: level 1, provisional class
 * and a little backfilled activity. `pending` is the first fetch: `init` runs a
 * sync straight away, so it is already ingested when `init` returns.
 * @param {Date} now @param {{ backfillDays: number, includePrivate: boolean, username: string }} opts
 */
export function freshCharacterState(now, opts) {
  return {
    character: {
      username: opts.username,
      classId: 'frontend-knight',
      className: 'Frontend Knight',
      classProvisional: true,
      xpTotal: 60,
      stats: { str: 3, int: 4, dex: 3, con: 2 },
      streak: streak(now, 1, 1.05),
      buffs: [],
    },
    inventory: buildInventory(now, [], {}),
    quests: buildQuests(now, { claimed: [], completed: [], locked: ['leave-a-trail'] }),
    achievements: buildAchievements(now, 1),
    battles: [],
    activity: buildActivity(now, 3, 0),
    pending: buildActivity(now, 2, 10, 0.5), // events from the last 1.5 hours, waiting for a sync
    coverage: coverage(now, { backfillDays: opts.backfillDays, includePrivate: opts.includePrivate }),
    lastSyncAt: now.toISOString(),
  }
}

/** @param {Date} now @param {{ demo?: boolean, backfillDays: number, includePrivate: boolean, synced?: boolean }} opts */
export function coverage(now, opts) {
  const synced = opts.synced ?? true
  return {
    mode: /** @type {'event'|'aggregate'} */ ('event'),
    eventWindowDays: 90,
    backfillDays: opts.backfillDays,
    earliestEventAt: synced && !opts.demo ? addDays(now, -90).toISOString() : null,
    backfillThrough: synced && !opts.demo ? isoDate(addDays(now, -opts.backfillDays)) : null,
    privateIncluded: opts.includePrivate,
    lastFullSyncAt: synced && !opts.demo ? now.toISOString() : null,
    labels: { events: /** @type {'event'} */ ('event'), backfill: /** @type {'aggregate'} */ ('aggregate') },
    ...(opts.demo ? { demo: true } : {}),
  }
}

/** @param {Date} now */
function midGame(now) {
  const stats = { str: 14, int: 18, dex: 12, con: 11 }
  return {
    character: {
      username: USERNAME,
      classId: 'full-stack-ranger',
      className: 'Full Stack Ranger',
      classProvisional: false,
      xpTotal: 3_900,
      stats,
      streak: streak(now, 9, 1.45),
      buffs: [
        {
          id: 'streak-9',
          name: 'On a Roll',
          description: '9-day streak: XP x1.45',
          source: /** @type {'streak'} */ ('streak'),
          grantedAt: addDays(now, -1).toISOString(),
          expiresAt: endOfDay(now).toISOString(),
          effects: [{ type: 'xp-multiplier', stat: null, value: 1.45 }],
          labelOnly: true,
        },
      ],
    },
    inventory: buildInventory(
      now,
      [
        'stack-trace-compass',
        'parser-prism',
        'lockfile-buckler',
        'debuggers-lens',
        'cache-crystal',
        'branching-compass',
      ],
      { weapon: 'parser-prism', head: 'debuggers-lens', trinket: 'cache-crystal' },
    ),
    quests: buildQuests(now, {
      claimed: ['branch-warmup'],
      completed: ['offer-guidance', 'keep-the-streak'],
      locked: ['leave-a-trail'],
    }),
    achievements: buildAchievements(now, 6),
    battles: Array.from({ length: 6 }, (_, i) => buildBattle(i, addDays(now, -(6 - i) * 2), stats)),
    activity: buildActivity(now, 12, 0),
    pending: buildActivity(now, 3, 20, 0.5), // newer than lastSyncAt (3 hours ago), never in the future
    // The last sync was a full one, so both timestamps are the same moment.
    coverage: coverage(new Date(now.getTime() - 3 * 3_600_000), { backfillDays: 90, includePrivate: false }),
    lastSyncAt: new Date(now.getTime() - 3 * 3_600_000).toISOString(),
  }
}

/** @param {Date} now */
function endGame(now) {
  const stats = { str: 85, int: 92, dex: 78, con: 80 }
  const ids = Object.keys(ITEMS)
  return {
    character: {
      username: USERNAME,
      classId: 'backend-mage',
      className: 'Backend Mage',
      classProvisional: false,
      xpTotal: xpForLevel(MAX_LEVEL) + 1_234,
      stats,
      streak: streak(now, 120, 2),
      buffs: [],
    },
    inventory: buildInventory(now, ids, {
      weapon: 'parser-prism',
      offhand: 'lockfile-buckler',
      head: 'immutable-tag',
      body: 'synchronization-charm',
      trinket: 'green-build-talisman',
    }),
    quests: buildQuests(now, { claimed: QUESTS.map((q) => /** @type {string} */ (q[0])), completed: [], locked: [] }),
    achievements: buildAchievements(now, ACHIEVEMENTS.length),
    battles: Array.from({ length: 40 }, (_, i) => buildBattle(i, addDays(now, -(40 - i)), stats)),
    activity: buildActivity(now, 20, 0),
    pending: [],
    coverage: coverage(new Date(now.getTime() - 10 * 60_000), { backfillDays: 365, includePrivate: true }),
    lastSyncAt: new Date(now.getTime() - 10 * 60_000).toISOString(),
  }
}

/**
 * The offline demo character from `init({ demo: true })`: mid-game data,
 * marked `coverage.demo`, with nothing waiting to sync.
 * @param {Date} now
 */
export function demoState(now) {
  const state = midGame(now)
  state.character.username = 'demo-hero'
  state.pending = []
  state.coverage = coverage(now, { demo: true, backfillDays: 0, includePrivate: false })
  return state
}

/**
 * Initial game state for a scenario. `null` means "no character yet".
 * @param {string} scenario @param {Date} now
 */
export function scenarioState(scenario, now) {
  if (scenario === 'new') return null
  if (scenario === 'end-game') return endGame(now)
  return midGame(now) // 'mid-game', and the data behind 'corrupt'
}
