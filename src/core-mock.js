// @ts-check
/**
 * Deterministic mock core (UX spec §4) so the whole CLI is demoable offline.
 * No network, no tokens, no game math: values are canned story data.
 *
 * Env knobs:
 *   CQ_MOCK_ERROR=<CODE>      every non-config call throws CoreError(CODE)
 *   CQ_MOCK_SCENARIO=new      brand-new account (empty states)
 *   CQ_MOCK_AUTH=0            start signed out
 *   CQ_MOCK_HOME=<dir>        where mock config is persisted (default ~/.commitquest)
 *   CQ_MOCK_STEP_MS=<ms>      sync step duration override
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { CoreError } from './core-contract.js'

/** @typedef {import('./core-contract.js').Item} Item */
/** @typedef {import('./core-contract.js').Core} Core */

export const ITEMS = Object.freeze({
  coffee: {
    id: 'coffee-of-infinite-focus',
    name: 'Coffee of Infinite Focus',
    rarity: 'rare',
    slot: 'trinket',
    description: 'Grants unwavering focus. +3 DEX while your streak is alive.',
  },
  lens: {
    id: 'debuggers-lens',
    name: 'Debugger’s Lens',
    rarity: 'epic',
    slot: 'offhand',
    description: 'Reveals hidden bugs in plain sight. +6 INT.',
  },
  blade: {
    id: 'refactor-blade',
    name: 'Refactor Blade',
    rarity: 'rare',
    slot: 'weapon',
    description: 'Cuts spaghetti code into clean modules. +10 STR.',
  },
  shield: {
    id: 'merge-conflict-shield',
    name: 'Merge Conflict Shield',
    rarity: 'rare',
    slot: 'body',
    description: 'Absorbs the blow of a nasty rebase. +4 CON.',
  },
  keyboard: {
    id: 'mechanical-keyboard',
    name: 'Mechanical Keyboard',
    rarity: 'epic',
    slot: 'weapon',
    description: 'Clicky, loud, devastating. +5 STR, +2 DEX.',
  },
  potion: {
    id: 'lint-potion',
    name: 'Lint Potion',
    rarity: 'common',
    slot: 'trinket',
    description: 'Cleans up stray semicolons. +1 INT.',
  },
  scroll: {
    id: 'stack-trace-scroll',
    name: 'Stack Trace Scroll',
    rarity: 'common',
    slot: 'head',
    description: 'Ancient runes that point exactly where it hurts. +1 INT.',
  },
  duck: {
    id: 'rubber-duck-of-clarity',
    name: 'Rubber Duck of Clarity',
    rarity: 'legendary',
    slot: 'trinket',
    description: 'Explain your bug to it and the answer appears. +8 INT, +4 CON.',
  },
})

const BOSS = Object.freeze({
  id: 'boss-pr-128',
  name: 'Null Pointer Phantom',
  hp: 420,
  maxHp: 420,
  triggerRef: 'acme/web-app#128',
})

const SYNC_STEPS = Object.freeze([
  { id: 'auth', label: 'Authenticating with GitHub...', detail: 'OAuth ok · scopes: repo, read:user' },
  { id: 'commits', label: 'Fetching commits...', detail: '128 commits' },
  { id: 'prs', label: 'Fetching pull requests...', detail: '17 pull requests' },
  { id: 'reviews', label: 'Fetching code reviews...', detail: '23 reviews' },
  { id: 'issues', label: 'Fetching issues...', detail: '9 issues closed' },
  { id: 'calc', label: 'Calculating XP and character stats...', detail: 'Lv 12 · Full Stack Ranger' },
])

/** Which sync step fails for a given simulated error. */
const FAIL_AT = {
  AUTH_REQUIRED: 'auth',
  RATE_LIMITED: 'prs',
  NETWORK: 'prs',
  NOT_FOUND: 'commits',
  INVALID_STATE: 'calc',
  UNKNOWN: 'reviews',
}

