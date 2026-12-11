// @ts-check
/**
 * Shared enums used in the DTOs. Owned by both developers.
 *
 * Engine-internal enums (activity kinds, award types, quest metrics) are
 * added by the engine issues that define them; only the enums the DTOs and
 * the CLI need are here.
 */

/** @typedef {'weapon'|'offhand'|'head'|'body'|'trinket'} Slot */
/** @typedef {'common'|'uncommon'|'rare'|'epic'|'legendary'} Rarity */
/** @typedef {'str'|'int'|'dex'|'con'} StatKey */

/** @type {readonly Slot[]} */
export const SLOTS = Object.freeze(['weapon', 'offhand', 'head', 'body', 'trinket'])

/** @type {readonly Rarity[]} */
export const RARITIES = Object.freeze(['common', 'uncommon', 'rare', 'epic', 'legendary'])

/** @type {readonly StatKey[]} */
export const STAT_KEYS = Object.freeze(['str', 'int', 'dex', 'con'])

/** `StatusInput.period`. */
export const STATUS_PERIODS = Object.freeze(['week', 'month', 'season', 'all'])

/**
 * `QuestDTO.status`.
 * @type {readonly QuestStatus[]}
 */
export const QUEST_STATUSES = Object.freeze(['active', 'completed', 'claimed', 'locked'])

/** `BattleDTO.outcome`. */
export const BATTLE_OUTCOMES = Object.freeze(['win', 'loss'])

/** @typedef {'active'|'completed'|'claimed'|'locked'} QuestStatus */
/** @typedef {'env'|'keychain'|'gh'|'none'} AuthMethod */
/** @typedef {'env'|'keychain'|'gh'|'prompt'} InitMethod */

/**
 * `AuthStatusDTO.method`: how the current token was found.
 * @type {readonly AuthMethod[]}
 */
export const AUTH_METHODS = Object.freeze(['env', 'keychain', 'gh', 'none'])
/**
 * `InitInput.method`: how the caller wants to sign in.
 * @type {readonly InitMethod[]}
 */
export const INIT_METHODS = Object.freeze(['env', 'keychain', 'gh', 'prompt'])
/** `SyncInput.mode`. */
export const SYNC_MODES = Object.freeze(['incremental', 'backfill', 'full'])
