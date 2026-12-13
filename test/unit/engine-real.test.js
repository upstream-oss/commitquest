import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRealEngine } from '../../src/engine/engine.js'
import { adaptEngine } from '../../src/core-adapter.js'
import { createFakeGithub } from '../../src/engine/testing/fake-github.js'
import { assertShape } from '../../src/engine/testing/contract.js'
import { CommitQuestError } from '../../src/shared/errors.js'

const NOW = new Date('2026-12-10T12:00:00.000Z')
const clock = { now: () => NOW }

/** @param {string} id @param {string} type @param {string} at @param {object} payload @param {string} [repo] */
const ev = (id, type, at, payload, repo = 'octo/app') => ({
  id,
  type,
  actor: 'octo',
  repo: { name: repo, id: 1 },
  createdAt: at,
  visibility: 'public',
  payload,
})

const EVENTS = [
  ev('1', 'PushEvent', '2026-12-08T10:00:00Z', { ref: 'refs/heads/main', size: 3, distinctSize: 3, head: 'abc' }),
  ev('2', 'PushEvent', '2026-12-09T10:00:00Z', { ref: 'refs/heads/main', size: 2, distinctSize: 2, head: 'def' }),
  ev('3', 'PullRequestEvent', '2026-12-09T11:00:00Z', {
    action: 'closed',
    number: 7,
    nodeId: 'PR_node_7',
    title: 'Add thing',
    merged: true,
    additions: 200,
    deletions: 40,
    changedFiles: 6,
  }),
  ev(
    '4',
    'PullRequestReviewEvent',
    '2026-12-10T09:00:00Z',
    { action: 'created', state: 'approved', prNumber: 9, prNodeId: 'PR_9' },
    'octo/api',
  ),
  ev('5', 'IssuesEvent', '2026-12-10T09:30:00Z', { action: 'closed', number: 3, title: 'Bug' }),
]

/** @param {{ events?: any[], fail?: any }} [o] */
function setup({ events = EVENTS, fail } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'cq-real-'))
  const github = createFakeGithub({ events, fail })
  const engine = createRealEngine({
    env: {},
    clock,
    timezone: 'UTC',
    paths: { configDir: home, dataDir: join(home, 'data') },
    connect: async () => ({
      mode: 'live',
      source: 'env',
      client: github,
      viewer: { login: 'octo', id: 1, name: 'Octo', scopes: [] },
      scopesVerified: false,
      includesPrivate: false,
    }),
  })
  return { home, github, engine }
}