const ERROR_MESSAGES = {
  AUTH_REQUIRED: 'Not signed in.',
  RATE_LIMITED: 'API rate limit exceeded.',
  NETWORK: 'getaddrinfo ENOTFOUND api.github.com',
  NOT_FOUND: 'Resource not found.',
  INVALID_STATE: 'Local game state is inconsistent.',
  UNKNOWN: 'Something unexpected happened.',
}

function story() {
  return {
    character: {
      name: 'developer123',
      class: 'Full Stack Ranger',
      level: 12,
      xp: 1847,
      xpToNext: 4157,
      stats: { str: 24, int: 18, dex: 31, con: 15 },
      streakDays: 9,
      buffs: [{ name: 'Focused', xpBonusPct: 50 }],
      equipped: [ITEMS.coffee, ITEMS.lens],
    },
    bag: [ITEMS.blade, ITEMS.shield, ITEMS.keyboard, ITEMS.potion, ITEMS.scroll],
    activity: [
      { type: 'commit', at: '2026-12-06T14:02:00', repo: 'acme/web-app', xp: 10 },
      { type: 'pr_merged', at: '2026-12-06T14:19:00', repo: 'acme/web-app', ref: '#128', effect: 'boss' },
      { type: 'review', at: '2026-12-06T14:41:00', repo: 'acme/api', ref: '#54', xp: 25 },
      { type: 'issue_closed', at: '2026-12-06T15:07:00', repo: 'acme/web-app', ref: '#42', effect: 'quest' },
      { type: 'streak', at: '2026-12-06T15:30:00', repo: 'commit calendar', effect: 'xp_multiplier' },
    ],
    bosses: [{ ...BOSS }],
    quests: [
      {
        id: 'second-pair-of-eyes',
        title: 'Second Pair of Eyes',
        description: 'Review 2 pull requests from teammates.',
        progress: 1,
        target: 2,
        status: 'active',
        rewardXp: 40,
      },
      {
        id: 'bug-hunter',
        title: 'Bug Hunter',
        description: 'Close 5 issues across your repositories.',
        progress: 3,
        target: 5,
        status: 'active',
        rewardXp: 50,
      },
      {
        id: 'polyglot',
        title: 'Polyglot',
        description: 'Contribute to 3 different repositories this week.',
        progress: 2,
        target: 3,
        status: 'active',
        rewardXp: 60,
        rewardItem: ITEMS.potion,
      },
      {
        id: 'issue-slayer',
        title: 'Issue Slayer',
        description: 'Close issue acme/web-app#42.',
        progress: 1,
        target: 1,
        status: 'done',
        rewardXp: 50,
      },
      {
        id: 'first-blood',
        title: 'First Blood',
        description: 'Merge your first pull request.',
        progress: 1,
        target: 1,
        status: 'done',
        rewardXp: 50,
      },
    ],
    achievements: buildAchievements(),
  }
}

