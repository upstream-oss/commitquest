// @ts-check
/**
 * Engine contract suite (#36). The same assertions run
 * against the fake engine now and the real engine later; both must pass.
 *
 *   runEngineContract({
 *     name: 'fake engine',
 *     create: (scenario) => createFakeEngine({ scenario }),
 *     holdLock: (engine) => engine.holdLock(),
 *   })
 *
 * `create(scenario)` must return an engine in the given state:
 *   'new'       no character; signed in with a token that has the `repo` scope
 *   'mid-game'  a character with at least one claimable quest, one owned but
 *               unequipped item, one battle, and new activity waiting to sync
 *   'end-game'  a level-99 character
 *   'corrupt'   saved state that cannot be read or rebuilt
 * `holdLock(engine)` simulates another process holding the store lock and
 * returns a release function.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { ENGINE_API_VERSION, ENGINE_AUTH_METHODS, ENGINE_METHODS } from '../../shared/contracts.js'
import { CommitQuestError, EXIT_CODES, isCommitQuestError } from '../../shared/errors.js'
import { checkShape, SHAPES } from './dto-shapes.js'

/** @typedef {import('../../shared/contracts.js').Engine} Engine */
/** @typedef {'new'|'mid-game'|'end-game'|'corrupt'} Scenario */

/**
 * @param {unknown} value
 * @param {string} name  a key of SHAPES
 */
export function assertShape(value, name) {
  const shape = /** @type {Record<string, unknown>} */ (SHAPES)[name]
  if (!shape) throw new TypeError(`assertShape: unknown shape ${name}`)
  const problems = checkShape(value, shape)
  assert.deepEqual(problems, [], `${name} does not match the contract:\n  ${problems.slice(0, 12).join('\n  ')}`)
  assert.deepEqual(JSON.parse(JSON.stringify(value)), value, `${name} must be plain JSON`)
}

/**
 * @param {Promise<unknown>} promise
 * @param {string} code
 */
