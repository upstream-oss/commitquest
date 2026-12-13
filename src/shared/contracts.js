// @ts-check
/**
 * Engine ↔ CLI contract: DTO typedefs and the Engine interface (#36).
 * Game rules behind the values live in docs/PRD.md §9. Owned by both
 * developers: changes need cross-review and contract sign-off.
 *
 * Runtime DTO checks live in src/engine/testing/dto-shapes.js and run in the
 * contract suite.
 */

/** Checked by the CLI at startup against `engine.apiVersion`. */
export const ENGINE_API_VERSION = 1

/** @typedef {import('./errors.js').ErrorCode} ErrorCode */
/** @typedef {import('./event-kinds.js').Slot} Slot */
/** @typedef {import('./event-kinds.js').Rarity} Rarity */
/** @typedef {import('./event-kinds.js').StatKey} StatKey */
/** @typedef {string} ActivityKind  Values owned by the engine (docs/PRD.md §9). */
/** @typedef {string} QuestType     Values owned by the engine (docs/PRD.md §9.8). */
/** @typedef {import('./event-kinds.js').QuestStatus} QuestStatus */

// ---------------------------------------------------------------- supporting

/**
 * @typedef {{
 *   mode: 'event'|'aggregate', eventWindowDays: number, backfillDays: number,
 *   earliestEventAt: string|null, backfillThrough: string|null,
 *   privateIncluded: boolean, lastFullSyncAt: string|null,
 *   labels: { events: 'event', backfill: 'aggregate' },
 *   demo?: boolean
 * }} CoverageDTO  `demo` is set by `init({ demo: true })` (see the contract suite).
 */

/**
 * @typedef {{
 *   id: string, name: string, description: string,
 *   source: 'streak'|'item'|'quest'|'system',
 *   grantedAt: string, expiresAt: string|null,
 *   effects: { type: string, stat?: StatKey|null, value?: number }[],
 *   labelOnly: boolean
 * }} BuffDTO
 */

/** @typedef {{ slot: Slot, itemId: string, name: string, rarity: Rarity }} EquippedDTO */

/**
 * @typedef {{
 *   id: string, kind: ActivityKind, repository: string, title: string,
 *   occurredAt: string, localDate: string, xpAwarded: number,
 *   coverage: 'event'|'aggregate'
 * }} ActivitySummaryDTO
 */

/**
 * @typedef {{
 *   id: string, name: string, description: string, hidden: boolean,
 *   unlocked: boolean, unlockedAt: string|null,
 *   progress: { current: number, target: number },
 *   reward: { xp: number, itemId: string|null }
 * }} AchievementDTO
 */

/**
 * @typedef {{
 *   id: string, occurredAt: string, monsterName: string,
 *   tier: 'easy'|'medium'|'hard'|'boss', outcome: 'win'|'loss',
 *   pullRequestTitle: string, repository: string, xpEarned: number,
 *   itemId: string|null
 * }} BattleSummaryDTO
 */

/** @typedef {{ base: number, bonus: number, effective: number }} StatValueDTO */

/**
 * @typedef {{
 *   currentDays: number, longestDays: number, multiplier: number,
 *   lastActiveDate: string|null, timezone: string, activeToday: boolean,
 *   label: string
 * }} StreakDTO
 */

// --------------------------------------------------------------------- DTOs

/**
 * @typedef {{
 *   username: string, className: string, classId: string,
 *   classProvisional: boolean, level: number,
 *   xp: { total: number, currentLevelXp: number, nextLevelXp: number,
 *         intoLevel: number, span: number, percent: number },
 *   stats: { str: StatValueDTO, int: StatValueDTO, dex: StatValueDTO, con: StatValueDTO },
 *   streak: StreakDTO,
 *   buffs: BuffDTO[],
 *   equipped: EquippedDTO[],
 *   achievements: { unlocked: number, total: number, recent: AchievementDTO[] },
 *   season: { id: string, start: string, end: string },
 *   coverage: CoverageDTO,
 *   updatedAt: string
 * }} CharacterDTO
 */

/**
 * @typedef {{
 *   id: string, title: string, description: string, type: QuestType,
 *   status: QuestStatus,
 *   progress: { current: number, target: number, percent: number },
 *   objectives: { metric: string, current: number, target: number }[],
 *   reward: { xp: number, itemId: string|null },
 *   periodKey: string, expiresAt: string|null,
 *   claimable: boolean, claimedAt: string|null
 * }} QuestDTO
 */

/**
 * @typedef {{
 *   character: CharacterDTO,
 *   recentActivity: ActivitySummaryDTO[],
 *   lastBattle: BattleSummaryDTO|null,
 *   quests: { daily: QuestDTO[], weekly: QuestDTO[] },
 *   sync: { lastSyncAt: string|null, stale: boolean, staleAfterMinutes: number },
 *   hints: string[]
 * }} DashboardDTO
 */