function buildAchievements() {
  const unlocked = [
    ['first-blood', 'First Blood', 'Merge your first pull request', '2026-10-02'],
    ['hello-world', 'Hello, World', 'Push your first commit', '2026-09-28'],
    ['code-reviewer', 'Second Opinion', 'Review your first pull request', '2026-10-05'],
    ['bug-hunter', 'Bug Hunter', 'Close 10 issues', '2026-11-11'],
    ['week-warrior', 'Week Warrior', 'Keep a 7-day streak', '2026-12-04'],
    ['boss-slayer', 'Boss Slayer', 'Defeat your first boss', '2026-11-20'],
    ['collector', 'Collector', 'Own 5 items', '2026-11-29'],
  ].map(([id, name, description, date]) => ({ id, name, description, unlockedAt: `${date}T12:00:00Z` }))
  const inProgress = [
    ['commit-warrior', 'Commit Warrior', 'Push 200 commits', 128, 200],
    ['streak-sage', 'Streak Sage', 'Keep a 14-day streak', 9, 14],
    ['polyglot', 'Polyglot', 'Contribute in 5 languages', 3, 5],
    ['reviewer-elite', 'Review Elite', 'Review 50 pull requests', 23, 50],
    ['merge-master', 'Merge Master', 'Merge 25 pull requests', 17, 25],
  ].map(([id, name, description, progress, target]) => ({ id, name, description, progress, target }))
  const locked = [
    ['legendary-loot', 'Find a legendary item'],
    ['night-owl', 'Commit between 2 and 4 a.m.'],
    ['open-source-hero', 'Get a PR merged into a repo you don’t own'],
    ['centurion', 'Reach level 100'],
    ['monorepo-tamer', 'Change 100 files in one PR'],
    ['issue-zero', 'Close every open issue in a repository'],
    ['mentor', 'Review 10 first-time contributors'],
    ['hat-trick', 'Merge 3 PRs in one day'],
    ['marathon', 'Keep a 30-day streak'],
    ['dragon-slayer', 'Defeat a boss-tier monster'],
    ['completionist', 'Finish 50 quests'],
    ['archivist', 'Sync a full year of history'],
  ].map(([id, hint]) => ({ id, name: '???', description: hint }))
  return [...unlocked, ...inProgress, ...locked]
}

function newAccount() {
  return {
    character: {
      name: 'developer123',
      class: 'Novice',
      level: 1,
      xp: 0,
      xpToNext: 100,
      stats: { str: 1, int: 1, dex: 1, con: 1 },
      streakDays: 0,
      buffs: [],
      equipped: [],
    },
    bag: [],
    activity: [],
    bosses: [],
    quests: [],
    achievements: [],
  }
}

/**
 * @param {{
 *   env?: Record<string, string|undefined>,
 *   clock?: import('./ui/clock.js').Clock,
 *   stepMs?: number, latencyMs?: number,
 * }} [o]
 * @returns {Core & { _state: any }}
 */