export async function assertRejectsWith(promise, code) {
  await assert.rejects(promise, (/** @type {any} */ err) => {
    assert.ok(isCommitQuestError(err), `expected a CommitQuestError, got ${err?.name}: ${err?.message}`)
    assert.equal(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`)
    assert.equal(err.exitCode, EXIT_CODES[err.code], 'exitCode must match EXIT_CODES')
    assert.equal(typeof err.message, 'string')
    return true
  })
}

/**
 * @param {{
 *   name: string,
 *   create: (scenario: Scenario) => Engine | Promise<Engine>,
 *   holdLock: (engine: Engine) => (() => void) | Promise<() => void>,
 * }} harness
 */
export function runEngineContract({ name, create, holdLock }) {
  describe(`engine contract: ${name}`, () => {
    describe('surface', () => {
      it('exposes apiVersion and every method of the Engine interface', async () => {
        const engine = await create('mid-game')
        assert.equal(engine.apiVersion, ENGINE_API_VERSION)
        for (const m of ENGINE_METHODS)
          assert.equal(typeof (/** @type {any} */ (engine)[m]), 'function', `missing ${m}()`)
        for (const m of ENGINE_AUTH_METHODS)
          assert.equal(typeof (/** @type {any} */ (engine.auth)[m]), 'function', `missing auth.${m}()`)
      })

      it('returns promises from every method', async () => {
        const engine = await create('new')
        const p = engine.getProfile()
        assert.ok(p instanceof Promise)
        await p.catch(() => {})
      })
    })

    describe('before init', () => {
      it('read methods and sync throw CQ_NOT_INITIALIZED with a hint', async () => {
        const engine = await create('new')
        const calls = {
          getDashboard: () => engine.getDashboard(),
          getProfile: () => engine.getProfile(),
          getStats: () => engine.getStats(),
          getStatus: () => engine.getStatus(),
          listQuests: () => engine.listQuests(),
          getQuest: () => engine.getQuest('branch-warmup'),
          listInventory: () => engine.listInventory(),
          getItem: () => engine.getItem('cache-crystal'),
          listAchievements: () => engine.listAchievements(),
          getAchievement: () => engine.getAchievement('first-blood'),
          listBattles: () => engine.listBattles(),
          getBattle: () => engine.getBattle('battle-0001'),
          claimQuest: () => engine.claimQuest({ questId: 'branch-warmup' }),
          equipItem: () => engine.equipItem({ itemId: 'cache-crystal' }),
          unequipItem: () => engine.unequipItem({ slot: 'trinket' }),
          sync: () => engine.sync(),
          exportData: () => engine.exportData(),
        }
        for (const [label, call] of Object.entries(calls)) {
          await assert.rejects(call(), (/** @type {any} */ err) => {
            assert.equal(err.code, 'CQ_NOT_INITIALIZED', `${label}: got ${err.code}`)
            assert.equal(err.exitCode, 5)
            assert.ok(err.hint, `${label}: missing hint`)
            return true
          })
        }
      })

      it('auth.status, getConfig and doctor work', async () => {
        const engine = await create('new')
        assertShape(await engine.auth.status(), 'AuthStatusDTO')
        assertShape(await engine.getConfig(), 'ConfigDTO')
        const report = await engine.doctor()
        assertShape(report, 'DoctorReport')
        assert.ok(
          report.checks.some((c) => c.status !== 'pass' && c.hint),
          'doctor should point at `init`',
        )
      })
    })

    describe('init', () => {
      it('creates a character from GitHub and refuses to run twice', async () => {
        const engine = await create('new')
        /** @type {string[]} */
        const phases = []
        const result = await engine.init({ onProgress: (p) => phases.push(p.phase) })
        assertShape(result, 'InitResult')
        assert.equal(result.created, true)
        assert.equal(phases.at(-1), 'done')
        assert.ok(!result.coverage.demo)
        assertShape(await engine.getProfile(), 'CharacterDTO')
        await assertRejectsWith(engine.init({}), 'CQ_ALREADY_INITIALIZED')
        assertShape(await engine.init({ overwrite: true }), 'InitResult')
      })

      it('demo init works offline and marks coverage.demo', async () => {
        const engine = await create('new')
        await engine.auth.logout()
        const result = await engine.init({ demo: true })
        assertShape(result, 'InitResult')
        assert.equal(result.coverage.demo, true)
        assert.equal(result.fetched.pages, 0)
        assert.equal((await engine.getProfile()).coverage.demo, true)
      })

      it('needs auth unless demo, and validates input', async () => {
        const engine = await create('new')
        await assertRejectsWith(engine.init({ backfillDays: 400 }), 'CQ_USAGE')
        await engine.auth.logout()
        await assertRejectsWith(engine.init({}), 'CQ_AUTH_MISSING')
        await assertRejectsWith(engine.getProfile(), 'CQ_NOT_INITIALIZED')
      })

      it('fresh characters have valid empty states', async () => {
        const engine = await create('new')
        await engine.init({})
        assertShape(await engine.listInventory(), 'InventoryDTO')
        const battles = await engine.listBattles()
        assert.ok(Array.isArray(battles))
        battles.forEach((b) => assertShape(b, 'BattleSummaryDTO'))
        const dashboard = await engine.getDashboard()
        assertShape(dashboard, 'DashboardDTO')
      })
    })

    for (const scenario of /** @type {const} */ (['mid-game', 'end-game'])) {
      describe(`reads (${scenario})`, () => {
        it('every read method returns a valid DTO', async () => {
          const engine = await create(scenario)
          assertShape(await engine.getDashboard(), 'DashboardDTO')
          assertShape(await engine.getProfile(), 'CharacterDTO')
          assertShape(await engine.getStats(), 'StatsDTO')
          assertShape(await engine.getStats({ windowDays: 7, explain: true }), 'StatsDTO')
          for (const period of /** @type {const} */ (['week', 'month', 'season', 'all'])) {
            const status = await engine.getStatus({ period })
            assertShape(status, 'StatusDTO')
            assert.equal(status.period.label, period)
          }
          const quests = await engine.listQuests({ includeLocked: true })
          quests.forEach((q) => assertShape(q, 'QuestDTO'))
          if (quests.length) assertShape(await engine.getQuest(quests[0].id), 'QuestDTO')
          const inventory = await engine.listInventory()
          assertShape(inventory, 'InventoryDTO')
          if (inventory.items.length) assertShape(await engine.getItem(inventory.items[0].item.id), 'ItemDTO')
          const achievements = await engine.listAchievements()
          achievements.forEach((a) => assertShape(a, 'AchievementDTO'))
          if (achievements.length) assertShape(await engine.getAchievement(achievements[0].id), 'AchievementDTO')
          const battles = await engine.listBattles({ limit: 200 })
          battles.forEach((b) => assertShape(b, 'BattleSummaryDTO'))
          if (battles.length) assertShape(await engine.getBattle(battles[0].id), 'BattleDTO')
          assertShape(await engine.auth.status(), 'AuthStatusDTO')
          assertShape(await engine.getConfig(), 'ConfigDTO')
          assertShape(await engine.doctor(), 'DoctorReport')
          assertShape(await engine.exportData(), 'ExportResult')
        })

        it('levels and XP are consistent', async () => {
          const engine = await create(scenario)
          const { level, xp } = await engine.getProfile()
          assert.ok(level >= 1 && level <= 99)
          assert.equal(xp.intoLevel, xp.total - xp.currentLevelXp)
          assert.equal(xp.span, xp.nextLevelXp - xp.currentLevelXp)
          assert.ok(xp.percent >= 0 && xp.percent <= 100)
          if (scenario === 'end-game') assert.equal(level, 99)
        })
      })
    }

    describe('flags', () => {
      it('must be real booleans: a string such as "false" is CQ_USAGE and changes nothing', async () => {
        const engine = await create('mid-game')
        const before = JSON.stringify(await engine.getProfile())
        const bad = /** @type {any} */ ('false')
        await assertRejectsWith(engine.init({ overwrite: bad }), 'CQ_USAGE')
        await assertRejectsWith(engine.init({ demo: bad }), 'CQ_USAGE')
        await assertRejectsWith(engine.sync({ force: bad }), 'CQ_USAGE')
        await assertRejectsWith(engine.listAchievements({ unlocked: bad }), 'CQ_USAGE')
        await assertRejectsWith(engine.listQuests({ includeLocked: /** @type {any} */ (1) }), 'CQ_USAGE')
        const quest = (await engine.listQuests()).find((q) => q.claimable)
        await assertRejectsWith(engine.claimQuest({ questId: /** @type {any} */ (quest).id, dryRun: bad }), 'CQ_USAGE')
        assert.equal(JSON.stringify(await engine.getProfile()), before)
        assert.equal((await engine.getQuest(/** @type {any} */ (quest).id)).status, 'completed')
      })
    })

    describe('filters and lookups', () => {
      it('list filters return only matching items', async () => {
        const engine = await create('mid-game')
        for (const q of await engine.listQuests({ type: 'daily' })) assert.equal(q.type, 'daily')
        for (const q of await engine.listQuests()) assert.notEqual(q.status, 'locked')
        for (const a of await engine.listAchievements({ unlocked: true })) assert.equal(a.unlocked, true)
        for (const b of await engine.listBattles({ outcome: 'win' })) assert.equal(b.outcome, 'win')
        assert.ok((await engine.listBattles({ limit: 1 })).length <= 1)
        const battles = await engine.listBattles({ limit: 200 })
        const times = battles.map((b) => Date.parse(b.occurredAt))
        assert.deepEqual(
          times,
          [...times].sort((a, b) => b - a),
          'battles are newest first',
        )
      })

      it('unknown ids throw CQ_NOT_FOUND', async () => {
        const engine = await create('mid-game')
        await assertRejectsWith(engine.getQuest('no-such-quest'), 'CQ_NOT_FOUND')
        await assertRejectsWith(engine.getItem('no-such-item'), 'CQ_NOT_FOUND')
        // Ids are looked up as catalog entries, not as properties of the catalog object.
        for (const id of ['toString', 'constructor', '__proto__'])
          await assertRejectsWith(engine.getItem(id), 'CQ_NOT_FOUND')
        await assertRejectsWith(engine.getAchievement('no-such-achievement'), 'CQ_NOT_FOUND')
        await assertRejectsWith(engine.getBattle('no-such-battle'), 'CQ_NOT_FOUND')
        await assertRejectsWith(engine.claimQuest({ questId: 'no-such-quest' }), 'CQ_NOT_FOUND')
      })

      it('bad input throws CQ_USAGE', async () => {
        const engine = await create('mid-game')
        await assertRejectsWith(engine.listBattles({ limit: 0 }), 'CQ_USAGE')
        await assertRejectsWith(engine.listBattles({ limit: 201 }), 'CQ_USAGE')
        await assertRejectsWith(engine.getStats({ windowDays: -1 }), 'CQ_USAGE')
        await assertRejectsWith(engine.getStatus({ period: /** @type {any} */ ('year') }), 'CQ_USAGE')
        await assertRejectsWith(engine.sync({ mode: /** @type {any} */ ('turbo') }), 'CQ_USAGE')
        await assertRejectsWith(engine.claimQuest(/** @type {any} */ ({})), 'CQ_USAGE')
        await assertRejectsWith(engine.unequipItem({ slot: /** @type {any} */ ('feet') }), 'CQ_USAGE')
      })

      it('returned DTOs are copies, not live state', async () => {
        const engine = await create('mid-game')
        const before = await engine.getProfile()
        const mutated = await engine.getProfile()
        mutated.level = -1
        mutated.equipped.length = 0
        assert.deepEqual(await engine.getProfile(), before)
      })
    })

    describe('mutations', () => {
      it('claimQuest: dry run, claim once, then conflict', async () => {
        const engine = await create('mid-game')
        const quest = (await engine.listQuests()).find((q) => q.claimable)
        assert.ok(quest, 'mid-game needs a claimable quest')
        const xpBefore = (await engine.getProfile()).xp.total

        const preview = await engine.claimQuest({ questId: quest.id, dryRun: true })
        assertShape(preview, 'QuestDTO')
        assert.equal(preview.status, 'claimed')
        assert.equal((await engine.getQuest(quest.id)).status, 'completed', 'dry run must not write')
        assert.equal((await engine.getProfile()).xp.total, xpBefore)

        const claimed = await engine.claimQuest({ questId: quest.id, periodKey: quest.periodKey })
        assertShape(claimed, 'QuestDTO')
        assert.equal(claimed.status, 'claimed')
        assert.equal(claimed.claimable, false)
        assert.ok(claimed.claimedAt)
        assert.equal((await engine.getProfile()).xp.total, xpBefore + quest.reward.xp)

        await assertRejectsWith(engine.claimQuest({ questId: quest.id }), 'CQ_STATE_CONFLICT')
        assert.equal((await engine.getProfile()).xp.total, xpBefore + quest.reward.xp, 'no second reward')
      })

      it('claimQuest refuses unfinished quests', async () => {
        const engine = await create('mid-game')
        const active = (await engine.listQuests({ status: 'active' }))[0]
        assert.ok(active, 'mid-game needs an active quest')
        await assertRejectsWith(engine.claimQuest({ questId: active.id }), 'CQ_STATE_CONFLICT')
      })

      it('equipItem swaps the slot atomically; unequipItem is idempotent', async () => {
        const engine = await create('mid-game')
        const inventory = await engine.listInventory()
        const spare = inventory.items.find((e) => e.equippedIn === null)
        assert.ok(spare, 'mid-game needs an owned, unequipped item')
        const slot = spare.item.slot
        const previous = inventory.equipped[slot]

        const after = await engine.equipItem({ itemId: spare.item.id })
        assertShape(after, 'InventoryDTO')
        assert.equal(after.equipped[slot]?.id, spare.item.id)
        if (previous) {
          const old = after.items.find((e) => e.item.id === previous.id)
          assert.equal(old?.equippedIn, null, 'previous item is unequipped')
        }
        assert.equal(after.items.filter((e) => e.equippedIn === slot).length, 1, 'one item per slot')

        const wrong = /** @type {any} */ (after.slots.find((s) => s !== slot))
        await assertRejectsWith(engine.equipItem({ itemId: spare.item.id, slot: wrong }), 'CQ_USAGE')
        await assertRejectsWith(engine.equipItem({ itemId: 'no-such-item' }), 'CQ_NOT_FOUND')

        const cleared = await engine.unequipItem({ slot })
        assert.equal(cleared.equipped[slot], null)
        assert.deepEqual(await engine.unequipItem({ slot }), cleared)
      })

      it('updateConfig deep-merges and rejects unknown keys and bad values', async () => {
        const engine = await create('mid-game')
        const before = await engine.getConfig()
        const updated = await engine.updateConfig({ display: { color: 'never' } })
        assertShape(updated, 'ConfigDTO')
        assert.equal(updated.display.color, 'never')
        assert.equal(updated.display.unicode, before.display.unicode, 'siblings are kept')
        await assertRejectsWith(engine.updateConfig({ nope: true }), 'CQ_USAGE')
        await assertRejectsWith(engine.updateConfig({ display: { colour: 'never' } }), 'CQ_USAGE')
        await assertRejectsWith(engine.updateConfig({ backfill: { days: 999 } }), 'CQ_USAGE')
        await assertRejectsWith(engine.updateConfig({ schemaVersion: 2 }), 'CQ_USAGE')
        assert.deepEqual(await engine.getConfig(), updated, 'rejected patches change nothing')
      })
    })

    describe('sync', () => {
      it('is idempotent: a second run awards nothing', async () => {
        const engine = await create('mid-game')
        const first = await engine.sync()
        assertShape(first, 'SyncResult')
        assert.ok(first.newActivities > 0, 'mid-game has activity waiting')
        const xp = (await engine.getProfile()).xp.total

        const second = await engine.sync()
        assertShape(second, 'SyncResult')
        assert.equal(second.newActivities, 0)
        assert.equal(second.xpAwarded, 0)
        assert.deepEqual(second.levelUps, [])
        assert.equal((await engine.getProfile()).xp.total, xp)
      })

      it('reports progress phases in order and ends with done', async () => {
        const engine = await create('mid-game')
        /** @type {string[]} */
        const phases = []
        await engine.sync({ onProgress: (p) => phases.push(p.phase) })
        const order = ['auth', 'fetch-events', 'fetch-contributions', 'normalize', 'award', 'battles', 'save', 'done']
        assert.deepEqual(
          phases.map((p) => order.indexOf(p)),
          phases.map((p) => order.indexOf(p)).sort((a, b) => a - b),
        )
        assert.ok(!phases.includes(/** @type {any} */ (undefined)))
        assert.equal(phases.at(-1), 'done')
      })

      it('backfill and full modes cover the requested window; incremental leaves it alone', async () => {
        const engine = await create('mid-game')
        const before = (await engine.getProfile()).coverage
        const incremental = await engine.sync()
        assertShape(incremental, 'SyncResult')
        assert.equal(incremental.coverage.backfillDays, before.backfillDays)
        assert.equal(incremental.fetched.contributionDays, 0)

        const backfill = await engine.sync({ mode: 'backfill', backfillDays: 30 })
        assertShape(backfill, 'SyncResult')
        assert.equal(backfill.coverage.backfillDays, 30)
        assert.ok(backfill.coverage.backfillThrough, 'backfillThrough is set')
        assert.ok(backfill.fetched.contributionDays > 0, 'backfill reads the contribution calendar')
        assert.equal(backfill.coverage.lastFullSyncAt, before.lastFullSyncAt, 'only full sync moves lastFullSyncAt')

        const full = await engine.sync({ mode: 'full' })
        assertShape(full, 'SyncResult')
        assert.ok(full.coverage.lastFullSyncAt, 'full sync records lastFullSyncAt')
        assert.ok(
          Date.parse(full.coverage.lastFullSyncAt) >= Date.parse(before.lastFullSyncAt ?? '1970-01-01T00:00:00Z'),
        )
        assert.equal(full.newActivities, 0, 'a full re-read still awards nothing twice')
        assert.equal(full.xpAwarded, 0)
        assert.deepEqual((await engine.getProfile()).coverage, full.coverage)
      })

      it('includePrivate opts in or out, and leaving it out changes nothing', async () => {
        const engine = await create('mid-game')
        const before = (await engine.getProfile()).coverage.privateIncluded
        assert.equal((await engine.sync()).coverage.privateIncluded, before, 'omitted: unchanged')
        const optedIn = await engine.sync({ includePrivate: true })
        assert.equal(optedIn.coverage.privateIncluded, true)
        assert.equal((await engine.getConfig()).scope.includePrivate, true)
        assert.equal((await engine.getProfile()).coverage.privateIncluded, true)
        assert.equal((await engine.sync()).coverage.privateIncluded, true, 'the choice sticks')
        const optedOut = await engine.sync({ includePrivate: false })
        assert.equal(optedOut.coverage.privateIncluded, false)
        assert.equal((await engine.getConfig()).scope.includePrivate, false)
        await assertRejectsWith(engine.sync({ includePrivate: /** @type {any} */ ('yes') }), 'CQ_USAGE')
      })

      it('a rejected sync changes no state, including the includePrivate opt-in', async () => {
        const engine = await create('new')
        await engine.init({ demo: true })
        const snapshot = async () => JSON.stringify([await engine.getConfig(), await engine.getProfile()])
        const before = await snapshot()
        await assertRejectsWith(engine.sync({ includePrivate: true }), 'CQ_STATE_CONFLICT')
        assert.equal(await snapshot(), before, 'a rejected sync must not leave partial changes')
      })

      it('sync with force replaces a demo character with one for the signed-in user', async () => {
        const engine = await create('new')
        await engine.init({ demo: true })
        assert.equal((await engine.getProfile()).coverage.demo, true)
        const result = await engine.sync({ force: true })
        assertShape(result, 'SyncResult')
        const profile = await engine.getProfile()
        assert.ok(!profile.coverage.demo, 'no longer a demo')
        assert.equal(profile.username, (await engine.auth.status()).username, 'now the signed-in user')
        // Same result as a clean init with equivalent inputs, so no demo progress is carried over. This holds
        // even if the signed-in user happens to be called like the demo character.
        const clean = await create('new')
        await clean.init({})
        const expected = await clean.getProfile()
        assert.equal(profile.username, expected.username)
        assert.equal(profile.level, expected.level)
        assert.deepEqual(profile.xp, expected.xp)
      })

      it('a progress callback that throws cancels init and leaves no state behind', async () => {
        const engine = await create('new')
        const cancel = () => {
          throw new CommitQuestError('CQ_CANCELLED', 'Cancelled by the caller.')
        }
        await assertRejectsWith(engine.init({ onProgress: cancel }), 'CQ_CANCELLED')
        await assertRejectsWith(engine.getProfile(), 'CQ_NOT_INITIALIZED')
        assertShape(await engine.init({}), 'InitResult')
      })

      it('a progress callback that throws leaves sync awards uncommitted', async () => {
        const engine = await create('mid-game')
        const before = JSON.stringify(await engine.getProfile())
        const cancelAtSave = (/** @type {{ phase: string }} */ p) => {
          if (p.phase === 'save') throw new CommitQuestError('CQ_CANCELLED', 'Cancelled by the caller.')
        }
        await assertRejectsWith(engine.sync({ onProgress: cancelAtSave }), 'CQ_CANCELLED')
        assert.equal(JSON.stringify(await engine.getProfile()), before)
        // The retry must still find what the cancelled run would have recorded: nothing was consumed.
        const fresh = await create('mid-game')
        const expected = await fresh.sync()
        const retry = await engine.sync()
        assert.ok(expected.newActivities > 0, 'the fixture has pending activity')
        assert.equal(retry.newActivities, expected.newActivities)
        assert.equal(retry.xpAwarded, expected.xpAwarded)
      })

      it('throws CQ_AUTH_MISSING after logout', async () => {
        const engine = await create('mid-game')
        const status = await engine.auth.logout()
        assertShape(status, 'AuthStatusDTO')
        assert.equal(status.authenticated, false)
        await assertRejectsWith(engine.sync(), 'CQ_AUTH_MISSING')
      })
    })

    describe('auth', () => {
      it('never returns the token', async () => {
        const engine = await create('new')
        const token = 'ghp_' + 'Zx9Yw8Vu7T'.repeat(4)
        const status = await engine.auth.login({ token })
        assertShape(status, 'AuthStatusDTO')
        assert.equal(status.authenticated, true)
        const everything = JSON.stringify([
          status,
          await engine.auth.status(),
          await engine.getConfig(),
          await engine.doctor(),
        ])
        assert.ok(!everything.includes(token), 'token leaked into a DTO')
        await assertRejectsWith(engine.auth.login({ token: 'not-a-token' }), 'CQ_AUTH_INVALID')
      })
    })

    describe('locking', () => {
      it('mutations throw CQ_LOCKED while another process holds the lock; reads still work', async () => {
        const engine = await create('mid-game')
        const quest = (await engine.listQuests()).find((q) => q.claimable)
        const release = await holdLock(engine)
        try {
          await assertRejectsWith(engine.sync(), 'CQ_LOCKED')
          await assertRejectsWith(engine.claimQuest({ questId: /** @type {any} */ (quest).id }), 'CQ_LOCKED')
          await assertRejectsWith(engine.equipItem({ itemId: 'branching-compass' }), 'CQ_LOCKED')
          await assertRejectsWith(engine.unequipItem({ slot: 'trinket' }), 'CQ_LOCKED')
          await assertRejectsWith(engine.updateConfig({ display: { color: 'never' } }), 'CQ_LOCKED')
          await assertRejectsWith(engine.init({ overwrite: true }), 'CQ_LOCKED')
          assertShape(await engine.getProfile(), 'CharacterDTO')
        } finally {
          await release()
        }
        assertShape(await engine.claimQuest({ questId: /** @type {any} */ (quest).id }), 'QuestDTO')
      })
    })

    describe('corrupt state', () => {
      it('reads throw CQ_DATA_CORRUPT; doctor reports the failure', async () => {
        const engine = await create('corrupt')
        await assertRejectsWith(engine.getDashboard(), 'CQ_DATA_CORRUPT')
        await assertRejectsWith(engine.getProfile(), 'CQ_DATA_CORRUPT')
        await assertRejectsWith(engine.sync(), 'CQ_DATA_CORRUPT')
        await assertRejectsWith(engine.init({}), 'CQ_DATA_CORRUPT')
        assertShape(await engine.getConfig(), 'ConfigDTO')
        assertShape(await engine.auth.status(), 'AuthStatusDTO')
        const report = await engine.doctor()
        assertShape(report, 'DoctorReport')
        assert.equal(report.ok, false)
        assert.ok(report.checks.some((c) => c.status === 'fail' && c.hint))
      })

      it('init with overwrite recovers', async () => {
        const engine = await create('corrupt')
        assertShape(await engine.init({ overwrite: true }), 'InitResult')
        assertShape(await engine.getProfile(), 'CharacterDTO')
        assert.equal((await engine.doctor()).ok, true)
      })
    })
  })
}
