// @ts-check
/**
 * Fold journal entries into the snapshot state (DATA_MODELS.md §4, §10.3).
 * Pure: no I/O, no clock. Entries are applied strictly in `seq` order.
 *
 * This module owns only the journal-derived parts of the state: XP total,
 * inventory, achievements, quest claims, buffs, battles and counters.
 * `character`, `streak` and `coverage` are computed by the domain (#31, #32)
 * and arrive as `state_set` entries, written in the same group as the facts
 * they go with, so replay restores them too.
 */
import { CommitQuestError } from '../../shared/errors.js'

export const STATE_SCHEMA_VERSION = 1
export const RECENT_BATTLES = 200
/** The parts of the state a write may replace as a whole (`set`), journaled as `state_set`. */
export const SETTABLE = Object.freeze(['character', 'streak', 'coverage'])
const SLOTS = ['weapon', 'offhand', 'head', 'body', 'trinket']

/** @typedef {import('./journal.js').JournalEntry} JournalEntry */

export function emptyState() {
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    meta: { createdAt: /** @type {string|null} */ (null), updatedAt: /** @type {string|null} */ (null), lastSeq: 0 },
    character: /** @type {object|null} */ (null),
    streak: /** @type {object|null} */ (null),
    coverage: /** @type {object|null} */ (null),
    xp: { total: 0 },
    inventory: {
      items: /** @type {{ itemId: string, quantity: number, acquiredAt: string, source: string|null }[]} */ ([]),
      equipped: /** @type {Record<string, string|null>} */ (Object.fromEntries(SLOTS.map((s) => [s, null]))),
    },
    achievements: { unlocked: /** @type {{ id: string, unlockedAt: string }[]} */ ([]) },
    quests: { claims: /** @type {{ questId: string, periodKey: string, claimedAt: string }[]} */ ([]) },
    buffs: /** @type {Record<string, any>[]} */ ([]),
    battles: { recent: /** @type {Record<string, any>[]} */ ([]), counters: { won: 0, lost: 0 } },
    counters: { activityEvents: 0, xpAwards: 0 },
    derivedFingerprint: 'journal:0',
  }
}

/** @typedef {ReturnType<typeof emptyState>} StoreState */

/** @param {JournalEntry} entry @param {string} problem */
const invalid = (entry, problem) =>
  new CommitQuestError('CQ_DATA_CORRUPT', `Journal entry ${entry.seq} (${entry.id}): ${problem}.`, {
    hint: 'Run `commitquest doctor`.',
    details: { seq: entry.seq, id: entry.id },
  })

/**
 * Apply one entry in place.
 * @param {StoreState} state @param {JournalEntry} entry
 */
export function applyEntry(state, entry) {
  if (entry.seq <= state.meta.lastSeq) throw invalid(entry, `seq is not after ${state.meta.lastSeq}`)
  const p = entry.payload
  switch (entry.type) {
    case 'activity':
      state.counters.activityEvents += 1
      break
    case 'xp_award':
    case 'xp_correction': {
      // Safe integers only: past 2^53 sums silently lose precision or become Infinity, which JSON stores as null.
      if (!Number.isSafeInteger(p.awardedXp)) throw invalid(entry, 'awardedXp must be a safe integer')
      const total = state.xp.total + p.awardedXp
      if (!Number.isSafeInteger(total) || total < 0) throw invalid(entry, `XP total ${total} is out of range`)
      state.xp.total = total
      if (entry.type === 'xp_award') state.counters.xpAwards += 1
      break
    }
    case 'battle':
      if (p.outcome !== 'win' && p.outcome !== 'loss') throw invalid(entry, 'outcome must be win or loss')
      state.battles.recent.push(p)
      if (state.battles.recent.length > RECENT_BATTLES) state.battles.recent.shift()
      state.battles.counters[p.outcome === 'win' ? 'won' : 'lost'] += 1
      break
    case 'achievement_unlock':
      if (typeof p.achievementId !== 'string') throw invalid(entry, 'achievementId is required')
      if (!state.achievements.unlocked.some((a) => a.id === p.achievementId)) {
        state.achievements.unlocked.push({ id: p.achievementId, unlockedAt: p.unlockedAt ?? entry.at })
      }
      break
    case 'item_grant': {
      if (typeof p.itemId !== 'string') throw invalid(entry, 'itemId is required')
      const quantity = p.quantity ?? 1
      if (!Number.isSafeInteger(quantity) || quantity < 1) throw invalid(entry, 'quantity must be a positive integer')
      const owned = state.inventory.items.find((i) => i.itemId === p.itemId)
      if (owned && !Number.isSafeInteger(owned.quantity + quantity))
        throw invalid(entry, `quantity of ${p.itemId} is out of range`)
      if (owned) owned.quantity += quantity
      else state.inventory.items.push({ itemId: p.itemId, quantity, acquiredAt: entry.at, source: p.source ?? null })
      break
    }
    case 'item_equip':
      if (!SLOTS.includes(p.slot)) throw invalid(entry, `unknown slot ${p.slot}`)
      if (!state.inventory.items.some((i) => i.itemId === p.itemId)) throw invalid(entry, `${p.itemId} is not owned`)
      state.inventory.equipped[p.slot] = p.itemId
      break
    case 'item_unequip':
      if (!SLOTS.includes(p.slot)) throw invalid(entry, `unknown slot ${p.slot}`)
      state.inventory.equipped[p.slot] = null
      break
    case 'quest_claim':
      if (typeof p.questId !== 'string' || typeof p.periodKey !== 'string')
        throw invalid(entry, 'questId and periodKey are required')
      state.quests.claims.push({ questId: p.questId, periodKey: p.periodKey, claimedAt: p.claimedAt ?? entry.at })
      break
    case 'buff_grant':
      if (typeof p.id !== 'string') throw invalid(entry, 'buff id is required')
      state.buffs = state.buffs.filter((b) => b.id !== p.id)
      state.buffs.push(p)
      break
    case 'buff_expire':
      if (typeof p.id !== 'string') throw invalid(entry, 'buff id is required')
      state.buffs = state.buffs.filter((b) => b.id !== p.id)
      break
    case 'state_set': {
      const values = p.values
      if (typeof values !== 'object' || values === null || Array.isArray(values))
        throw invalid(entry, 'values must be an object')
      for (const key of Object.keys(values)) {
        if (!SETTABLE.includes(key)) throw invalid(entry, `cannot set ${key}`)
      }
      Object.assign(state, structuredClone(values))
      break
    }
    case 'adjustment': // audit record; the XP itself is an xp_award with entryType "adjustment"
    case 'pr_identity': // read by sync to plan a battle; no state of its own
    case 'private_mark': // read by sync to keep private activity private; no state of its own
    case 'snapshot':
      break
    default:
      throw invalid(entry, `unknown type ${String(/** @type {any} */ (entry).type)}`)
  }
  state.meta.lastSeq = entry.seq
  state.derivedFingerprint = `journal:${entry.seq}`
  return state
}

/**
 * Fold entries (any order; sorted by seq here) onto a base state.
 * @param {JournalEntry[]} entries @param {StoreState} [base]
 */
export function foldEntries(entries, base = emptyState()) {
  const state = structuredClone(base)
  for (const entry of [...entries].sort((a, b) => a.seq - b.seq)) applyEntry(state, entry)
  return state
}

/**
 * The journal-derived part of a state, for "rebuild equals snapshot" checks.
 * @param {StoreState} state
 */
export function derivedView(state) {
  const { meta, character: _c, streak: _s, coverage: _v, ...rest } = state
  return { lastSeq: meta.lastSeq, ...rest }
}
