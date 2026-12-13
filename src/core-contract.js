// @ts-check
/**
 * UI-facing core contract (UX spec §4). The CLI consumes ONLY this.
 * `src/core.js` decides what implements it (mock today; an adapter over
 * Person A's Engine — docs/architecture/MODULE_CONTRACTS.md — later).
 * Deltas vs. the Engine API are tracked in docs/contract-requests.md.
 */

/** @typedef {{ login: string, name?: string }} Profile */
/** @typedef {'common'|'rare'|'epic'|'legendary'} Rarity */
/** @typedef {{ id: string, name: string, rarity: Rarity, slot: string, description: string }} Item */
/** @typedef {{ name: string, xpBonusPct: number }} Buff */
/**
 * @typedef {{
 *   name: string, class: string, level: number, xp: number, xpToNext: number,
 *   stats: { str: number, int: number, dex: number, con: number },
 *   streakDays: number, buffs: Buff[], equipped: Item[]
 * }} Character
 */
/**
 * @typedef {{ id: string, title: string, description: string, progress: number, target: number,
 *   status: 'active'|'done', rewardXp: number, rewardItem?: Item }} Quest
 */
/** @typedef {{ id: string, name: string, description: string, unlockedAt?: string, progress?: number, target?: number }} Achievement */
/** @typedef {{ id: string, name: string, hp: number, maxHp: number, triggerRef: string }} Boss */
/**
 * @typedef {{ type: 'commit'|'pr_opened'|'pr_merged'|'review'|'issue_opened'|'issue_closed'|'streak', at: string, repo: string,
 *   ref?: string, xp?: number, effect?: string }} ActivityEvent
 */
/** @typedef {{ actor: 'hero'|'boss', action: string, damage: number, crit?: boolean, bossHpAfter: number }} BattleRound */
/**
 * @typedef {{ rounds: BattleRound[], victory: boolean, xpGained: number,
 *   leveledUp?: { from: number, to: number, statGains: Partial<Record<'str'|'int'|'dex'|'con', number>> },
 *   itemUnlocked?: Item }} BattleResult
 */
/** @typedef {{ id: string, label: string, state: 'start'|'done'|'error', detail?: string }} SyncStep */
/** @typedef {{ commits: number, pullRequests: number, reviews: number, issuesClosed: number, xpGained: number, level: number, className: string }} SyncSummary */

/**
 * @typedef {{
 *   login: string, level: number, stats: { str: number, con: number, dex: number }, maxHp: number,
 *   attack: number, defense: number, critChance: number, hpLeft: number,
 *   xp?: number, activities?: number, activeDays?: number, streakDays?: number
 * }} DuelFighter
 */
/**
 * @typedef {{
 *   window: { from: string, to: string, days: number }, complete: boolean, seed: number, rulesVersion: number,
 *   challenger?: string, fighters: DuelFighter[],
 *   rounds: { n: number, attacker: string, defender: string, damage: number, crit: boolean, hp: Record<string, number> }[],
 *   winner: string|null, endedBy: 'knockout'|'rounds'
 * }} DuelResult
 */

/**
 * @typedef {{
 *   auth: {
 *     status(): Promise<{ authenticated: boolean, login?: string }>,
 *     login(cb?: { onDeviceCode?: (d: { code: string, url: string }) => void, onWaiting?: () => void }): Promise<Profile>,
 *     logout(): Promise<void>,
 *   },
 *   sync: { run(cb?: { user?: string, onStep?: (s: SyncStep) => void, onProgress?: (pct: number) => void }): Promise<SyncSummary> },
 *   character: { get(): Promise<Character> },
 *   activity: {
 *     recent(o?: { limit?: number }): Promise<ActivityEvent[]>,
 *     subscribe?(fn: (e: ActivityEvent) => void): () => void,
 *   },
 *   battles: { pending(): Promise<Boss[]>, fight(bossId: string): Promise<BattleResult> },
 *   inventory: { list(): Promise<{ equipped: Item[], bag: Item[] }>, equip(itemId: string): Promise<void>, unequip(itemId: string): Promise<void> },
 *   quests: { list(o?: { status?: 'active'|'done' }): Promise<Quest[]> },
 *   achievements: { list(): Promise<Achievement[]> },
 *   duel: { run(o: { opponent: string, challenger?: string, windowDays?: number }): Promise<DuelResult> },
 *   config: { get(key: string): Promise<unknown>, set(key: string, value: unknown): Promise<void> },
 * }} Core
 */

export const CORE_ERROR_CODES = Object.freeze([
  'AUTH_REQUIRED',
  'RATE_LIMITED',
  'NETWORK',
  'NOT_FOUND',
  'INVALID_STATE',
  'UNKNOWN',
])

/** @typedef {'AUTH_REQUIRED'|'RATE_LIMITED'|'NETWORK'|'NOT_FOUND'|'INVALID_STATE'|'UNKNOWN'} CoreErrorCode */

export class CoreError extends Error {
  /**
   * @param {CoreErrorCode} code
   * @param {string} message
   * @param {{ retryAfter?: number, cause?: unknown, engineCode?: string, details?: object }} [o]  retryAfter in seconds;
   *   details: the engine's ErrorDTO details, passed through to --json (redacted there);
   *   engineCode: the engine's CQ_* code, set by the engine adapter so --json reports it exactly
   */
  constructor(code, message, o = {}) {
    super(message, o.cause === undefined ? undefined : { cause: o.cause })
    this.name = 'CoreError'
    /** @type {CoreErrorCode} */
    this.code = CORE_ERROR_CODES.includes(code) ? code : 'UNKNOWN'
    /** @type {number | undefined} */
    this.retryAfter = o.retryAfter
    /** @type {string | undefined} */
    this.engineCode = o.engineCode
    /** @type {object | undefined} */
    this.details = o.details
  }
}

/** @param {unknown} e @returns {e is CoreError} */
export function isCoreError(e) {
  return (
    e instanceof CoreError ||
    (typeof e === 'object' &&
      e !== null &&
      CORE_ERROR_CODES.includes(/** @type {any} */ (e).code) &&
      /** @type {any} */ (e).name === 'CoreError')
  )
}