/**
 * @typedef {{
 *   id: string, name: string, description: string, rarity: Rarity, slot: Slot,
 *   statBonus: Partial<Record<StatKey, number>>, effects: object[],
 *   flavor: string|null, unique: boolean
 * }} ItemDTO
 */

/**
 * @typedef {{
 *   items: { item: ItemDTO, quantity: number, acquiredAt: string,
 *            equippedIn: Slot|null, source: string }[],
 *   equipped: Record<Slot, ItemDTO|null>,
 *   slots: Slot[],
 *   capacity: number,
 *   used: number
 * }} InventoryDTO
 */

/**
 * @typedef {{
 *   id: string, occurredAt: string,
 *   pullRequest: { number: number, title: string, repository: string, nodeId: string,
 *                  linesAdded: number, linesRemoved: number, filesChanged: number,
 *                  languages: string[] },
 *   challenge: { score: number, tier: string,
 *                factors: { size: number, files: number, reviews: number, languageDiversity: number } },
 *   monster: { id: string, name: string, tier: string, maxHp: number },
 *   player: { maxHp: number, attack: number, defense: number, critChance: number },
 *   rounds: { n: number, attacker: 'player'|'monster', damage: number, crit: boolean,
 *             playerHp: number, monsterHp: number, text: string }[],
 *   outcome: 'win'|'loss',
 *   rewards: { xp: number, itemId: string|null, achievementIds: string[] },
 *   seed: number,
 *   rulesVersion: number
 * }} BattleDTO
 */

/**
 * @typedef {{
 *   stats: { key: StatKey, label: string, value: number, base: number, bonus: number,
 *            formula: string, inputs: Record<string, number>, descriptor: string }[],
 *   totals: { commits: number, prsOpened: number, prsMerged: number, reviews: number,
 *             issuesClosed: number, repos: number, xp: number, battlesWon: number },
 *   window: { from: string, to: string }
 * }} StatsDTO
 */

/**
 * @typedef {{
 *   period: { from: string, to: string, label: 'week'|'month'|'season'|'all' },
 *   totals: { commits: number, prsOpened: number, prsMerged: number, reviews: number,
 *             issuesOpened: number, issuesClosed: number, repos: number, xpEarned: number,
 *             battlesWon: number, battlesLost: number, questsCompleted: number },
 *   deltas: Record<string, number>|null,
 *   streak: StreakDTO,
 *   level: number,
 *   coverage: CoverageDTO,
 *   generatedAt: string
 * }} StatusDTO
 */

/** @typedef {{ limit: number, remaining: number, resetAt: string|null, resource: string }} RateLimitDTO */

/**
 * @typedef {{
 *   authenticated: boolean, method: import('./event-kinds.js').AuthMethod,
 *   username: string|null, scopes: string[], rateLimit: RateLimitDTO|null
 * }} AuthStatusDTO
 */

/**
 * @typedef {{
 *   ok: boolean,
 *   checks: { id: string, status: 'pass'|'warn'|'fail', message: string, hint?: string }[],
 *   environment: { node: string, os: string, terminal: string, color: boolean|string,
 *                  unicode: boolean, tty: boolean },
 *   auth: { method: import('./event-kinds.js').AuthMethod, username?: string, scopes?: string[] },
 *   rateLimit: RateLimitDTO,
 *   storage: { dataDir: string, configDir: string, writable: boolean,
 *              journalBytes: number, lastSeq: number },
 *   coverage: CoverageDTO
 * }} DoctorReport
 */

/** @typedef {{ code: ErrorCode, message: string, hint?: string, details?: object, exitCode: number }} ErrorDTO */

/**
 * @typedef {{
 *   schemaVersion: 1,
 *   username: string|null,
 *   timezone: string,
 *   scope: { includePrivate: boolean, repos: { mode: 'all'|'include'|'exclude', list: string[] } },
 *   backfill: { days: number },
 *   sync: { auto: boolean, staleAfterMinutes: number, maxPages: number },
 *   gameplay: { streakActivity: 'any'|'commits', commitDailySoftCap: number,
 *               commitDailyHardCap: number, focusedAt: number, maxStreakMultiplier: number },
 *   display: { color: 'auto'|'always'|'never', unicode: 'auto'|'always'|'never',
 *              animation: boolean, width: 'auto'|number },
 *   ui?: { onboarded: boolean, onboardingStep: string|null, seenBattles: string[], sound?: boolean }
 * }} ConfigDTO
 */

/** @typedef {Record<string, unknown>} ConfigPatch  Partial<ConfigDTO>; deep-validated by the engine. */

// ------------------------------------------------------------ inputs/results

