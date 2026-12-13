import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DUEL_MAX_ROUNDS, duelSeed, resolveDuel } from '../../src/engine/domain/duel.js'
import { createRealEngine } from '../../src/engine/engine.js'
import { createFakeGithub } from '../../src/engine/testing/fake-github.js'
import { adaptEngine } from '../../src/core-adapter.js'

const alice = { login: 'Alice', level: 7, stats: { str: 14, con: 12, dex: 15 } }
const bob = { login: 'bob', level: 5, stats: { str: 12, con: 14, dex: 10 } }

describe('duel rules', () => {
  it('is deterministic and does not depend on who challenged whom', () => {
    const one = resolveDuel({ a: alice, b: bob, windowEnd: '2026-12-13' })
    assert.deepEqual(resolveDuel({ a: bob, b: alice, windowEnd: '2026-12-13' }), one)
    assert.deepEqual(resolveDuel({ a: alice, b: bob, windowEnd: '2026-12-13' }), one)
  })

  it('logins are case-insensitive for the seed; a new window is a new fight', () => {
    assert.equal(duelSeed('Alice', 'BOB', '2026-12-13'), duelSeed('bob', 'alice', '2026-12-13'))
    assert.notEqual(duelSeed('alice', 'bob', '2026-12-13'), duelSeed('alice', 'bob', '2026-12-14'))
  })

  it('ends in a knockout or at the round cap, and the winner is consistent with the HP left', () => {
    const r = resolveDuel({ a: alice, b: bob, windowEnd: '2026-12-13' })
    assert.ok(r.rounds.length >= 1 && r.rounds.length <= DUEL_MAX_ROUNDS)
    const [x, y] = r.fighters
    if (r.endedBy === 'knockout') assert.ok(x.hpLeft === 0 || y.hpLeft === 0)
    const winner = r.fighters.find((f) => f.login === r.winner)
    const loser = r.fighters.find((f) => f.login !== r.winner)
    assert.ok(winner.hpLeft / winner.maxHp >= loser.hpLeft / loser.maxHp)
  })

  it('a much stronger fighter wins across many windows', () => {
    const strong = { login: 'strong', level: 30, stats: { str: 60, con: 40, dex: 30 } }
    const weak = { login: 'weak', level: 2, stats: { str: 10, con: 10, dex: 10 } }
    for (let d = 1; d <= 20; d += 1) {
      assert.equal(
        resolveDuel({ a: strong, b: weak, windowEnd: `2026-12-${String(d).padStart(2, '0')}` }).winner,
        'strong',
      )
    }
  })

  it('refuses a duel against yourself', () => {
    assert.throws(() => resolveDuel({ a: alice, b: { ...alice, login: 'ALICE' }, windowEnd: '2026-12-13' }), RangeError)
  })
})

const NOW = new Date('2026-12-13T12:00:00.000Z')
const ev = (id, actor, type, at, payload) => ({
  id,
  type,
  actor,
  repo: { name: `${actor}/app`, id: 1 },
  createdAt: at,
  visibility: 'public',
  payload,
})
const push = (id, actor, at, n) =>
  ev(id, actor, 'PushEvent', at, { ref: 'refs/heads/main', size: n, distinctSize: n, head: 'h' })

function engineWith(events) {
  const home = mkdtempSync(join(tmpdir(), 'cq-duel-'))
  const github = createFakeGithub({ events })
  // The fake serves everything to every user; the real client filters by user, so filter here the same way.
  const client = {
    ...github,
    listEvents: async (i) => ({
      ...(await github.listEvents(i)),
      events: events.filter((e) => e.actor.toLowerCase() === i.username.toLowerCase()),
    }),
  }
  const engine = createRealEngine({
    env: {},
    clock: { now: () => NOW },
    timezone: 'UTC',
    paths: { configDir: home, dataDir: join(home, 'data') },
    connect: async () => ({
      mode: 'live',
      source: 'env',
      client,
      viewer: { login: 'alice', id: 1, name: null, scopes: [] },
      scopesVerified: false,
      includesPrivate: false,
    }),
  })
  return { engine, github: client }
}

describe('engine duel', () => {
  const events = [
    ...[1, 2, 3, 4, 5].map((d) => push(`a${d}`, 'alice', `2026-12-0${d}T10:00:00Z`, 3)),
    push('b1', 'bob', '2026-12-02T10:00:00Z', 1),
    push('old', 'alice', '2026-09-01T10:00:00Z', 50), // outside the window: must not count
  ]

  it('builds both fighters from public activity inside the window and writes nothing', async () => {
    const { engine } = engineWith(events)
    const r = await engine.duel({ opponent: 'bob' })
    assert.equal(r.challenger, 'alice')
    assert.deepEqual(r.window, { from: '2026-11-14', to: '2026-12-13', days: 30 })
    const a = r.fighters.find((f) => f.login === 'alice')
    const b = r.fighters.find((f) => f.login === 'bob')
    assert.equal(a.activities, 5, 'the September push is outside the window')
    assert.equal(b.activities, 1)
    assert.ok(a.xp > b.xp)
    assert.equal((await engine.getConfig()).username, null, 'a duel does not set the player up')
  })

  it('gives the same fight when the other player challenges', async () => {
    const { engine } = engineWith(events)
    const one = await engine.duel({ opponent: 'bob', challenger: 'alice' })
    const two = await engine.duel({ opponent: 'alice', challenger: 'bob' })
    assert.equal(one.seed, two.seed)
    assert.equal(one.winner, two.winner)
    assert.deepEqual(one.rounds, two.rounds)
  })

  it('validates input', async () => {
    const { engine } = engineWith(events)
    await assert.rejects(engine.duel({ opponent: '' }), (e) => e.code === 'CQ_USAGE')
    await assert.rejects(engine.duel({ opponent: 'ALICE' }), (e) => e.code === 'CQ_USAGE')
    await assert.rejects(engine.duel({ opponent: 'bob', windowDays: 400 }), (e) => e.code === 'CQ_USAGE')
  })

  it('the Core adapter passes it through', async () => {
    const { engine } = engineWith(events)
    const r = await adaptEngine(engine).duel.run({ opponent: 'bob' })
    assert.ok(r.winner === 'alice' || r.winner === 'bob' || r.winner === null)
  })
})

describe('duel arena', () => {
  it('gives each login its own look, mirrored on the right, never the same on both sides', async () => {
    const { fighterSprite } = await import('../../src/screens/duel-arena.js')
    const l = fighterSprite('alice', 'L')
    const r = fighterSprite('alice', 'R', l.index)
    assert.notEqual(l.index, r.index)
    assert.equal(fighterSprite('alice', 'L').index, l.index, 'stable per login')
    assert.deepEqual(r.sprite.rows[6], [...l.sprite.rows[6]].reverse().join(''), 'right side is mirrored')
  })
})
