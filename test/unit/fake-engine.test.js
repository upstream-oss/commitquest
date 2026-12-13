import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ENGINE_METHODS } from '../../src/shared/contracts.js'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { CommitQuestError, EXIT_CODES } from '../../src/shared/errors.js'
import { createEngine } from '../../src/engine/index.js'
import { runEngineContract, assertRejectsWith, assertShape } from '../../src/engine/testing/contract.js'
import { createFakeEngine } from '../../src/engine/testing/fake-engine.js'
import { levelForXp, xpForLevel, xpProgress, isoWeekKey } from '../../src/engine/testing/scenarios.js'
import { checkShape, SHAPES } from '../../src/engine/testing/dto-shapes.js'

runEngineContract({
  name: 'fake engine',
  create: (scenario) => createFakeEngine({ scenario }),
  holdLock: (engine) => /** @type {any} */ (engine).holdLock(),
})

describe('fake engine', () => {
  it('is deterministic: the same scenario gives the same output', async () => {
    for (const scenario of ['mid-game', 'end-game']) {
      const a = createFakeEngine({ scenario })
      const b = createFakeEngine({ scenario })
      assert.deepEqual(await a.getDashboard(), await b.getDashboard())
      const [battle] = await a.listBattles()
      assert.deepEqual(await a.getBattle(battle.id), await b.getBattle(battle.id))
    }
  })

  it('follows the injected clock', async () => {
    const engine = createFakeEngine({ clock: { now: () => new Date('2027-03-01T08:00:00.000Z') } })
    assert.equal((await engine.getStatus()).generatedAt, '2027-03-01T08:00:00.000Z')
    const [daily] = await engine.listQuests({ type: 'daily' })
    assert.equal(daily.periodKey, '2027-03-01')
  })

  it('derives the season and the season period from the clock', async () => {
    const spring = createFakeEngine({ clock: { now: () => new Date('2027-03-01T08:00:00.000Z') } })
    assert.deepEqual((await spring.getProfile()).season, { id: '2027-S1', start: '2027-01-01', end: '2027-03-31' })
    const engine = createFakeEngine()
    assert.equal((await engine.getStatus({ period: 'season' })).period.from, '2026-10-01')
  })

  it('counts totals only inside the requested window', async () => {
    const engine = createFakeEngine()
    const all = await engine.getStatus({ period: 'all' })
    const week = await engine.getStatus({ period: 'week' })
    const day = await engine.getStats({ windowDays: 1 })
    assert.equal(day.window.from, day.window.to)
    assert.ok(week.totals.battlesWon + week.totals.battlesLost < all.totals.battlesWon + all.totals.battlesLost)
    assert.ok(day.totals.commits <= week.totals.commits)
  })

  it('reports the private-activity choice a sync actually used, including an inherited one', async () => {
    const engine = createFakeEngine()
    await engine.updateConfig({ scope: { includePrivate: true } })
    await engine.sync()
    assert.equal((await engine.getProfile()).coverage.privateIncluded, true)
  })

  it('rejects a non-boolean useKeychain', async () => {
    const engine = createFakeEngine()
    await assertRejectsWith(engine.auth.login({ token: 'ghp_' + 'a'.repeat(36), useKeychain: 'false' }), 'CQ_USAGE')
  })

  it('refuses a write from a progress callback, so a rollback cannot erase it', async () => {
    const engine = createFakeEngine()
    /** @type {Promise<unknown> | undefined} */
    let inner
    await engine.sync({
      onProgress: (p) => {
        if (p.phase === 'normalize') inner = engine.updateConfig({ backfill: { days: 10 } })
      },
    })
    await assertRejectsWith(/** @type {Promise<unknown>} */ (inner), 'CQ_LOCKED')
  })

  it('refuses a write started from a callback even when it would run after a delay', async () => {
    const engine = createFakeEngine({ latencyMs: 1 })
    const before = (await engine.getConfig()).backfill.days
    /** @type {Promise<unknown> | undefined} */
    let inner
    await assertRejectsWith(
      engine.sync({
        onProgress: (p) => {
          if (p.phase === 'normalize') inner = engine.updateConfig({ backfill: { days: 10 } })
          if (p.phase === 'save') throw new CommitQuestError('CQ_CANCELLED', 'Cancelled by the caller.')
        },
      }),
      'CQ_CANCELLED',
    )
    await assertRejectsWith(/** @type {Promise<unknown>} */ (inner), 'CQ_LOCKED')
    assert.equal((await engine.getConfig()).backfill.days, before)
    const reads = createFakeEngine({ latencyMs: 1 })
    /** @type {Promise<unknown> | undefined} */
    let read
    await reads.sync({
      onProgress: (p) => {
        if (p.phase === 'normalize') read = reads.getConfig()
      },
    })
    assert.ok(await read, 'reads from a callback still work')
  })

  it('ignores a promise from an async progress callback, and handles its rejection', async () => {
    const unhandled = []
    const onUnhandled = (/** @type {unknown} */ e) => unhandled.push(e)
    process.on('unhandledRejection', onUnhandled)
    try {
      const engine = createFakeEngine()
      const result = await engine.sync({
        onProgress: async (p) => {
          if (p.phase === 'save') throw new CommitQuestError('CQ_CANCELLED', 'too late to cancel this way')
        },
      })
      assert.ok(result.newActivities >= 0)
      await new Promise((resolve) => setImmediate(resolve))
      assert.deepEqual(unhandled, [])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('turns an ordinary error from a progress callback into a CommitQuestError and keeps no state', async () => {
    const engine = createFakeEngine()
    const before = JSON.stringify(await engine.getProfile())
    await assertRejectsWith(
      engine.sync({
        onProgress: () => {
          throw new Error('handler bug')
        },
      }),
      'CQ_UNKNOWN',
    )
    assert.equal(JSON.stringify(await engine.getProfile()), before)
  })

  it('a demo init with includePrivate needs the repo scope too', async () => {
    const engine = createFakeEngine({ scenario: 'new' })
    await engine.auth.logout()
    await assertRejectsWith(engine.init({ demo: true, includePrivate: true }), 'CQ_SCOPE_MISSING')
  })

  it('fixture sync times agree: the last full sync is never after the last sync', async () => {
    for (const scenario of ['mid-game', 'end-game']) {
      const p = await createFakeEngine({ scenario }).getProfile()
      assert.ok(p.coverage.lastFullSyncAt && p.updatedAt)
      assert.ok(p.coverage.lastFullSyncAt <= p.updatedAt, scenario)
    }
  })

  it('DTO shapes check the declared unions', () => {
    const config = { width: 'wide' }
    assert.ok(checkShape(config.width, SHAPES.ConfigDTO.display.width).length > 0)
    assert.deepEqual(checkShape(80, SHAPES.ConfigDTO.display.width), [])
    assert.deepEqual(checkShape('auto', SHAPES.ConfigDTO.display.width), [])
    assert.ok(checkShape(null, SHAPES.DoctorReport.environment.color).length > 0)
    assert.ok(checkShape([1], SHAPES.ItemDTO.effects).length > 0)
  })

  it('failNext rejects the next call only, with any error code', async () => {
    const engine = createFakeEngine()
    engine.failNext('CQ_RATE_LIMIT', { details: { resetAt: '2026-12-07T13:00:00.000Z' } })
    await assert.rejects(engine.sync(), (err) => {
      assert.equal(err.code, 'CQ_RATE_LIMIT')
      assert.equal(err.exitCode, 4)
      assert.ok(err.hint)
      assert.deepEqual(err.details, { resetAt: '2026-12-07T13:00:00.000Z' })
      return true
    })
    assertShape(await engine.getProfile(), 'CharacterDTO')
    engine.failNext('CQ_NETWORK')
    await assertRejectsWith(engine.auth.status(), 'CQ_NETWORK')
    assert.throws(() => engine.failNext(/** @type {any} */ ('CQ_NOPE')), TypeError)
  })

  it('simulates latency', async () => {
    const engine = createFakeEngine({ latencyMs: 30 })
    const started = Date.now()
    await engine.getProfile()
    assert.ok(Date.now() - started >= 25)
    engine.setLatency(0)
  })

  it('rejects unknown scenarios', () => {
    assert.throws(
      () => createFakeEngine({ scenario: /** @type {any} */ ('boss-rush') }),
      (err) => err.code === 'CQ_USAGE' && err.exitCode === 2,
    )
  })

  it('mid-game has data for every UI state', async () => {
    const engine = createFakeEngine({ scenario: 'mid-game' })
    const quests = await engine.listQuests({ includeLocked: true })
    for (const status of ['active', 'completed', 'claimed', 'locked']) {
      assert.ok(
        quests.some((q) => q.status === status),
        `no ${status} quest`,
      )
    }
    const battles = await engine.listBattles()
    assert.ok(
      battles.some((b) => b.outcome === 'win'),
      'no win',
    )
    assert.ok(
      battles.some((b) => b.outcome === 'loss'),
      'no loss',
    )
    const profile = await engine.getProfile()
    assert.equal(profile.level, 12)
    assert.equal(profile.streak.multiplier, 1.45)
  })

  it('end-game is capped at level 99 with everything unlocked', async () => {
    const engine = createFakeEngine({ scenario: 'end-game' })
    const profile = await engine.getProfile()
    assert.equal(profile.level, 99)
    assert.equal(profile.xp.percent, 100)
    assert.equal(profile.achievements.unlocked, profile.achievements.total)
    assert.equal(profile.equipped.length, 5)
  })

  it('sync on a demo character needs force', async () => {
    const engine = createFakeEngine({ scenario: 'new' })
    await engine.init({ demo: true })
    await assertRejectsWith(engine.sync(), 'CQ_STATE_CONFLICT')
    const result = await engine.sync({ force: true })
    assert.ok(!result.coverage.demo)
  })

  it('fixture activity is never dated after "now"', async () => {
    const engine = createFakeEngine({ scenario: 'mid-game' })
    const now = Date.parse('2026-12-07T12:00:00.000Z')
    const { recentActivity, sync } = await engine.getDashboard()
    await engine.sync()
    const after = await engine.getDashboard()
    for (const a of [...recentActivity, ...after.recentActivity]) assert.ok(Date.parse(a.occurredAt) <= now, a.id)
    assert.ok(
      after.recentActivity.some((a) => Date.parse(a.occurredAt) > Date.parse(/** @type {string} */ (sync.lastSyncAt))),
    )
  })

  it('full sync without backfillDays uses the configured window', async () => {
    const engine = createFakeEngine()
    await engine.sync({ mode: 'backfill', backfillDays: 30 })
    const full = await engine.sync({ mode: 'full' })
    assert.equal(full.coverage.backfillDays, (await engine.getConfig()).backfill.days)
  })

  it('sync with includePrivate needs the repo scope and changes nothing without it', async () => {
    const engine = createFakeEngine({ auth: { method: 'gh', scopes: ['read:user'] } })
    await assertRejectsWith(engine.sync({ includePrivate: true }), 'CQ_SCOPE_MISSING')
    assert.equal((await engine.getProfile()).coverage.privateIncluded, false)
    assert.equal((await engine.getConfig()).scope.includePrivate, false)
    assertShape(await engine.sync({ includePrivate: false }), 'SyncResult')
  })

  it('every error code has a default message and hint', async () => {
    const engine = createFakeEngine()
    for (const code of Object.keys(EXIT_CODES)) {
      engine.failNext(code)
      await assert.rejects(engine.auth.status(), (err) => {
        assert.equal(err.code, code)
        assert.ok(err.message.length > 0 && err.exitCode === EXIT_CODES[code], code)
        if (code !== 'CQ_CANCELLED') assert.ok(err.hint, `${code} has no hint`)
        if (code !== 'CQ_UNKNOWN') assert.notEqual(err.message, 'Something went wrong.', code)
        return true
      })
    }
  })

  it('rejects a commit soft cap above the hard cap', async () => {
    const engine = createFakeEngine()
    await assertRejectsWith(engine.updateConfig({ gameplay: { commitDailySoftCap: 50 } }), 'CQ_USAGE')
    assert.equal((await engine.getConfig()).gameplay.commitDailySoftCap, 20, 'nothing changed')
  })

  it('init with includePrivate needs the repo scope', async () => {
    const engine = createFakeEngine({ scenario: 'new', auth: { method: 'gh', scopes: ['read:user'] } })
    await assertRejectsWith(engine.init({ includePrivate: true }), 'CQ_SCOPE_MISSING')
  })
})

describe('level curve', () => {
  it('matches round(100 * (L - 1)^1.5) and caps at 99', () => {
    assert.equal(xpForLevel(1), 0)
    assert.equal(xpForLevel(2), 100)
    assert.equal(xpForLevel(3), 283)
    assert.equal(xpForLevel(12), 3648)
    assert.equal(levelForXp(3647), 11)
    assert.equal(levelForXp(3648), 12)
    assert.equal(levelForXp(10_000_000), 99)
    assert.deepEqual(xpProgress(150).xp, {
      total: 150,
      currentLevelXp: 100,
      nextLevelXp: 283,
      intoLevel: 50,
      span: 183,
      percent: 27,
    })
  })

  it('uses ISO week keys', () => {
    assert.equal(isoWeekKey(new Date('2026-12-07T12:00:00Z')), '2026-W50')
    assert.equal(isoWeekKey(new Date('2027-01-01T12:00:00Z')), '2026-W53')
    assert.equal(isoWeekKey(new Date('2025-12-29T00:00:00Z')), '2026-W01')
  })
})

describe('dto shapes', () => {
  it('requires every equipment slot in InventoryDTO', async () => {
    const inventory = await createFakeEngine({ scenario: 'mid-game' }).listInventory()
    assert.deepEqual(checkShape(inventory, SHAPES.InventoryDTO), [])
    const { body: _body, ...rest } = inventory.equipped
    assert.deepEqual(checkShape({ ...inventory, equipped: rest }, SHAPES.InventoryDTO), ['$.equipped.body: missing'])
  })

  it('reports missing, unexpected and mistyped fields', () => {
    const problems = checkShape({ path: 1, extra: true }, SHAPES.ExportResult)
    assert.deepEqual(problems.sort(), [
      '$.bytes: missing',
      '$.createdAt: missing',
      '$.extra: unexpected key',
      '$.path: expected string, got number',
    ])
  })
})

describe('fake engine: re-entrancy and scope', () => {
  it('rejects a mutation started from inside a progress callback, so nothing is awarded twice', async () => {
    const engine = createFakeEngine({ scenario: 'mid-game' })
    const before = (await engine.getProfile()).xp.total
    /** @type {Promise<unknown>|undefined} */
    let nested
    const first = await engine.sync({
      onProgress: (p) => {
        if (p.phase === 'normalize' && !nested) nested = engine.sync()
      },
    })
    assert.ok(nested, 'the callback started a nested sync')
    await assertRejectsWith(/** @type {Promise<unknown>} */ (nested), 'CQ_LOCKED')
    assert.equal((await engine.getProfile()).xp.total - before, first.xpAwarded)
    assert.equal((await engine.sync()).newActivities, 0, 'the lock is released afterwards')
  })

  it('checks the repo scope against the saved includePrivate when the option is omitted', async () => {
    const engine = createFakeEngine({
      scenario: 'end-game',
      auth: { method: 'env', username: 'someone', scopes: ['read:user'] },
    })
    await assertRejectsWith(engine.sync(), 'CQ_SCOPE_MISSING')
    assertShape(await engine.sync({ includePrivate: false }), 'SyncResult')
  })
})

describe('createEngine', () => {
  it('returns the real engine with the full interface, not set up until init', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cq-engine-'))
    const engine = createEngine({ env: { CQ_HOME: home }, paths: { configDir: home, dataDir: join(home, 'data') } })
    assert.equal(engine.apiVersion, 1)
    for (const name of ENGINE_METHODS) assert.equal(typeof engine[name], 'function', name)
    await assert.rejects(engine.getProfile(), (err) => err.code === 'CQ_NOT_INITIALIZED' && Boolean(err.hint))
  })

  it('rejects an unknown COMMITQUEST_FAKE_SCENARIO with CQ_USAGE', () => {
    assert.throws(
      () => createEngine({ env: { COMMITQUEST_ENGINE: 'fake', COMMITQUEST_FAKE_SCENARIO: 'boss-rush' } }),
      (err) => err.code === 'CQ_USAGE' && err.exitCode === 2 && /mid-game/.test(err.hint),
    )
  })

  it('COMMITQUEST_ENGINE=fake selects the fake engine and scenario', async () => {
    const engine = createEngine({ env: { COMMITQUEST_ENGINE: 'fake', COMMITQUEST_FAKE_SCENARIO: 'end-game' } })
    assert.equal((await engine.getProfile()).level, 99)
  })
})