export function createMockCore(o = {}) {
  const env = o.env ?? process.env
  const clock = o.clock
  const sleep = (ms) => (clock && !clock.instant && ms > 0 ? clock.sleep(ms) : Promise.resolve())
  const stepMs = Number(env.CQ_MOCK_STEP_MS ?? o.stepMs ?? 700)
  const latencyMs = o.latencyMs ?? 180
  const failCode = /** @type {any} */ (env.CQ_MOCK_ERROR || null)
  const state = env.CQ_MOCK_SCENARIO === 'new' ? newAccount() : story()

  // ---- persisted mock config (onboarding flag, auth, settings)
  const home = env.CQ_MOCK_HOME || join(homedir(), '.commitquest')
  const file = join(home, 'mock-config.json')
  /** @type {Record<string, unknown>} */
  let config = {}
  try {
    config = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    config = {}
  }
  if (env.CQ_MOCK_AUTH === '0') config.authenticated = false
  const persist = () => {
    try {
      mkdirSync(home, { recursive: true })
      writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`)
    } catch {
      /* read-only home: keep in memory */
    }
  }
  const authed = () => config.authenticated !== false

  const fail = () => {
    if (failCode) {
      throw new CoreError(
        failCode,
        ERROR_MESSAGES[failCode] ?? 'Simulated failure',
        failCode === 'RATE_LIMITED' ? { retryAfter: 720 } : {},
      )
    }
  }
  /** Gate for data calls. */
  const gate = async () => {
    await sleep(latencyMs)
    fail()
    if (!authed()) throw new CoreError('AUTH_REQUIRED', 'Not signed in.')
  }
  const clone = (v) => structuredClone(v)

  /** @type {Core & { _state: any }} */
  const core = {
    _state: state,
    auth: {
      async status() {
        await sleep(latencyMs)
        fail()
        return authed() ? { authenticated: true, login: state.character.name } : { authenticated: false }
      },
      async login(cb = {}) {
        fail()
        cb.onDeviceCode?.({ code: 'WDJB-MJHT', url: 'https://github.com/login/device' })
        cb.onWaiting?.()
        await sleep(2400)
        config.authenticated = true
        persist()
        return { login: state.character.name, name: 'Developer 123' }
      },
      async logout() {
        await sleep(latencyMs)
        config.authenticated = false
        persist()
      },
    },
    sync: {
      async run(cb = {}) {
        const failAt = failCode ? (FAIL_AT[failCode] ?? 'reviews') : null
        if (!failCode && !authed()) throw new CoreError('AUTH_REQUIRED', 'Not signed in.')
        const n = SYNC_STEPS.length
        for (let i = 0; i < n; i += 1) {
          const s = SYNC_STEPS[i]
          cb.onStep?.({ id: s.id, label: s.label, state: 'start' })
          const ticks = 5
          for (let k = 1; k <= ticks; k += 1) {
            await sleep(stepMs / ticks)
            if (failAt === s.id && k === 3) {
              cb.onStep?.({ id: s.id, label: s.label, state: 'error' })
              fail()
            }
            cb.onProgress?.(((i + k / ticks) / n) * 100)
          }
          const detail = env.CQ_MOCK_SCENARIO === 'new' ? newDetail(s.id) : s.detail
          cb.onStep?.({ id: s.id, label: s.label, state: 'done', detail })
        }
        const c = state.character
        return env.CQ_MOCK_SCENARIO === 'new'
          ? {
              commits: 0,
              pullRequests: 0,
              reviews: 0,
              issuesClosed: 0,
              xpGained: 0,
              level: c.level,
              className: c.class,
            }
          : {
              commits: 128,
              pullRequests: 17,
              reviews: 23,
              issuesClosed: 9,
              xpGained: 1847,
              level: c.level,
              className: c.class,
            }
      },
    },
    character: {
      async get() {
        await gate()
        return clone(state.character)
      },
    },
    activity: {
      async recent({ limit = 5 } = {}) {
        await gate()
        return clone(state.activity.slice(0, limit))
      },
      /** Live mode: a fresh commit every ~6 s (real timers; unused under the instant clock). */
      subscribe(fn) {
        if (clock?.instant) return () => {}
        let n = 0
        const repos = ['acme/web-app', 'acme/api', 'acme/docs']
        const id = setInterval(
          () => {
            const d = new Date()
            const hh = String(d.getHours()).padStart(2, '0')
            const mm = String(d.getMinutes()).padStart(2, '0')
            fn({ type: 'commit', at: `2026-12-06T${hh}:${mm}:00`, repo: repos[n++ % repos.length], xp: 10 })
          },
          Number(env.CQ_MOCK_LIVE_MS ?? 6000),
        )
        return () => clearInterval(id)
      },
    },
    battles: {
      async pending() {
        await gate()
        return clone(state.bosses)
      },
      async fight(bossId) {
        await gate()
        const boss = state.bosses.find((b) => b.id === bossId)
        if (!boss) throw new CoreError('NOT_FOUND', `No pending boss "${bossId}".`)
        state.bosses = state.bosses.filter((b) => b.id !== bossId)
        const c = state.character
        c.level += 1
        c.xp += 500 // story values only; real XP math is Person A's
        c.xpToNext = 4630
        c.stats = { str: c.stats.str + 2, int: c.stats.int + 1, dex: c.stats.dex + 2, con: c.stats.con + 1 }
        state.bag.unshift(ITEMS.duck)
        return {
          rounds: [
            { actor: 'hero', action: 'git commit -m "fix: guard null deref"', damage: 120, bossHpAfter: 300 },
            { actor: 'hero', action: 'npm test  all checks passed', damage: 140, crit: true, bossHpAfter: 160 },
            { actor: 'hero', action: 'git merge main', damage: 160, bossHpAfter: 0 },
          ],
          victory: true,
          xpGained: 500,
          leveledUp: { from: 12, to: 13, statGains: { str: 2, int: 1, dex: 2, con: 1 } },
          itemUnlocked: clone(ITEMS.duck),
        }
      },
    },
    inventory: {
      async list() {
        await gate()
        return { equipped: clone(state.character.equipped), bag: clone(state.bag) }
      },
      async equip(itemId) {
        await gate()
        const item = state.bag.find((i) => i.id === itemId)
        if (!item) throw new CoreError('NOT_FOUND', `You don’t have "${itemId}" in your bag.`)
        const occupied = state.character.equipped.find((i) => i.slot === item.slot)
        state.bag = state.bag.filter((i) => i.id !== itemId)
        state.character.equipped = state.character.equipped.filter((i) => i.slot !== item.slot)
        if (occupied) state.bag.push(occupied)
        state.character.equipped.push(item)
      },
      async unequip(itemId) {
        await gate()
        const item = state.character.equipped.find((i) => i.id === itemId)
        if (!item) throw new CoreError('INVALID_STATE', `"${itemId}" is not equipped.`)
        state.character.equipped = state.character.equipped.filter((i) => i.id !== itemId)
        state.bag.push(item)
      },
    },
    quests: {
      async list({ status } = {}) {
        await gate()
        return clone(status ? state.quests.filter((q) => q.status === status) : state.quests)
      },
    },
    achievements: {
      async list() {
        await gate()
        return clone(state.achievements)
      },
    },
    duel: {
      async run({ opponent, challenger = state.character.name }) {
        await gate()
        const hero = {
          login: challenger,
          level: 12,
          stats: { str: 24, con: 15, dex: 31 },
          maxHp: 140,
          attack: 41,
          defense: 9.3,
          critChance: 36,
          xp: 1847,
          activities: 64,
          activeDays: 19,
          streakDays: 9,
        }
        const rival = {
          login: opponent,
          level: 11,
          stats: { str: 22, con: 18, dex: 20 },
          maxHp: 146,
          attack: 38,
          defense: 10.1,
          critChance: 25,
          xp: 1620,
          activities: 51,
          activeDays: 17,
          streakDays: 4,
        }
        const hits = [
          { who: hero, damage: 38, crit: false },
          { who: rival, damage: 31, crit: false },
          { who: hero, damage: 52, crit: true },
          { who: rival, damage: 29, crit: false },
          { who: hero, damage: 40, crit: false },
          { who: rival, damage: 33, crit: false },
          { who: hero, damage: 44, crit: false },
        ]
        /** @type {Record<string, number>} */
        const hp = { [hero.login]: hero.maxHp, [rival.login]: rival.maxHp }
        const rounds = hits.map(({ who, damage, crit }, i) => {
          const target = who === hero ? rival : hero
          hp[target.login] = Math.max(0, hp[target.login] - damage)
          return { n: i + 1, attacker: who.login, defender: target.login, damage, crit, hp: { ...hp } }
        })
        return {
          window: { from: '2026-11-14', to: '2026-12-13', days: 30 },
          complete: true,
          seed: 123456789,
          rulesVersion: 1,
          challenger: hero.login,
          fighters: [
            { ...hero, hpLeft: hp[hero.login] },
            { ...rival, hpLeft: hp[rival.login] },
          ],
          rounds,
          winner: hero.login,
          endedBy: 'rounds',
        }
      },
    },
    config: {
      async get(key) {
        return config[key]
      },
      async set(key, value) {
        config[key] = value
        persist()
      },
    },
  }
  return core
}

/** @param {string} id */
function newDetail(id) {
  return {
    auth: 'OAuth ok · scopes: repo, read:user',
    commits: '0 commits',
    prs: '0 pull requests',
    reviews: '0 reviews',
    issues: '0 issues closed',
    calc: 'Lv 1 · Novice',
  }[id]
}

export { SYNC_STEPS, BOSS }