/**
 * @typedef {{
 *   phase: 'auth'|'fetch-events'|'fetch-contributions'|'normalize'|'award'|'battles'|'save'|'done',
 *   message: string, percent?: number,
 *   counts?: { events?: number, days?: number, newActivities?: number }
 * }} SyncProgress
 */

/**
 * @typedef {{
 *   username?: string, method?: import('./event-kinds.js').InitMethod,
 *   backfillDays?: number, includePrivate?: boolean, demo?: boolean,
 *   overwrite?: boolean, onProgress?: (p: SyncProgress) => void
 * }} InitInput
 */

/**
 * @typedef {{
 *   mode?: 'incremental'|'backfill'|'full', backfillDays?: number,
 *   includePrivate?: boolean, force?: boolean, onProgress?: (p: SyncProgress) => void
 * }} SyncInput
 */

/**
 * @typedef {{
 *   runId: string, startedAt: string, finishedAt: string,
 *   fetched: { events: number, contributionDays: number, pages: number },
 *   newActivities: number, duplicatesSkipped: number, xpAwarded: number,
 *   levelUps: { from: number, to: number }[],
 *   battles: BattleSummaryDTO[], achievements: AchievementDTO[], items: ItemDTO[],
 *   questsCompleted: QuestDTO[], character: CharacterDTO, coverage: CoverageDTO
 * }} SyncResult
 */

/** @typedef {SyncResult & { created: true }} InitResult */
/** @typedef {{ windowDays?: number, explain?: boolean }} StatsInput */
/** @typedef {{ period?: 'week'|'month'|'season'|'all' }} StatusInput */
/** @typedef {{ type?: QuestType, status?: QuestStatus, includeLocked?: boolean }} QuestListInput */
/** @typedef {{ periodKey?: string }} QuestPeriodInput */
/** @typedef {{ questId: string, periodKey?: string, dryRun?: boolean }} ClaimQuestInput */
/** @typedef {{ itemId: string, slot?: Slot }} EquipInput */
/** @typedef {{ slot: Slot }} SlotInput */
/** @typedef {{ unlocked?: boolean }} AchievementListInput */
/** @typedef {{ limit?: number, outcome?: 'win'|'loss' }} BattleListInput */
/** @typedef {{ token?: string, useKeychain?: boolean }} LoginInput */
/** @typedef {{ path: string, bytes: number, createdAt: string }} ExportResult */

// ---------------------------------------------------------------- interface

/**
 * @typedef {{
 *   readonly apiVersion: number,
 *   init(input: InitInput): Promise<InitResult>,
 *   sync(input?: SyncInput): Promise<SyncResult>,
 *   getDashboard(): Promise<DashboardDTO>,
 *   getProfile(): Promise<CharacterDTO>,
 *   getStats(input?: StatsInput): Promise<StatsDTO>,
 *   getStatus(input?: StatusInput): Promise<StatusDTO>,
 *   listQuests(input?: QuestListInput): Promise<QuestDTO[]>,
 *   getQuest(id: string, input?: QuestPeriodInput): Promise<QuestDTO>,
 *   listInventory(): Promise<InventoryDTO>,
 *   getItem(id: string): Promise<ItemDTO>,
 *   listAchievements(input?: AchievementListInput): Promise<AchievementDTO[]>,
 *   getAchievement(id: string): Promise<AchievementDTO>,
 *   listBattles(input?: BattleListInput): Promise<BattleSummaryDTO[]>,
 *   getBattle(id: string): Promise<BattleDTO>,
 *   claimQuest(input: ClaimQuestInput): Promise<QuestDTO>,
 *   equipItem(input: EquipInput): Promise<InventoryDTO>,
 *   unequipItem(input: SlotInput): Promise<InventoryDTO>,
 *   auth: {
 *     status(): Promise<AuthStatusDTO>,
 *     login(input?: LoginInput): Promise<AuthStatusDTO>,
 *     logout(): Promise<AuthStatusDTO>
 *   },
 *   getConfig(): Promise<ConfigDTO>,
 *   updateConfig(patch: ConfigPatch): Promise<ConfigDTO>,
 *   doctor(): Promise<DoctorReport>,
 *   exportData(): Promise<ExportResult>
 * }} Engine
 */

/** Engine method names for presence checks (CLI startup guard, contract tests). Additive helper. */
export const ENGINE_METHODS = Object.freeze([
  'init',
  'sync',
  'getDashboard',
  'getProfile',
  'getStats',
  'getStatus',
  'listQuests',
  'getQuest',
  'listInventory',
  'getItem',
  'listAchievements',
  'getAchievement',
  'listBattles',
  'getBattle',
  'claimQuest',
  'equipItem',
  'unequipItem',
  'getConfig',
  'updateConfig',
  'doctor',
  'exportData',
])

/** `engine.auth.*` method names. */
export const ENGINE_AUTH_METHODS = Object.freeze(['status', 'login', 'logout'])