describe('real engine', () => {
  it('is not initialized until the first sync, then reads fail with CQ_NOT_INITIALIZED', async () => {
    const { engine } = setup()
    await assert.rejects(engine.getProfile(), (e) => e instanceof CommitQuestError && e.code === 'CQ_NOT_INITIALIZED')
  })

  it('init syncs, awards XP, resolves the PR battle and returns contract-shaped DTOs', async () => {
    const { engine } = setup()
    const r = await engine.init({})
    assert.equal(r.created, true)
    assert.equal(r.newActivities, 5)
    assert.ok(r.xpAwarded > 0)
    assert.equal(r.battles.length, 1)
    assertShape(r.character, 'CharacterDTO')
    for (const b of r.battles) assertShape(b, 'BattleSummaryDTO')
    assertShape(await engine.getProfile(), 'CharacterDTO')
    const dash = await engine.getDashboard()
    assertShape(dash.character, 'CharacterDTO')
    for (const q of [...dash.quests.daily, ...dash.quests.weekly]) assertShape(q, 'QuestDTO')
    for (const a of await engine.listAchievements()) assertShape(a, 'AchievementDTO')
    assertShape(await engine.listInventory(), 'InventoryDTO')
    const [summary] = await engine.listBattles()
    assertShape(await engine.getBattle(summary.id), 'BattleDTO')
  })

  it('XP in the profile equals the sum of what the sync reported', async () => {
    const { engine } = setup()
    const r = await engine.init({})
    assert.equal((await engine.getProfile()).xp.total, r.xpAwarded)
  })

  it('a repeated sync is idempotent: nothing new, no XP', async () => {
    const { engine } = setup()
    await engine.init({})
    const before = (await engine.getProfile()).xp.total
    const again = await engine.sync({})
    assert.equal(again.newActivities, 0)
    assert.equal(again.xpAwarded, 0)
    assert.equal((await engine.getProfile()).xp.total, before)
  })

  it('battle rewards and achievements are written once', async () => {
    const { engine, home } = setup()
    await engine.init({})
    await engine.sync({ force: true })
    const journal = readdirSync(join(home, 'data'))
      .filter((f) => f.startsWith('journal'))
      .flatMap((f) =>
        readFileSync(join(home, 'data', f), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l)),
      )
    const ids = journal.map((e) => e.id).filter(Boolean)
    assert.equal(new Set(ids).size, ids.length, 'every entry id is unique')
    assert.equal(ids.filter((i) => i.startsWith('battle:')).length, 1)
    assert.equal(ids.filter((i) => i.startsWith('award:battle:')).length <= 1, true)
  })

  it('a GitHub failure before the write leaves no data and no cached ETag behind', async () => {
    const { engine, home } = setup({ fail: { listEvents: new CommitQuestError('CQ_NETWORK', 'offline') } })
    await engine.init({}).then(
      () => assert.fail('should have failed'),
      (e) => assert.equal(e.code, 'CQ_NETWORK'),
    )
    assert.equal(existsSync(join(home, 'data', 'cache', 'github-etags.json')), false, 'no ETag cached')
    assert.deepEqual(
      existsSync(join(home, 'data')) ? readdirSync(join(home, 'data')).filter((f) => f.startsWith('journal')) : [],
      [],
    )
  })

  it('without a token, init fails with CQ_AUTH_MISSING and writes nothing', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cq-real-'))
    const engine = createRealEngine({
      env: {},
      clock,
      timezone: 'UTC',
      paths: { configDir: home, dataDir: join(home, 'data') },
      connect: async () => {
        throw new CommitQuestError('CQ_AUTH_MISSING', 'No GitHub token found.')
      },
    })
    await assert.rejects(engine.init({}), (e) => e.code === 'CQ_AUTH_MISSING')
    assert.equal((await engine.getConfig()).username, null)
  })

  it('config: validates keys and persists', async () => {
    const { engine } = setup()
    const c = await engine.updateConfig({ display: { animation: false } })
    assert.equal(c.display.animation, false)
    assert.equal((await engine.getConfig()).display.animation, false)
    await assert.rejects(engine.updateConfig({ nope: 1 }), (e) => e.code === 'CQ_USAGE')
    await assert.rejects(engine.updateConfig({ display: { animation: 'yes' } }), (e) => e.code === 'CQ_USAGE')
  })

  it('equip and unequip an owned item; refuses one that is not owned', async () => {
    const { engine } = setup()
    await engine.init({})
    const inv = await engine.listInventory()
    const owned = inv.items[0]
    if (owned) {
      const after = await engine.equipItem({ itemId: owned.item.id })
      assert.equal(after.equipped[owned.item.slot]?.id, owned.item.id)
      const undone = await engine.unequipItem({ slot: owned.item.slot })
      assert.equal(undone.equipped[owned.item.slot], null)
    }
    await assert.rejects(engine.equipItem({ itemId: 'no-such-item' }), (e) => e.code === 'CQ_NOT_FOUND')
  })

  it('signed out: sync fails with CQ_AUTH_MISSING until login', async () => {
    const { engine } = setup()
    await engine.init({})
    await engine.auth.logout()
    await assert.rejects(engine.sync({}), (e) => e.code === 'CQ_AUTH_MISSING')
    assert.equal((await engine.auth.login({})).authenticated, true)
    await engine.sync({})
  })
})

describe('core adapter over the real engine', () => {
  it('maps the engine onto the UI Core, including sync steps and errors', async () => {
    const { engine } = setup()
    const core = adaptEngine(engine)
    assert.equal((await core.config.get('onboarded')) === true, false)
    const steps = []
    const summary = await core.sync.run({ onStep: (s) => steps.push(`${s.id}:${s.state}`) })
    assert.equal(summary.commits, 5)
    assert.equal(summary.reviews, 1)
    assert.equal(summary.issuesClosed, 1)
    assert.ok(steps.includes('auth:done') && steps.includes('calc:done'))

    const c = await core.character.get()
    assert.equal(c.name, 'octo')
    assert.ok(c.xp >= 0 && c.xpToNext > 0)

    const bosses = await core.battles.pending()
    assert.equal(bosses.length, 1)
    assert.match(bosses[0].triggerRef, /octo\/app#7/)
    const result = await core.battles.fight(bosses[0].id)
    assert.ok(result.rounds.length > 0)
    assert.equal((await core.battles.pending()).length, 0, 'a watched battle is not pending again')

    const recent = await core.activity.recent({ limit: 20 })
    assert.equal(recent.length, 5)
    assert.ok(recent.some((a) => a.effect === 'boss' && a.ref === '#7'))

    await core.config.set('onboarded', true)
    assert.equal(await core.config.get('onboarded'), true)
    await assert.rejects(core.inventory.unequip('nothing'), (e) => e.code === 'INVALID_STATE')
  })

  it('maps engine errors to Core errors with the engine code kept', async () => {
    const { engine } = setup({
      fail: {
        listEvents: new CommitQuestError('CQ_RATE_LIMIT', 'slow down', {
          details: { resetAt: '2099-01-01T00:00:00Z' },
        }),
      },
    })
    const core = adaptEngine(engine)
    await assert.rejects(
      core.sync.run({}),
      (e) => e.code === 'RATE_LIMITED' && e.engineCode === 'CQ_RATE_LIMIT' && e.retryAfter > 0,
    )
  })
})
