// @ts-check
/**
 * Engine → Core adapter (docs/contract-requests.md §1). The CLI consumes the UI-facing `Core`; this maps the
 * engine's DTOs onto it. It imports only the engine's public entry and the shared contracts, never engine
 * internals.
 *
 * Engine extras it uses when present (additive, see docs/contract-requests.md R2/R4/R7):
 *   - `listActivity({ limit })`  activity beyond the dashboard's five, with `ref` and `effect`
 *   - `SyncResult.newByKind`     per-kind counts for the sync summary
 *   - `ConfigDTO.ui`             onboarding flag/step and which battles the player has watched
 * With the fake engine (which has none of them) it falls back to the documented contract.
 */
import { CoreError } from './core-contract.js'
import { isCommitQuestError } from './shared/errors.js'

/** @typedef {import('./core-contract.js').Core} Core */
/** @typedef {import('./shared/contracts.js').Engine} Engine */

const STEPS = Object.freeze([
  { id: 'auth', label: 'Authenticating with GitHub...' },
  { id: 'commits', label: 'Fetching commits...' },
  { id: 'prs', label: 'Fetching pull requests...' },
  { id: 'reviews', label: 'Fetching code reviews...' },
  { id: 'issues', label: 'Fetching issues...' },
  { id: 'calc', label: 'Calculating XP and character stats...' },
])

/** @type {Record<string, import('./core-contract.js').CoreErrorCode>} */
const CODE_MAP = {
  CQ_AUTH_MISSING: 'AUTH_REQUIRED',
  CQ_AUTH_INVALID: 'AUTH_REQUIRED',
  CQ_SCOPE_MISSING: 'AUTH_REQUIRED',
  CQ_RATE_LIMIT: 'RATE_LIMITED',
  CQ_NETWORK: 'NETWORK',
  CQ_GITHUB_ERROR: 'NETWORK',
  CQ_NOT_FOUND: 'NOT_FOUND',
  CQ_NOT_INITIALIZED: 'INVALID_STATE',
  CQ_ALREADY_INITIALIZED: 'INVALID_STATE',
  CQ_DATA_CORRUPT: 'INVALID_STATE',
  CQ_SCHEMA_MIGRATION: 'INVALID_STATE',
  CQ_STATE_CONFLICT: 'INVALID_STATE',
  CQ_LOCKED: 'INVALID_STATE',
}

/** @param {unknown} e @returns {never} */
function rethrow(e) {
  if (!isCommitQuestError(e)) throw e
  const details = /** @type {any} */ (e.details)
  /** @type {number|undefined} */
  let retryAfter
  if (e.code === 'CQ_RATE_LIMIT' && details?.resetAt) {
    retryAfter = Math.max(0, Math.ceil((Date.parse(details.resetAt) - Date.now()) / 1000))
  }
  const message = e.hint ? `${e.message} ${e.hint}` : e.message
  throw new CoreError(CODE_MAP[e.code] ?? 'UNKNOWN', message, { cause: e, engineCode: e.code, details, retryAfter })
}

/** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
async function call(fn) {
  try {
    return await fn()
  } catch (e) {
    return rethrow(e)
  }
}

/** @param {import('./shared/contracts.js').ItemDTO} i @returns {import('./core-contract.js').Item} */
const toItem = (i) => ({
  id: i.id,
  name: i.name,
  rarity: /** @type {any} */ (i.rarity),
  slot: i.slot,
  description: i.description,
})

/**
 * ISO instant → wall-clock time in `timezone`, as the activity rows expect (no offset suffix).
 * @param {string} iso @param {string} timezone
 */
