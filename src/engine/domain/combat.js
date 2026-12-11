// @ts-check
/**
 * Merged-PR battles (PRD sections 8.6 and 9.4, ADR-0001 D5 and D6). Pure: a
 * battle is a function of the PR, the player's stats at merge time, the
 * monster content and the rules version. The same PR always gives the same
 * battle, so a stored battle can be replayed and checked anywhere.
 *
 * - Seed: FNV-1a of `battle:<PR node id>`; generator: mulberry32.
 * - Draw order: monster pick, then per round player variance, player crit,
 *   monster variance, then the loot roll after a win.
 * - Only merged PRs seen as event detail fight. Aggregate or estimated
 *   activity never does.
 * - A win earns +10 base XP and a seeded loot roll; a loss costs nothing.
 *   Monster `xp_reward` is display-only (D6).
 */
import { fnv1a32, mulberry32 } from './random.js'
import { findItem, planGrant } from './inventory.js'

export const COMBAT_RULES_VERSION = 1
export const BATTLE_VICTORY_XP = 10
export const MAX_ROUNDS = 30
export const TIERS = /** @type {const} */ (['easy', 'medium', 'hard', 'boss'])

/**
 * @typedef {typeof TIERS[number]} Tier
 * @typedef {{ id: string, name: string, difficulty: Tier, hp: number, attack: number, xp_reward?: number,
 *   drop?: string, drop_chance?: number }} Monster
 * @typedef {{ additions?: number | null, deletions?: number | null, changedFiles?: number | null,
 *   reviewCount?: number | null, languageDiversity?: number | null }} PrDetail
 * @typedef {{ level: number, stats: { str: number, con: number, dex: number }, weaponFlat?: number,
 *   gearDef?: number }} PlayerInput
 */

/** @param {number} n @param {number} lo @param {number} hi */
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n))

/** @param {number} score @returns {Tier} */
export function tierFor(score) {
  if (score >= 85) return 'boss'
  if (score >= 60) return 'hard'
  if (score >= 30) return 'medium'
  return 'easy'
}

/**
 * Challenge score of a merged PR. Inputs GitHub did not provide count as 0 and are listed in `missing`.
 * @param {PrDetail} pr
 */
export function challengeScore(pr) {
  /** @type {string[]} */
  const missing = []
  /** @param {keyof PrDetail} key */
  const value = (key) => {
    const v = pr[key]
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v
    missing.push(key)
    return 0
  }
  const inputs = {
    linesChanged: value('additions') + value('deletions'),
    filesChanged: value('changedFiles'),
    reviewCount: value('reviewCount'),
    languageDiversity: value('languageDiversity'),
  }
  const raw =
    10 +
    Math.round(0.02 * inputs.linesChanged) +
    2 * inputs.filesChanged +
    3 * inputs.reviewCount +
    5 * inputs.languageDiversity
  const score = clamp(raw, 5, 100)
  return { score, tier: tierFor(score), inputs, missing }
}

/**
 * Pick a monster of the tier (sorted by id), or of the nearest tier, the lower one first.
 * @param {readonly Monster[]} monsters @param {Tier} tier @param {() => number} next
 */
export function pickMonster(monsters, tier, next) {
  const at = TIERS.indexOf(tier)
  const order = [tier]
  for (let d = 1; d < TIERS.length; d += 1) {
    if (at - d >= 0) order.push(TIERS[at - d])
    if (at + d < TIERS.length) order.push(TIERS[at + d])
  }
  const draw = next() // always drawn, so the rest of the sequence does not depend on the content
  for (const t of order) {
    const pool = monsters.filter((m) => m.difficulty === t).sort((a, b) => (a.id < b.id ? -1 : 1))
    if (pool.length) return pool[Math.floor(draw * pool.length)]
  }
  throw new RangeError('no monsters in content')
}

/** @param {PlayerInput} p */
export function playerSnapshot(p) {
  const { str, con, dex } = p.stats
  return {
    level: p.level,
    stats: { str, con, dex },
    maxHp: 50 + 5 * p.level + 2 * con,
    atk: 5 + 1.5 * str + (p.weaponFlat ?? 0),
    def: 0.2 * str + 0.3 * con + (p.gearDef ?? 0),
    critPct: Math.min(40, 5 + dex),
  }
}

