import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import {
  BATTLE_VICTORY_XP,
  MAX_ROUNDS,
  challengeScore,
  pickMonster,
  planBattleEntries,
  playerSnapshot,
  resolveBattle,
  tierFor,
} from '../../src/engine/domain/combat.js'
import {
  INVENTORY_SOFT_CAP,
  InventoryError,
  equipmentBonuses,
  findItem,
  inventoryView,
  planEquip,
  planGrant,
  planUnequip,
} from '../../src/engine/domain/inventory.js'
import { fnv1a32, mulberry32 } from '../../src/engine/domain/random.js'

const load = (dir) => {
  const url = new URL(`../../data/${dir}/`, import.meta.url)
  return readdirSync(url).map((f) => ({
    id: f.replace(/\.json$/, ''),
    ...JSON.parse(readFileSync(new URL(f, url), 'utf8')),
  }))
}
const monsters = load('monsters')
const items = load('items')
const player = { level: 5, stats: { str: 14, con: 12, dex: 11 } }
const medium = { additions: 120, deletions: 30, changedFiles: 4, reviewCount: 2, languageDiversity: 1 }
const empty = () => ({ items: [], equipped: {} })
const owned = (...ids) => ({ items: ids.map((itemId) => ({ itemId, quantity: 1 })), equipped: {} })

describe('challenge score and tier', () => {
  it('follows the PRD formula and clamps to 5..100', () => {
    assert.deepEqual(challengeScore(medium), {
      score: 32,
      tier: 'medium',
      inputs: { linesChanged: 150, filesChanged: 4, reviewCount: 2, languageDiversity: 1 },
      missing: [],
    })
    assert.equal(
      challengeScore({ additions: 0, deletions: 0, changedFiles: 0, reviewCount: 0, languageDiversity: 0 }).score,
      10,
    )
    assert.equal(
      challengeScore({ additions: 99_999, deletions: 0, changedFiles: 0, reviewCount: 0, languageDiversity: 0 }).score,
      100,
    )
  })

  it('maps tier boundaries', () => {
    for (const [score, tier] of [
      [5, 'easy'],
      [29, 'easy'],
      [30, 'medium'],
      [59, 'medium'],
      [60, 'hard'],
      [84, 'hard'],
      [85, 'boss'],
      [100, 'boss'],
    ]) {
      assert.equal(tierFor(score), tier, String(score))
    }
  })

  it('counts inputs GitHub did not send as 0 and says which', () => {
    const r = challengeScore({ additions: 10, deletions: null, changedFiles: 2 })
    assert.deepEqual(r.missing, ['deletions', 'reviewCount', 'languageDiversity'])
    assert.equal(r.score, 10 + 0 + 4)
  })
})

