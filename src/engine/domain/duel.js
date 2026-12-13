// @ts-check
/**
 * Player-versus-player duel (pure). Two fighters, built only from public activity in one shared window, fight a
 * seeded battle. Same two logins and the same window always give the same fight, on any machine, in either
 * argument order, so a result can be replayed and checked by anyone.
 *
 * No equipment, buffs or private data take part: both sides are measured the same way, from the same kind of
 * evidence. The combat formulas follow the monster battles (PRD §9.5: max HP 50 + 5·level + 2·CON, attack
 * 5 + 1.5·STR, defence 0.2·STR + 0.3·CON, crit 5 + DEX capped at 40%).
 */
import { playerSnapshot } from './combat.js'
import { fnv1a32, mulberry32 } from './random.js'

export const DUEL_RULES_VERSION = 1
export const DUEL_MAX_ROUNDS = 40

/**
 * @typedef {{ login: string, level: number, stats: { str: number, con: number, dex: number } }} Fighter
 */

/** @param {string} login */
const key = (login) => login.toLowerCase()

/**
 * The seed depends on the pair (not their order) and the window end, so each rematch window is a new fight.
 * @param {string} loginA @param {string} loginB @param {string} windowEnd YYYY-MM-DD
 */
export function duelSeed(loginA, loginB, windowEnd) {
  const [first, second] = [key(loginA), key(loginB)].sort()
  return fnv1a32(`duel:v${DUEL_RULES_VERSION}:${first}:${second}:${windowEnd}`)
}

/** @param {number} attack @param {number} variance @param {number} crit @param {number} defence */
const hit = (attack, variance, crit, defence) => Math.max(1, Math.round(attack * variance * crit - defence * 0.5))

/**
 * @param {{ a: Fighter, b: Fighter, windowEnd: string }} input
 */
export function resolveDuel({ a, b, windowEnd }) {
  if (key(a.login) === key(b.login)) throw new RangeError('a duel needs two different players')
  // Sorted by login, so the fight does not depend on who challenged whom.
  const [x, y] = key(a.login) < key(b.login) ? [a, b] : [b, a]
  const seed = duelSeed(x.login, y.login, windowEnd)
  const next = mulberry32(seed)
  const sides = [
    { fighter: x, ...playerSnapshot({ level: x.level, stats: x.stats }) },
    { fighter: y, ...playerSnapshot({ level: y.level, stats: y.stats }) },
  ]
  const hp = [sides[0].maxHp, sides[1].maxHp]
  // Higher DEX moves first; a tie is decided by the seed.
  let turn = x.stats.dex === y.stats.dex ? (next() < 0.5 ? 0 : 1) : x.stats.dex > y.stats.dex ? 0 : 1
  /** @type {{ n: number, attacker: string, defender: string, damage: number, crit: boolean, hp: Record<string, number> }[]} */
  const rounds = []
  while (rounds.length < DUEL_MAX_ROUNDS && hp[0] > 0 && hp[1] > 0) {
    const att = sides[turn]
    const def = sides[1 - turn]
    const crit = next() * 100 < att.critPct
    const damage = hit(att.atk, 0.85 + 0.3 * next(), crit ? 1.5 : 1, def.def)
    hp[1 - turn] = Math.max(0, hp[1 - turn] - damage)
    rounds.push({
      n: rounds.length + 1,
      attacker: att.fighter.login,
      defender: def.fighter.login,
      damage,
      crit,
      hp: { [x.login]: hp[0], [y.login]: hp[1] },
    })
    turn = 1 - turn
  }
  // Out of rounds: the one with more HP left (as a share of their max) wins; an exact tie is a draw.
  const share = [hp[0] / sides[0].maxHp, hp[1] / sides[1].maxHp]
  const winnerIndex = hp[0] === 0 ? 1 : hp[1] === 0 ? 0 : share[0] === share[1] ? -1 : share[0] > share[1] ? 0 : 1
  return {
    seed,
    rulesVersion: DUEL_RULES_VERSION,
    fighters: sides.map((s, i) => ({
      login: s.fighter.login,
      level: s.fighter.level,
      stats: s.fighter.stats,
      maxHp: s.maxHp,
      attack: Math.round(s.atk * 10) / 10,
      defense: Math.round(s.def * 10) / 10,
      critChance: s.critPct,
      hpLeft: hp[i],
    })),
    rounds,
    winner: winnerIndex === -1 ? null : sides[winnerIndex].fighter.login,
    endedBy: hp[0] === 0 || hp[1] === 0 ? 'knockout' : 'rounds',
  }
}