/** @param {number} attack @param {number} variance @param {number} critMultiplier @param {number} defence */
const damage = (attack, variance, critMultiplier, defence) =>
  Math.max(1, Math.round(attack * variance * critMultiplier - defence * 0.5))

/**
 * Simulate the battle for one merged PR. Returns null when the activity must not fight.
 * @param {{ prNodeId: string, coverage?: string, pr: PrDetail, player: PlayerInput,
 *   monsters: readonly Monster[] }} input  `coverage` is 'event' for event detail (the default)
 */
export function resolveBattle({ prNodeId, coverage = 'event', pr, player, monsters }) {
  if (!prNodeId || coverage !== 'event') return null
  const id = `battle:${prNodeId}`
  const seed = fnv1a32(id)
  const next = mulberry32(seed)
  const challenge = challengeScore(pr)
  const monster = pickMonster(monsters, challenge.tier, next)
  const me = playerSnapshot(player)
  let playerHp = me.maxHp
  let monsterHp = monster.hp
  const rounds = []
  for (let round = 1; round <= MAX_ROUNDS && playerHp > 0 && monsterHp > 0; round += 1) {
    const variance = 0.85 + 0.3 * next()
    const crit = next() * 100 < me.critPct
    const hit = damage(me.atk, variance, crit ? 1.5 : 1, 0)
    monsterHp = Math.max(0, monsterHp - hit)
    const step = { round, playerDamage: hit, crit, monsterDamage: 0, playerHp, monsterHp }
    if (monsterHp > 0) {
      const taken = damage(monster.attack, 0.85 + 0.3 * next(), 1, me.def)
      playerHp = Math.max(0, playerHp - taken)
      step.monsterDamage = taken
      step.playerHp = playerHp
    }
    rounds.push(step)
  }
  const won = monsterHp === 0 || (playerHp > 0 && playerHp / me.maxHp > monsterHp / monster.hp)
  /** @type {string | null} */
  let drop = null
  if (won && monster.drop && typeof monster.drop_chance === 'number' && next() < monster.drop_chance) {
    drop = monster.drop
  }
  return {
    id,
    prNodeId,
    seed,
    combatRulesVersion: COMBAT_RULES_VERSION,
    challenge,
    monster: { id: monster.id, name: monster.name, tier: monster.difficulty, hp: monster.hp, attack: monster.attack },
    player: me,
    rounds,
    outcome: /** @type {'win'|'loss'} */ (won ? 'win' : 'loss'),
    rewards: { xp: won ? BATTLE_VICTORY_XP : 0, itemRef: drop },
  }
}

/**
 * Journal entries for a resolved battle, after its activity: the battle, then its XP and loot on a win.
 * The XP goes through the award formula, so the caller passes the streak multiplier at merge time, and the
 * engine's RULES_VERSION, which the award records (`combatRulesVersion` versions the battle, not the award).
 * @param {{ battle: NonNullable<ReturnType<typeof resolveBattle>>, activityId: string,
 *   inventory: import('./inventory.js').Inventory, items: readonly import('./inventory.js').Item[],
 *   multiplier?: number, rulesVersion: number }} input
 */
export function planBattleEntries({ battle, activityId, inventory, items, multiplier = 1, rulesVersion }) {
  if (!Number.isInteger(rulesVersion) || rulesVersion < 1)
    throw new RangeError('rulesVersion must be a positive integer')
  const { prNodeId } = battle
  /** @type {{ type: string, id?: string, payload: Record<string, unknown> }[]} */
  const entries = [{ type: 'battle', id: battle.id, payload: { ...battle, activityId } }]
  if (battle.outcome !== 'win') return entries
  entries.push({
    type: 'xp_award',
    id: `award:battle:${prNodeId}`,
    payload: {
      entryType: 'battle',
      activityId,
      battleId: battle.id,
      baseXp: BATTLE_VICTORY_XP,
      multiplier,
      awardedXp: Math.round(BATTLE_VICTORY_XP * multiplier),
      rulesVersion,
    },
  })
  if (battle.rewards.itemRef && findItem(items, battle.rewards.itemRef)) {
    const grant = planGrant({
      inventory,
      catalog: items,
      itemRef: battle.rewards.itemRef,
      id: `item:battle:${prNodeId}`,
      source: battle.id,
    })
    entries.push(...grant.entries)
  }
  return entries
}