describe('battles', () => {
  it('reproduces known vectors from the seed (ADR-0001 D5)', () => {
    assert.equal(fnv1a32('battle:PR_kwDOAbc123'), 3473083441)
    const vectors = [
      [
        'PR_kwDOAbc123',
        medium,
        { tier: 'medium', monster: 'race-condition-raven', rounds: 3, outcome: 'win', playerHp: 82 },
      ],
      [
        'PR_small',
        { additions: 5, deletions: 1, changedFiles: 1, reviewCount: 0, languageDiversity: 1 },
        { tier: 'easy', monster: 'segfault-specter', rounds: 2, outcome: 'win', playerHp: 95 },
      ],
      [
        'PR_boss',
        { additions: 3000, deletions: 900, changedFiles: 30, reviewCount: 5, languageDiversity: 3 },
        { tier: 'boss', monster: 'release-hydra', rounds: 5, outcome: 'loss', playerHp: 0 },
      ],
    ]
    for (const [prNodeId, pr, want] of vectors) {
      const b = resolveBattle({ prNodeId, pr, player, monsters })
      assert.deepEqual(
        {
          tier: b.challenge.tier,
          monster: b.monster.id,
          rounds: b.rounds.length,
          outcome: b.outcome,
          playerHp: b.rounds.at(-1).playerHp,
        },
        want,
        prNodeId,
      )
    }
  })

  it('is identical every time for the same PR, and the record replays without the content', () => {
    const a = resolveBattle({ prNodeId: 'PR_x', pr: medium, player, monsters })
    const b = resolveBattle({ prNodeId: 'PR_x', pr: medium, player, monsters: [...monsters].reverse() })
    assert.deepEqual(a, b, 'content order does not matter')
    assert.deepEqual(JSON.parse(JSON.stringify(a)), a, 'plain JSON')
    assert.equal(a.combatRulesVersion, 1)
    assert.equal(a.seed, fnv1a32('battle:PR_x'))
    const stronger = resolveBattle({
      prNodeId: 'PR_x',
      pr: medium,
      player: { level: 40, stats: { str: 60, con: 60, dex: 30 } },
      monsters,
    })
    assert.notDeepEqual(
      stronger.player,
      a.player,
      'later stats would give another battle, which is why the stored record is replayed',
    )
    assert.deepEqual(a.player, playerSnapshot(player), 'the record keeps the stats it was fought with')
  })

  it('never fights for aggregate or estimated activity, or without a PR node id', () => {
    assert.equal(resolveBattle({ prNodeId: 'PR_x', coverage: 'aggregate', pr: medium, player, monsters }), null)
    assert.equal(resolveBattle({ prNodeId: 'PR_x', coverage: 'estimated', pr: medium, player, monsters }), null)
    assert.equal(resolveBattle({ prNodeId: '', pr: medium, player, monsters }), null)
  })

  it('falls back to the nearest tier, the lower one first', () => {
    const only = (difficulty, id) => ({ id, name: id, difficulty, hp: 10, attack: 1 })
    const next = () => 0
    assert.equal(pickMonster([only('hard', 'h'), only('easy', 'e')], 'boss', next).id, 'h')
    assert.equal(pickMonster([only('hard', 'h'), only('easy', 'e')], 'medium', next).id, 'e')
    assert.throws(() => pickMonster([], 'easy', next), RangeError)
  })

  it('ends after 30 rounds and then compares remaining HP percentage', () => {
    const wall = [{ id: 'wall', name: 'Wall', difficulty: 'easy', hp: 1000, attack: 1 }]
    const b = resolveBattle({
      prNodeId: 'PR_wall',
      pr: {},
      player: { level: 1, stats: { str: 0, con: 0, dex: 0 } },
      monsters: wall,
    })
    assert.equal(b.rounds.length, MAX_ROUNDS)
    const last = b.rounds.at(-1)
    assert.ok(last.playerHp > 0 && last.monsterHp > 0)
    assert.equal(b.outcome, last.playerHp / b.player.maxHp > last.monsterHp / 1000 ? 'win' : 'loss')
  })

  it('caps crit at 40% and deals at least 1 damage', () => {
    assert.equal(playerSnapshot({ level: 1, stats: { str: 0, con: 0, dex: 99 } }).critPct, 40)
    const armoured = resolveBattle({
      prNodeId: 'PR_armour',
      pr: {},
      player: { level: 1, stats: { str: 0, con: 0, dex: 0 }, gearDef: 1000 },
      monsters: [{ id: 'm', name: 'M', difficulty: 'easy', hp: 30, attack: 3 }],
    })
    for (const r of armoured.rounds) if (r.monsterDamage) assert.equal(r.monsterDamage, 1)
  })
})

describe('battle entries', () => {
  const win = resolveBattle({
    prNodeId: 'PR_small',
    pr: { additions: 5, deletions: 1, changedFiles: 1, reviewCount: 0, languageDiversity: 1 },
    player,
    monsters,
  })

  it('writes the battle, then +10 XP through the multiplier, under stable ids', () => {
    const entries = planBattleEntries({
      rulesVersion: 1,
      battle: win,
      activityId: 'act:rest:1',
      inventory: empty(),
      items,
      multiplier: 1.45,
    })
    assert.deepEqual(
      entries.map((e) => [e.type, e.id]),
      [
        ['battle', 'battle:PR_small'],
        ['xp_award', 'award:battle:PR_small'],
      ],
    )
    assert.equal(entries[1].payload.baseXp, BATTLE_VICTORY_XP)
    assert.equal(entries[1].payload.awardedXp, 15)
    assert.equal(entries[1].payload.rulesVersion, 1)
    assert.throws(() => planBattleEntries({ battle: win, activityId: 'x', inventory: empty(), items }), RangeError)
    assert.equal(entries[0].payload.activityId, 'act:rest:1')
  })

  it('a loss writes the battle only: no XP, no item, nothing taken', () => {
    const loss = resolveBattle({
      prNodeId: 'PR_boss',
      pr: { additions: 3000, deletions: 900, changedFiles: 30, reviewCount: 5, languageDiversity: 3 },
      player,
      monsters,
    })
    assert.equal(loss.outcome, 'loss')
    assert.deepEqual(
      planBattleEntries({
        rulesVersion: 1,
        battle: loss,
        activityId: 'act:rest:2',
        inventory: owned('cache-crystal'),
        items,
      }).map((e) => e.type),
      ['battle'],
    )
  })

  it('grants the loot once under the battle id, and skips a unique item already owned', () => {
    const dropped = { ...win, rewards: { xp: 10, itemRef: 'immutable-tag' } }
    const first = planBattleEntries({
      rulesVersion: 1,
      battle: dropped,
      activityId: 'act:rest:1',
      inventory: empty(),
      items,
    })
    assert.deepEqual(first.at(-1), {
      type: 'item_grant',
      id: 'item:battle:PR_small',
      payload: { itemId: 'immutable-tag', quantity: 1, source: 'battle:PR_small' },
    })
    const again = planBattleEntries({
      rulesVersion: 1,
      battle: dropped,
      activityId: 'act:rest:1',
      inventory: owned('immutable-tag'),
      items,
    })
    assert.ok(!again.some((e) => e.type === 'item_grant'))
  })

  it('resolves a drop that content names by display name', () => {
    assert.equal(findItem(items, "Debugger's Lens")?.id, 'debuggers-lens')
    const lens = { ...win, rewards: { xp: 10, itemRef: "Debugger's Lens" } }
    assert.equal(
      planBattleEntries({ rulesVersion: 1, battle: lens, activityId: 'a', inventory: empty(), items }).at(-1).payload
        .itemId,
      'debuggers-lens',
    )
  })

  it('rolls loot from the same seed, so the same PR drops the same item', () => {
    const rolls = new Set()
    for (let i = 0; i < 5; i += 1)
      rolls.add(JSON.stringify(resolveBattle({ prNodeId: 'PR_loot', pr: medium, player, monsters }).rewards))
    assert.equal(rolls.size, 1)
    const next = mulberry32(fnv1a32('battle:PR_loot'))
    assert.ok(next() >= 0)
  })
})