function wallClock(iso, timezone) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date(iso))
    const g = (/** @type {string} */ t) => parts.find((p) => p.type === t)?.value
    return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}:${g('second')}`
  } catch {
    return iso.replace(/Z$/, '')
  }
}

/**
 * @param {Engine} engine
 * @returns {Core}
 */
export function adaptEngine(engine) {
  const ext = /** @type {any} */ (engine)

  /** The engine's `ui` settings, when it has them. @returns {Promise<{ onboarded?: boolean, onboardingStep?: string|null, seenBattles?: string[] }>} */
  const uiConfig = async () => /** @type {any} */ (await engine.getConfig()).ui ?? {}
  /** In-memory fallback for engines without `ConfigDTO.ui`. @type {Record<string, unknown>} */
  const memory = {}

  /** @type {Core} */
  const core = {
    auth: {
      status: () =>
        call(async () => {
          const s = await engine.auth.status()
          return s.authenticated ? { authenticated: true, login: s.username ?? undefined } : { authenticated: false }
        }),
      login: (cb = {}) =>
        call(async () => {
          // The engine signs in with a token from GITHUB_TOKEN, the keychain or `gh` (no device flow, R1).
          cb.onWaiting?.()
          const s = await engine.auth.login({})
          return { login: s.username ?? '' }
        }),
      logout: () =>
        call(async () => {
          await engine.auth.logout()
        }),
    },

    sync: {
      run: (cb = {}) =>
        call(async () => {
          /** @type {string|null} */
          let active = null
          const start = (/** @type {typeof STEPS[number]} */ s) => {
            active = s.id
            cb.onStep?.({ id: s.id, label: s.label, state: 'start' })
          }
          const done = (/** @type {typeof STEPS[number]} */ s, /** @type {string} */ detail) => {
            if (active === s.id) active = null
            cb.onStep?.({ id: s.id, label: s.label, state: 'done', detail })
          }
          const [auth, commits, prs, reviews, issues, calc] = STEPS
          /** @param {import('./shared/contracts.js').SyncProgress} p */
          const onProgress = (p) => {
            if (p.phase === 'fetch-events' && active === 'auth') {
              done(auth, 'token ok')
              start(commits)
            }
            if (typeof p.percent === 'number') cb.onProgress?.(p.percent)
          }
          start(auth)
          try {
            /** @type {any} */
            let result
            try {
              result = await engine.sync({ onProgress })
            } catch (e) {
              if (!(isCommitQuestError(e) && e.code === 'CQ_NOT_INITIALIZED')) throw e
              result = await engine.init({ username: cb.user, onProgress })
            }
            const by = result.newByKind ?? {}
            if (active === 'auth') done(auth, 'token ok')
            const n = (/** @type {string[]} */ ...kinds) => kinds.reduce((sum, k) => sum + (by[k] ?? 0), 0)
            const summary = {
              commits: n('commit'),
              pullRequests: n('pr_opened', 'pr_merged'),
              reviews: n('pr_reviewed'),
              issuesClosed: n('issue_closed'),
              xpGained: result.xpAwarded,
              level: result.character.level,
              className: result.character.className,
            }
            if (active !== 'commits') start(commits)
            done(commits, `${summary.commits} commits`)
            start(prs)
            done(prs, `${summary.pullRequests} pull requests`)
            start(reviews)
            done(reviews, `${summary.reviews} reviews`)
            start(issues)
            done(issues, `${summary.issuesClosed} issues closed`)
            start(calc)
            done(calc, `Lv ${summary.level} · ${summary.className}`)
            cb.onProgress?.(100)
            return summary
          } catch (e) {
            const failed = STEPS.find((s) => s.id === active) ?? auth
            cb.onStep?.({ id: failed.id, label: failed.label, state: 'error' })
            throw e
          }
        }),
    },

    character: {
      get: () =>
        call(async () => {
          const [c, inv] = await Promise.all([engine.getProfile(), engine.listInventory()])
          const equipped = Object.values(inv.equipped)
            .filter(/** @returns {i is import('./shared/contracts.js').ItemDTO} */ (i) => Boolean(i))
            .map(toItem)
          return {
            name: c.username,
            class: c.className,
            level: c.level,
            xp: c.xp.intoLevel,
            xpToNext: c.xp.span,
            stats: {
              str: c.stats.str.effective,
              int: c.stats.int.effective,
              dex: c.stats.dex.effective,
              con: c.stats.con.effective,
            },
            streakDays: c.streak.currentDays,
            // R3: the `xp_multiplier` effect value is the bonus as a fraction (0.35 = +35%).
            buffs: c.buffs.map((b) => {
              const fx = b.effects.find((x) => x.type === 'xp_multiplier')
              return { name: b.name, xpBonusPct: Math.round((fx?.value ?? 0) * 100) }
            }),
            equipped,
          }
        }),
    },

    activity: {
      recent: ({ limit = 5 } = {}) =>
        call(async () => {
          const timezone = (await engine.getConfig()).timezone
          /** @type {any[]} */
          const rows = ext.listActivity
            ? await ext.listActivity({ limit })
            : (await engine.getDashboard()).recentActivity.slice(0, limit)
          return rows.map((a) => ({
            type: a.kind === 'pr_reviewed' ? 'review' : a.kind,
            at: wallClock(a.occurredAt, timezone),
            repo: a.repository,
            ...(a.ref ? { ref: a.ref } : {}),
            ...(a.xpAwarded ? { xp: a.xpAwarded } : {}),
            ...(a.effect ? { effect: a.effect } : {}),
          }))
        }),
    },

    battles: {
      pending: () =>
        call(async () => {
          const seen = new Set((await uiConfig()).seenBattles ?? [])
          const unseen = (await engine.listBattles({ limit: 10 })).filter((b) => !seen.has(b.id)).reverse()
          return Promise.all(
            unseen.map(async (b) => {
              const full = await engine.getBattle(b.id)
              return {
                id: b.id,
                name: full.monster.name,
                hp: full.monster.maxHp,
                maxHp: full.monster.maxHp,
                triggerRef: `${full.pullRequest.repository}#${full.pullRequest.number}`,
              }
            }),
          )
        }),
      fight: (bossId) =>
        call(async () => {
          const b = await engine.getBattle(bossId)
          const seen = (await uiConfig()).seenBattles ?? []
          if (!seen.includes(bossId)) await engine.updateConfig({ ui: { seenBattles: [...seen, bossId] } })
          return {
            rounds: b.rounds.map((r) => ({
              actor: r.attacker === 'player' ? /** @type {const} */ ('hero') : /** @type {const} */ ('boss'),
              action: r.text,
              damage: r.damage,
              ...(r.crit ? { crit: true } : {}),
              bossHpAfter: r.monsterHp,
            })),
            victory: b.outcome === 'win',
            xpGained: b.rewards.xp,
            ...(b.rewards.itemId ? { itemUnlocked: toItem(await engine.getItem(b.rewards.itemId)) } : {}),
          }
        }),
    },

    inventory: {
      list: () =>
        call(async () => {
          const inv = await engine.listInventory()
          return {
            equipped: Object.values(inv.equipped)
              .filter(/** @returns {i is import('./shared/contracts.js').ItemDTO} */ (i) => Boolean(i))
              .map(toItem),
            bag: inv.items.filter((i) => !i.equippedIn).map((i) => toItem(i.item)),
          }
        }),
      equip: (itemId) =>
        call(async () => {
          await engine.equipItem({ itemId })
        }),
      unequip: (itemId) =>
        call(async () => {
          const inv = await engine.listInventory()
          const slot = inv.items.find((i) => i.item.id === itemId)?.equippedIn
          if (!slot) throw new CoreError('INVALID_STATE', `"${itemId}" is not equipped.`)
          await engine.unequipItem({ slot })
        }),
    },

    quests: {
      list: ({ status } = {}) =>
        call(async () => {
          const all = await engine.listQuests({})
          return all
            .map((q) => ({
              id: q.id,
              title: q.title,
              description: q.description,
              progress: q.progress.current,
              target: q.progress.target,
              status: /** @type {'active'|'done'} */ (q.status === 'active' ? 'active' : 'done'),
              rewardXp: q.reward.xp,
            }))
            .filter((q) => !status || q.status === status)
        }),
    },

    achievements: {
      list: () =>
        call(async () => {
          const all = await engine.listAchievements({})
          return all.map((a) =>
            a.unlocked
              ? {
                  id: a.id,
                  name: a.name,
                  description: a.description,
                  ...(a.unlockedAt ? { unlockedAt: a.unlockedAt } : {}),
                }
              : a.hidden
                ? { id: a.id, name: '???', description: a.description }
                : {
                    id: a.id,
                    name: a.name,
                    description: a.description,
                    progress: a.progress.current,
                    target: a.progress.target,
                  },
          )
        }),
    },

    duel: {
      run: (o) =>
        call(async () => {
          if (typeof ext.duel !== 'function') {
            throw new CoreError('INVALID_STATE', 'Duels need the real engine.')
          }
          return ext.duel(o)
        }),
    },

    config: {
      get: (key) =>
        call(async () => {
          const c = /** @type {any} */ (await engine.getConfig())
          switch (key) {
            case 'animation':
              return c.display.animation
            case 'color':
              return c.display.color !== 'never'
            case 'ascii':
              return c.display.unicode === 'never'
            case 'onboarded':
              return c.ui ? c.ui.onboarded : memory.onboarded
            case 'sound':
              return c.ui ? c.ui.sound : memory.sound
            case 'onboardingStep':
              return c.ui ? (c.ui.onboardingStep ?? undefined) : memory.onboardingStep
            default:
              return memory[key]
          }
        }),
      set: (key, value) =>
        call(async () => {
          switch (key) {
            case 'animation':
              await engine.updateConfig({ display: { animation: Boolean(value) } })
              break
            case 'color':
              await engine.updateConfig({ display: { color: value ? 'auto' : 'never' } })
              break
            case 'ascii':
              await engine.updateConfig({ display: { unicode: value ? 'never' : 'auto' } })
              break
            case 'onboarded':
              try {
                await engine.updateConfig({ ui: { onboarded: Boolean(value) } })
              } catch {
                memory.onboarded = value // an engine without ConfigDTO.ui (the fake) keeps it for this run only
              }
              break
            case 'sound':
              try {
                await engine.updateConfig({ ui: { sound: Boolean(value) } })
              } catch {
                memory.sound = value
              }
              break
            case 'onboardingStep':
              try {
                await engine.updateConfig({ ui: { onboardingStep: value === undefined ? null : String(value) } })
              } catch {
                memory.onboardingStep = value
              }
              break
            default:
              memory[key] = value
          }
        }),
    },
  }
  return core
}
