import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMockCore } from '../../src/core-mock.js'
import { CORE_ERROR_CODES, isCoreError } from '../../src/core-contract.js'
import { instantClock } from '../../src/ui/clock.js'

const home = () => mkdtempSync(join(tmpdir(), 'cq-mock-'))
const make = (env = {}) => createMockCore({ env: { CQ_MOCK_HOME: home(), ...env }, clock: instantClock() })

test('deterministic story data (spec §4)', async () => {
  const core = make()
  const c = await core.character.get()
  assert.equal(c.name, 'developer123')
  assert.equal(c.class, 'Full Stack Ranger')
  assert.deepEqual([c.level, c.xp, c.xpToNext], [12, 1847, 4157])
  assert.deepEqual(c.stats, { str: 24, int: 18, dex: 31, con: 15 })
  assert.equal(c.streakDays, 9)
  assert.deepEqual(c.buffs, [{ name: 'Focused', xpBonusPct: 50 }])
  assert.deepEqual(
    c.equipped.map((i) => i.name),
    ['Coffee of Infinite Focus', 'Debugger’s Lens'],
  )
  const [boss] = await core.battles.pending()
  assert.equal(boss.name, 'Null Pointer Phantom')
  assert.deepEqual(await make().character.get(), c, 'same output every run')
})

test('sync emits the six spec steps with details and reaches 100%', async () => {
  const steps = []
  let last = 0
  const summary = await make().sync.run({ onStep: (s) => steps.push(s), onProgress: (p) => (last = p) })
  const done = steps.filter((s) => s.state === 'done')
  assert.deepEqual(
    done.map((s) => s.label),
    [
      'Authenticating with GitHub...',
      'Fetching commits...',
      'Fetching pull requests...',
      'Fetching code reviews...',
      'Fetching issues...',
      'Calculating XP and character stats...',
    ],
  )
  assert.deepEqual(
    done.map((s) => s.detail),
    [
      'OAuth ok · scopes: repo, read:user',
      '128 commits',
      '17 pull requests',
      '23 reviews',
      '9 issues closed',
      'Lv 12 · Full Stack Ranger',
    ],
  )
  assert.equal(Math.round(last), 100)
  assert.equal(summary.commits, 128)
})

test('fight: three rounds, crit, victory, level-up, Rubber Duck', async () => {
  const core = make()
  const [boss] = await core.battles.pending()
  const r = await core.battles.fight(boss.id)
  assert.deepEqual(
    r.rounds.map((x) => x.damage),
    [120, 140, 160],
  )
  assert.equal(r.rounds[1].crit, true)
  assert.equal(r.rounds.at(-1).bossHpAfter, 0)
  assert.equal(r.victory, true)
  assert.equal(r.xpGained, 500)
  assert.deepEqual(r.leveledUp, { from: 12, to: 13, statGains: { str: 2, int: 1, dex: 2, con: 1 } })
  assert.equal(r.itemUnlocked.name, 'Rubber Duck of Clarity')
  assert.equal(r.itemUnlocked.rarity, 'legendary')
  assert.deepEqual(await core.battles.pending(), [])
  await assert.rejects(core.battles.fight(boss.id), { code: 'NOT_FOUND' })
})

test('equip/unequip swaps slots', async () => {
  const core = make()
  await core.inventory.equip('mechanical-keyboard')
  let inv = await core.inventory.list()
  assert.ok(inv.equipped.some((i) => i.id === 'mechanical-keyboard'))
  await core.inventory.equip('refactor-blade') // same slot: keyboard returns to bag
  inv = await core.inventory.list()
  assert.ok(inv.bag.some((i) => i.id === 'mechanical-keyboard'))
  await core.inventory.unequip('refactor-blade')
  inv = await core.inventory.list()
  assert.ok(inv.bag.some((i) => i.id === 'refactor-blade'))
  await assert.rejects(core.inventory.unequip('refactor-blade'), { code: 'INVALID_STATE' })
  await assert.rejects(core.inventory.equip('nope'), { code: 'NOT_FOUND' })
})

test('CQ_MOCK_ERROR makes every data call throw that CoreError (config still works)', async () => {
  for (const code of CORE_ERROR_CODES) {
    const core = make({ CQ_MOCK_ERROR: code })
    await assert.rejects(core.character.get(), (e) => isCoreError(e) && e.code === code)
    await core.config.set('x', 1)
    assert.equal(await core.config.get('x'), 1)
  }
  const rl = make({ CQ_MOCK_ERROR: 'RATE_LIMITED' })
  await assert.rejects(rl.character.get(), (e) => e.retryAfter === 720)
})

test('sync failure marks the failing step as error', async () => {
  const steps = []
  await assert.rejects(make({ CQ_MOCK_ERROR: 'NETWORK' }).sync.run({ onStep: (s) => steps.push(s) }), {
    code: 'NETWORK',
  })
  assert.deepEqual(steps.at(-1), { id: 'prs', label: 'Fetching pull requests...', state: 'error' })
})

test('auth: login device flow, logout, persisted config', async () => {
  const dir = home()
  const core = createMockCore({ env: { CQ_MOCK_HOME: dir }, clock: instantClock() })
  await core.auth.logout()
  assert.deepEqual(await core.auth.status(), { authenticated: false })
  await assert.rejects(core.character.get(), { code: 'AUTH_REQUIRED' })
  let code
  const profile = await core.auth.login({ onDeviceCode: (d) => (code = d) })
  assert.deepEqual(code, { code: 'WDJB-MJHT', url: 'https://github.com/login/device' })
  assert.equal(profile.login, 'developer123')
  await core.config.set('onboarded', true)
  const again = createMockCore({ env: { CQ_MOCK_HOME: dir }, clock: instantClock() })
  assert.equal(await again.config.get('onboarded'), true, 'persisted across instances')
  assert.equal((await again.auth.status()).authenticated, true)
})

test('new-account scenario yields empty collections', async () => {
  const core = make({ CQ_MOCK_SCENARIO: 'new' })
  assert.equal((await core.character.get()).level, 1)
  assert.deepEqual(await core.activity.recent(), [])
  assert.deepEqual(await core.quests.list(), [])
  assert.deepEqual((await core.inventory.list()).bag, [])
})