describe('inventory', () => {
  it('equips into the item slot and swaps in one entry', () => {
    const inv = {
      items: [
        { itemId: 'cache-crystal', quantity: 1 },
        { itemId: 'parser-prism', quantity: 1 },
      ],
      equipped: { head: 'cache-crystal' },
    }
    const plan = planEquip({ inventory: inv, catalog: items, itemId: 'parser-prism' })
    assert.deepEqual(plan.entries, [{ type: 'item_equip', payload: { slot: 'head', itemId: 'parser-prism' } }])
    assert.equal(plan.replaced, 'cache-crystal')
    assert.deepEqual(
      planEquip({ inventory: inv, catalog: items, itemId: 'cache-crystal' }).entries,
      [],
      'already equipped',
    )
  })

  it('refuses items not owned, the wrong slot, items without a slot and unknown slots', () => {
    const reason = (fn) => {
      try {
        fn()
      } catch (e) {
        assert.ok(e instanceof InventoryError)
        return e.reason
      }
      return 'none'
    }
    assert.equal(
      reason(() => planEquip({ inventory: empty(), catalog: items, itemId: 'parser-prism' })),
      'not-owned',
    )
    assert.equal(
      reason(() =>
        planEquip({ inventory: owned('parser-prism'), catalog: items, itemId: 'parser-prism', slot: 'weapon' }),
      ),
      'wrong-slot',
    )
    const noSlot = [{ id: 'old', name: 'Old' }]
    assert.equal(
      reason(() => planEquip({ inventory: owned('old'), catalog: noSlot, itemId: 'old' })),
      'not-equippable',
    )
    assert.equal(
      reason(() => planEquip({ inventory: empty(), catalog: items, itemId: 'nope' })),
      'unknown-item',
    )
    assert.equal(
      reason(() => planUnequip({ inventory: empty(), slot: 'cape' })),
      'unknown-slot',
    )
  })

  it('unequips a filled slot and does nothing for an empty one', () => {
    assert.deepEqual(planUnequip({ inventory: { items: [], equipped: { weapon: 'x' } }, slot: 'weapon' }).entries, [
      { type: 'item_unequip', payload: { slot: 'weapon' } },
    ])
    assert.deepEqual(planUnequip({ inventory: empty(), slot: 'weapon' }).entries, [])
  })

  it('keeps 50 items in the inventory and puts the rest in the stash', () => {
    const many = { items: Array.from({ length: 53 }, (_, i) => ({ itemId: `i${i}`, quantity: 1 })), equipped: {} }
    const view = inventoryView(many)
    assert.equal(view.items.length, INVENTORY_SOFT_CAP)
    assert.deepEqual(
      view.stash.map((i) => i.itemId),
      ['i50', 'i51', 'i52'],
    )
  })

  it('a common item can be granted again; a unique one cannot', () => {
    assert.equal(
      planGrant({
        inventory: owned('cache-crystal'),
        catalog: items,
        itemRef: 'cache-crystal',
        id: 'item:x',
        source: 's',
      }).entries.length,
      1,
    )
    assert.equal(
      planGrant({
        inventory: owned('immutable-tag'),
        catalog: items,
        itemRef: 'immutable-tag',
        id: 'item:y',
        source: 's',
      }).skipped,
      'unique-owned',
    )
  })

  it('sums equipped stat bonuses and lists their sources', () => {
    const inv = { items: [], equipped: { weapon: 'immutable-tag', head: 'cache-crystal' } }
    const { total, sources } = equipmentBonuses(inv, items)
    assert.deepEqual(total, { str: 5, int: 3, dex: 2, con: 0 })
    assert.equal(sources.length, 3)
  })

  it('every item in content has a slot', () => {
    for (const item of items) assert.ok(item.slot, item.id)
  })
})
