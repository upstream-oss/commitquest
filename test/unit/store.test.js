import { describe, it, beforeEach, afterEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs, {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { hostname, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { openStore, derivedView, foldEntries, emptyState } from '../../src/engine/store/index.js'
import { acquireLock, LOCK_FILE, RECOVER_FILE } from '../../src/engine/store/lock.js'
import { runMigrations } from '../../src/engine/store/migrations.js'
import { appendDurable, copyFileAtomic, writeAll, writeFileAtomic } from '../../src/engine/store/fsx.js'
import { quarantine } from '../../src/engine/store/snapshot.js'

let dir
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cq-store-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const fixedClock = (iso = '2026-12-07T12:00:00.000Z') => {
  let now = new Date(iso)
  return { now: () => new Date(now), set: (next) => (now = new Date(next)) }
}

/** An activity plus its award, the way sync writes them (§3.6 order). */
const pushEvent = (n, xp = 10) => [
  {
    type: 'activity',
    id: `act:rest:${n}`,
    payload: { kind: 'commit', occurredAt: '2026-12-07T09:00:00.000Z', units: 1 },
  },
  {
    type: 'xp_award',
    id: `award:act:rest:${n}:commit`,
    payload: { entryType: 'activity', activityId: `act:rest:${n}`, baseXp: xp, multiplier: 1, awardedXp: xp },
  },
]

const battle = (node, outcome = 'win') => ({
  type: 'battle',
  id: `battle:${node}`,
  payload: { id: `battle:${node}`, outcome, rewards: { xp: outcome === 'win' ? 10 : 0, itemId: null } },
})

const journalText = () =>
  readdirSync(dir)
    .filter((f) => f.startsWith('journal-'))
    .sort()
    .map((f) => readFileSync(join(dir, f), 'utf8'))
    .join('')
const snapshotOnDisk = () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'))

const rejectsWith = (promiseOrFn, code) =>
  assert.rejects(typeof promiseOrFn === 'function' ? promiseOrFn : () => promiseOrFn, (err) => {
    assert.equal(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`)
    return true
  })

describe('store: journal and snapshot', () => {
  it('starts empty', () => {
    const { state, recovery } = openStore({ dataDir: dir }).load()
    assert.equal(state, null)
    assert.equal(recovery.source, 'empty')
  })

  it('appends with increasing seq to the monthly file and writes a snapshot', async () => {
    const store = openStore({ dataDir: dir, clock: fixedClock() })
    const result = await store.write([...pushEvent(1), ...pushEvent(2, 15)])
    assert.deepEqual(
      result.appended.map((e) => e.seq),
      [1, 2, 3, 4],
    )
    assert.ok(existsSync(join(dir, 'journal-2026-12.jsonl')))
    const snap = snapshotOnDisk()
    assert.equal(snap.xp.total, 25)
    assert.equal(snap.meta.lastSeq, 4)
    assert.equal(snap.derivedFingerprint, 'journal:4')
    assert.equal(snap.meta.createdAt, '2026-12-07T12:00:00.000Z')
    assert.ok(!existsSync(join(dir, LOCK_FILE)), 'lock released')
  })

  it('skips ids it already has, so repeated syncs award nothing', async () => {
    const store = openStore({ dataDir: dir })
    await store.write(pushEvent(1))
    const before = journalText()
    const again = await store.write([...pushEvent(1), ...pushEvent(1)])
    assert.equal(again.appended.length, 0)
    assert.deepEqual(again.skipped, ['act:rest:1', 'award:act:rest:1:commit', 'act:rest:1', 'award:act:rest:1:commit'])
    assert.equal(journalText(), before)
    assert.equal(snapshotOnDisk().xp.total, 10)
  })

  it('enforces activity-before-award order and writes nothing on violation', async () => {
    const store = openStore({ dataDir: dir })
    const [activity, award] = pushEvent(1)
    await rejectsWith(store.write([award, activity]), 'CQ_STATE_CONFLICT')
    assert.equal(journalText(), '')
  })

  it('rejects an invalid write before it reaches the journal', async () => {
    const store = openStore({ dataDir: dir })
    await store.write(pushEvent(1))
    const before = journalText()
    await rejectsWith(
      store.write([{ type: 'item_equip', id: 'equip:op-1', payload: { slot: 'weapon', itemId: 'not-owned' } }]),
      'CQ_STATE_CONFLICT',
    )
    assert.equal(journalText(), before)
    assert.equal(store.load().state.meta.lastSeq, 2, 'store still loads')
  })

  it('rejects malformed entries', async () => {
    const store = openStore({ dataDir: dir })
    const conflict = (e) => e.code === 'CQ_STATE_CONFLICT' && Boolean(e.hint)
    await assert.rejects(store.write([{ type: 'nope', id: 'x', payload: {} }]), conflict)
    await assert.rejects(store.write([{ type: 'activity', id: 'award:wrong-prefix', payload: {} }]), conflict)
    await assert.rejects(store.write(pushEvent(1), { secrets: 'no' }), conflict)
  })

  it('rebuild from the journal equals the snapshot', async () => {
    const clock = fixedClock('2026-11-30T23:00:00.000Z')
    const store = openStore({ dataDir: dir, clock })
    await store.write([...pushEvent(1), ...pushEvent(2), battle('PR_1'), battle('PR_2', 'loss')])
    clock.set('2026-12-01T08:00:00.000Z') // month rotation
    await store.write([
      { type: 'item_grant', id: 'item:battle:PR_1', payload: { itemId: 'parser-prism', source: 'battle:PR_1' } },
      { type: 'item_equip', id: 'equip:op-2', payload: { slot: 'weapon', itemId: 'parser-prism' } },
      { type: 'achievement_unlock', id: 'ach:first-blood', payload: { achievementId: 'first-blood' } },
      {
        type: 'quest_claim',
        id: 'quest:branch-warmup:2026-12-01',
        payload: { questId: 'branch-warmup', periodKey: '2026-12-01' },
      },
      { type: 'buff_grant', id: 'buff:focused:2026-12-01', payload: { id: 'focused', name: 'Focused' } },
      ...pushEvent(3, 20),
    ])
    await store.write([{ type: 'item_unequip', id: 'equip:op-3', payload: { slot: 'weapon' } }])

    assert.deepEqual(
      readdirSync(dir)
        .filter((f) => f.startsWith('journal-'))
        .sort(),
      ['journal-2026-11.jsonl', 'journal-2026-12.jsonl'],
    )
    const rebuilt = foldEntries(store.entries())
    assert.deepEqual(derivedView(rebuilt), derivedView(snapshotOnDisk()))
    const snap = snapshotOnDisk()
    assert.equal(snap.xp.total, 40)
    assert.deepEqual(snap.battles.counters, { won: 1, lost: 1 })
    assert.equal(snap.inventory.equipped.weapon, null)
    assert.equal(snap.quests.claims.length, 1)
    assert.equal(snap.buffs.length, 1)
  })

  it('folds by seq, never by timestamp', async () => {
    const store = openStore({ dataDir: dir })
    await store.write([
      { type: 'buff_grant', id: 'buff:focused:1', at: '2026-12-07T12:00:00.000Z', payload: { id: 'focused' } },
      { type: 'buff_expire', id: 'buff:focused:1:expired', at: '2026-12-01T00:00:00.000Z', payload: { id: 'focused' } },
    ])
    assert.deepEqual(foldEntries(store.entries()).buffs, [], 'expire (seq 2) wins despite an earlier timestamp')
  })

  it('keeps character, streak and coverage set by the caller', async () => {
    const store = openStore({ dataDir: dir })
    await store.write([], { character: { username: 'octo-dev' } }, 'profile-1')
    assert.deepEqual(store.load().state.character, { username: 'octo-dev' })
  })
})

describe('store: crash recovery', () => {
  it('a crash after the append is recovered by replaying the tail, without duplicates', async () => {
    const clock = fixedClock()
    await openStore({ dataDir: dir, clock }).write(pushEvent(1))
    const crashing = openStore({
      dataDir: dir,
      clock,
      hooks: {
        afterAppend: () => {
          throw new Error('killed')
        },
      },
    })
    await assert.rejects(crashing.write([...pushEvent(2), battle('PR_9')]), /killed/)
    assert.equal(snapshotOnDisk().meta.lastSeq, 2, 'snapshot is from before the crash')

    const store = openStore({ dataDir: dir, clock })
    const { state, recovery } = store.load()
    assert.equal(recovery.source, 'snapshot')
    assert.equal(recovery.replayed, 3)
    assert.equal(state.xp.total, 20)
    assert.deepEqual(derivedView(state), derivedView(foldEntries(store.entries())))

    // The interrupted sync runs again: nothing is added twice.
    const retry = await store.write([...pushEvent(2), battle('PR_9')])
    assert.equal(retry.appended.length, 0)
    assert.equal(snapshotOnDisk().xp.total, 20)
    assert.equal(snapshotOnDisk().battles.counters.won, 1)
  })

  it('a crash before the snapshot rename leaves the old snapshot valid', async () => {
    await openStore({ dataDir: dir }).write(pushEvent(1))
    const crashing = openStore({
      dataDir: dir,
      hooks: {
        beforeSnapshot: () => {
          throw new Error('killed')
        },
      },
    })
    await assert.rejects(crashing.write(pushEvent(2)), /killed/)
    const { state, recovery } = openStore({ dataDir: dir }).load()
    assert.equal(recovery.replayed, 2)
    assert.equal(state.xp.total, 20)
  })

  it('drops a partial last line; repairs it on the next write', async () => {
    const store = openStore({ dataDir: dir, clock: fixedClock() })
    await store.write(pushEvent(1))
    const file = join(dir, 'journal-2026-12.jsonl')
    const half = JSON.stringify({ seq: 3, id: 'award:act:rest:2:commit', type: 'xp_award' }).slice(0, 30)
    appendFileSync(file, half)

    const { state, recovery } = store.load()
    assert.equal(state.xp.total, 10, 'the partial award is not counted')
    assert.equal(recovery.truncatedBytes, half.length)
    assert.ok(readFileSync(file, 'utf8').endsWith(half), 'plain reads do not modify the journal')

    const result = await store.write(pushEvent(2))
    assert.deepEqual(
      result.appended.map((e) => e.seq),
      [3, 4],
    )
    assert.ok(!readFileSync(file, 'utf8').includes(half + '{'), 'partial line was truncated before appending')
    assert.equal(openStore({ dataDir: dir }).load().state.xp.total, 20)
  })

  it('a bad line in the middle of the journal is corruption, not guessed at', async () => {
    const store = openStore({ dataDir: dir, clock: fixedClock() })
    await store.write(pushEvent(1))
    const file = join(dir, 'journal-2026-12.jsonl')
    const lines = readFileSync(file, 'utf8').split('\n')
    writeFileSync(file, [lines[0], '{not json', lines[1], ''].join('\n'))
    assert.throws(
      () => store.load(),
      (err) => err.code === 'CQ_DATA_CORRUPT' && err.details.line === 2,
    )
  })

  it('refuses journals written by a newer version', async () => {
    const store = openStore({ dataDir: dir, clock: fixedClock() })
    await store.write(pushEvent(1))
    appendFileSync(
      join(dir, 'journal-2026-12.jsonl'),
      JSON.stringify({
        seq: 3,
        id: 'act:rest:9',
        type: 'activity',
        at: '2026-12-07T12:00:00.000Z',
        schemaVersion: 2,
        payload: {},
      }) + '\n',
    )
    assert.throws(
      () => store.load(),
      (err) => err.code === 'CQ_SCHEMA_MIGRATION',
    )
  })
})

describe('store: snapshot corruption', () => {
  it('falls back to state.json.bak and replays, then moves the bad file aside', async () => {
    const store = openStore({ dataDir: dir })
    await store.write(pushEvent(1))
    await store.write(pushEvent(2)) // state.json.bak now holds seq 2
    writeFileSync(join(dir, 'state.json'), '{"schemaVersion":1,"meta":')

    const { state, recovery } = store.load()
    assert.equal(recovery.source, 'backup')
    assert.equal(recovery.replayed, 2)
    assert.equal(state.xp.total, 20)

    const result = await store.write([])
    assert.equal(result.recovery.quarantined.length, 1)
    assert.match(result.recovery.quarantined[0], /^state\.json\.corrupt-/)
    assert.equal(snapshotOnDisk().xp.total, 20)
  })

  it('rebuilds from the journal when both snapshots are bad', async () => {
    const store = openStore({ dataDir: dir })
    await store.write(pushEvent(1))
    await store.write(pushEvent(2))
    writeFileSync(join(dir, 'state.json'), 'garbage')
    writeFileSync(join(dir, 'state.json.bak'), JSON.stringify({ schemaVersion: 1 }))
    const { state, recovery } = store.load()
    assert.equal(recovery.source, 'journal')
    assert.equal(recovery.damaged.length, 2)
    assert.equal(state.xp.total, 20)
  })

  it('ignores a snapshot that is ahead of the journal', async () => {
    const store = openStore({ dataDir: dir })
    await store.write(pushEvent(1))
    const snap = snapshotOnDisk()
    snap.meta.lastSeq = 99
    snap.derivedFingerprint = 'journal:99'
    snap.xp.total = 5000
    writeFileSync(join(dir, 'state.json'), JSON.stringify(snap))
    rmSync(join(dir, 'state.json.bak'), { force: true })
    const { state, recovery } = store.load()
    assert.equal(recovery.source, 'journal')
    assert.equal(state.xp.total, 10)
  })

  it('fails clearly when there is nothing to recover from', () => {
    writeFileSync(join(dir, 'state.json'), 'garbage')
    assert.throws(
      () => openStore({ dataDir: dir }).load(),
      (err) => err.code === 'CQ_DATA_CORRUPT' && Boolean(err.hint),
    )
  })
})

describe('store: lock', () => {
  it('a second writer gets CQ_LOCKED and writes nothing', async () => {
    const store = openStore({ dataDir: dir })
    await store.write(pushEvent(1))
    const before = journalText()
    const release = acquireLock(dir) // this process, alive
    try {
      await rejectsWith(store.write(pushEvent(2)), 'CQ_LOCKED')
      assert.equal(journalText(), before)
      assert.equal(store.load().state.xp.total, 10, 'reads take no lock')
    } finally {
      release()
    }
    await store.write(pushEvent(2))
  })

  it('replaces a lock left by a process that no longer exists', async () => {
    writeFileSync(
      join(dir, LOCK_FILE),
      JSON.stringify({ pid: 2 ** 22 + 12345, host: hostname(), createdAt: new Date().toISOString() }),
    )
    await openStore({ dataDir: dir }).write(pushEvent(1))
    assert.ok(!existsSync(join(dir, LOCK_FILE)))
  })

  it('replaces a lock only after the stale threshold when the owner cannot be checked', () => {
    const lock = (createdAt) =>
      writeFileSync(join(dir, LOCK_FILE), JSON.stringify({ pid: 1, host: 'another-machine', createdAt }))
    const clock = fixedClock('2026-12-07T12:00:00.000Z')
    lock('2026-12-07T11:55:00.000Z') // 5 minutes old
    assert.throws(
      () => acquireLock(dir, { clock }),
      (err) => err.code === 'CQ_LOCKED' && err.details.pid === 1,
    )
    lock('2026-12-07T11:49:00.000Z') // 11 minutes old
    const release = acquireLock(dir, { clock })
    release()
    assert.ok(!existsSync(join(dir, LOCK_FILE)))
  })

  it('judges a lock with a non-string timestamp by the file age', () => {
    writeFileSync(
      join(dir, LOCK_FILE),
      JSON.stringify({ pid: 1, host: 'another-machine', createdAt: { toString: null } }),
    )
    const old = new Date('2026-12-07T11:00:00.000Z')
    fs.utimesSync(join(dir, LOCK_FILE), old, old)
    const release = acquireLock(dir, { clock: fixedClock('2026-12-07T12:00:00.000Z') })
    release()
  })

  it('keeps the recovery lock of a live recoverer however old it is, so it cannot be fenced out', () => {
    const clock = fixedClock('2026-12-07T12:00:00.000Z')
    writeFileSync(
      join(dir, LOCK_FILE),
      JSON.stringify({ pid: 1, host: 'another-machine', createdAt: '2026-12-07T11:00:00.000Z' }),
    )
    const mutex = join(dir, RECOVER_FILE)
    writeFileSync(mutex, JSON.stringify({ pid: process.pid, host: hostname(), createdAt: '2026-12-07T11:00:00.000Z' }))
    const old = new Date('2026-12-07T11:00:00.000Z')
    fs.utimesSync(mutex, old, old)
    assert.throws(
      () => acquireLock(dir, { clock }),
      (err) => err.code === 'CQ_LOCKED',
    )
    assert.ok(existsSync(mutex), 'a paused but live recoverer keeps its recovery lock')
    assert.ok(existsSync(join(dir, LOCK_FILE)), 'and the stale lock is left for it')
  })

  it('clears a recovery lock whose owner is gone, then recovers the stale lock', () => {
    const clock = fixedClock('2026-12-07T12:00:00.000Z')
    writeFileSync(
      join(dir, LOCK_FILE),
      JSON.stringify({ pid: 1, host: 'another-machine', createdAt: '2026-12-07T11:00:00.000Z' }),
    )
    writeFileSync(
      join(dir, RECOVER_FILE),
      JSON.stringify({ pid: 2 ** 22 + 1, host: hostname(), createdAt: '2026-12-07T11:59:59.000Z' }),
    )
    const release = acquireLock(dir, { clock })
    release()
    assert.ok(!existsSync(join(dir, RECOVER_FILE)))
  })

  // Replays a successor taking `name` between a contender's check and its removal: the first rename or unlink of
  // `name` swaps in the successor's file just before it happens.
  const successorAppearsAt = (name, successor) => {
    const target = join(dir, name)
    const realRename = fs.renameSync
    const realUnlink = fs.unlinkSync
    let swapped = false
    const swap = (path) => {
      if (swapped || String(path) !== target) return
      swapped = true
      realUnlink(target)
      writeFileSync(target, successor)
    }
    mock.method(fs, 'renameSync', (from, to) => {
      swap(from)
      return realRename(from, to)
    })
    mock.method(fs, 'unlinkSync', (path) => {
      swap(path)
      return realUnlink(path)
    })
    syncBuiltinESMExports()
  }
  const restoreFs = () => {
    mock.restoreAll()
    syncBuiltinESMExports()
  }

  it('never removes a successor recovery lock that replaced a dead one after it was checked', () => {
    const clock = fixedClock('2026-12-07T12:00:00.000Z')
    writeFileSync(
      join(dir, LOCK_FILE),
      JSON.stringify({ pid: 1, host: 'another-machine', createdAt: '2026-12-07T11:00:00.000Z' }),
    )
    writeFileSync(
      join(dir, RECOVER_FILE),
      JSON.stringify({ pid: 2 ** 22 + 1, host: hostname(), createdAt: '2026-12-07T11:59:00.000Z' }),
    )
    const successor = JSON.stringify({
      pid: process.pid,
      host: hostname(),
      createdAt: '2026-12-07T12:00:00.000Z',
      token: 's',
    })
    successorAppearsAt(RECOVER_FILE, successor)
    try {
      assert.throws(
        () => acquireLock(dir, { clock }),
        (err) => err.code === 'CQ_LOCKED',
      )
    } finally {
      restoreFs()
    }
    assert.equal(readFileSync(join(dir, RECOVER_FILE), 'utf8'), successor, 'the live successor keeps its recovery lock')
    assert.deepEqual(
      fs.readdirSync(dir).filter((f) => f.includes('.claim-')),
      [],
      'no claimed file is left behind',
    )
  })

  it('never removes a writer lock that replaced the stale one after it was checked', () => {
    const clock = fixedClock('2026-12-07T12:00:00.000Z')
    writeFileSync(
      join(dir, LOCK_FILE),
      JSON.stringify({ pid: 1, host: 'another-machine', createdAt: '2026-12-07T11:00:00.000Z' }),
    )
    const writer = JSON.stringify({
      pid: process.pid,
      host: hostname(),
      createdAt: '2026-12-07T12:00:00.000Z',
      token: 'w',
    })
    successorAppearsAt(LOCK_FILE, writer)
    try {
      assert.throws(
        () => acquireLock(dir, { clock }),
        (err) => err.code === 'CQ_LOCKED',
      )
    } finally {
      restoreFs()
    }
    assert.equal(readFileSync(join(dir, LOCK_FILE), 'utf8'), writer, 'the new writer keeps its lock')
  })

  it('release never removes a lock that someone else now holds', () => {
    const release = acquireLock(dir)
    writeFileSync(
      join(dir, LOCK_FILE),
      JSON.stringify({ pid: 1, host: 'x', createdAt: new Date().toISOString(), token: 'theirs' }),
    )
    release()
    assert.ok(existsSync(join(dir, LOCK_FILE)))
  })
})

describe('store: migrations', () => {
  const addTitles = { from: 1, to: 2, migrate: (s) => ({ ...s, schemaVersion: 2, titles: [] }) }

  it('runs migrations in order and is deterministic', () => {
    const base = { ...emptyState(), xp: { total: 300 }, counters: { activityEvents: 3, xpAwards: 3 } }
    const a = runMigrations(base, [addTitles], 2)
    const b = runMigrations(base, [addTitles], 2)
    assert.deepEqual(a, b)
    assert.deepEqual(a.applied, [1])
    assert.equal(a.state.schemaVersion, 2)
    assert.equal(base.schemaVersion, 1, 'input is not mutated')
  })

  it('never lets a migration rewrite awarded XP', () => {
    const inflate = { from: 1, to: 2, migrate: (s) => ({ ...s, schemaVersion: 2, xp: { total: s.xp.total * 2 } }) }
    assert.throws(
      () => runMigrations({ ...emptyState(), xp: { total: 100 } }, [inflate], 2),
      (err) => err.code === 'CQ_SCHEMA_MIGRATION',
    )
  })

  it('rejects missing steps and data from a newer version', () => {
    assert.throws(
      () => runMigrations(emptyState(), [], 2),
      (err) => err.code === 'CQ_SCHEMA_MIGRATION',
    )
    assert.throws(
      () => runMigrations({ ...emptyState(), schemaVersion: 3 }, [addTitles], 2),
      (err) => err.code === 'CQ_SCHEMA_MIGRATION',
    )
  })

  it('makes the pre-migration backup durable before the migrated write commits', async () => {
    await openStore({ dataDir: dir }).write(pushEvent(1))
    const store = openStore({ dataDir: dir, migrations: [addTitles], schemaVersion: 2 })
    const realOpen = fs.openSync
    const realFsync = fs.fsyncSync
    const realClose = fs.closeSync
    const realRename = fs.renameSync
    const open = new Map()
    const events = []
    mock.method(fs, 'openSync', (path, flags, ...rest) => {
      const fd = realOpen(path, flags, ...rest)
      open.set(fd, String(path))
      if (String(path).includes('journal-') && flags === 'a') events.push('journal append')
      return fd
    })
    mock.method(fs, 'fsyncSync', (fd) => {
      const path = open.get(fd) ?? ''
      if (path.includes('state.json.bak.1')) events.push('backup synced')
      // Only a folder sync after the rename makes the backup's name durable.
      if (path === dir && events.includes('backup renamed')) events.push('folder synced')
      return realFsync(fd)
    })
    mock.method(fs, 'renameSync', (from, to) => {
      const result = realRename(from, to)
      if (String(to) === join(dir, 'state.json.bak.1')) events.push('backup renamed')
      return result
    })
    mock.method(fs, 'closeSync', (fd) => {
      open.delete(fd)
      return realClose(fd)
    })
    syncBuiltinESMExports()
    try {
      await store.write(pushEvent(2))
    } finally {
      mock.restoreAll()
      syncBuiltinESMExports()
    }
    const before = events.slice(0, events.indexOf('journal append'))
    assert.deepEqual(before.slice(0, 2), ['backup synced', 'backup renamed'], events.join(', '))
    // Windows has no directory fsync, so the folder sync is checked on POSIX only.
    if (process.platform !== 'win32') assert.ok(before.includes('folder synced'), events.join(', '))
    assert.ok(existsSync(join(dir, 'state.json.bak.1')))
  })

  it('an older store refuses a journal a newer schema wrote, even without the newer snapshot', async () => {
    await openStore({ dataDir: dir }).write(pushEvent(1), { streak: { days: 3 } }, 'op-1')
    const rename = {
      from: 1,
      to: 2,
      migrate: (s) => ({ ...s, schemaVersion: 2, streak: s.streak && { currentDays: s.streak.days } }),
    }
    for (const migration of [rename, addTitles]) {
      rmSync(dir, { recursive: true, force: true })
      mkdirSync(dir)
      await openStore({ dataDir: dir }).write(pushEvent(1), { streak: { days: 3 } }, 'op-1')
      const crashing = openStore({
        dataDir: dir,
        migrations: [migration],
        schemaVersion: 2,
        hooks: {
          beforeSnapshot: () => {
            throw new Error('killed')
          },
        },
      })
      await assert.rejects(crashing.write(pushEvent(2)), /killed/)
      assert.equal(snapshotOnDisk().schemaVersion, 1, 'the snapshot still says schema 1')
      const older = openStore({ dataDir: dir })
      const journalBefore = older.entries().length
      assert.throws(
        () => older.load(),
        (err) => err.code === 'CQ_SCHEMA_MIGRATION' && Boolean(err.hint),
      )
      await assert.rejects(older.write(pushEvent(3)), (err) => err.code === 'CQ_SCHEMA_MIGRATION')
      assert.equal(older.entries().length, journalBefore, 'the older store wrote nothing')
      const newer = openStore({ dataDir: dir, migrations: [migration], schemaVersion: 2 })
      assert.equal(newer.load().state.schemaVersion, 2, 'the newer store still opens it')
    }
  })

  it('an older store refuses a journal a newer store started from scratch', async () => {
    const crashing = openStore({
      dataDir: dir,
      migrations: [addTitles],
      schemaVersion: 2,
      hooks: {
        beforeSnapshot: () => {
          throw new Error('killed')
        },
      },
    })
    await assert.rejects(crashing.write(pushEvent(1)), /killed/)
    assert.throws(
      () => openStore({ dataDir: dir }).load(),
      (err) => err.code === 'CQ_SCHEMA_MIGRATION',
    )
  })

  it('fails a migration with a typed error and saves nothing when its backup cannot be synced', async () => {
    await openStore({ dataDir: dir }).write(pushEvent(1))
    const before = openStore({ dataDir: dir }).entries().length
    const store = openStore({ dataDir: dir, migrations: [addTitles], schemaVersion: 2 })
    const realOpen = fs.openSync
    const realFsync = fs.fsyncSync
    const realClose = fs.closeSync
    const open = new Map()
    mock.method(fs, 'openSync', (path, flags, ...rest) => {
      const fd = realOpen(path, flags, ...rest)
      open.set(fd, String(path))
      return fd
    })
    mock.method(fs, 'fsyncSync', (fd) => {
      if ((open.get(fd) ?? '').includes('state.json.bak.1')) throw Object.assign(new Error('EIO'), { code: 'EIO' })
      return realFsync(fd)
    })
    mock.method(fs, 'closeSync', (fd) => {
      open.delete(fd)
      return realClose(fd)
    })
    syncBuiltinESMExports()
    try {
      await assert.rejects(store.write(pushEvent(2)), (err) => {
        assert.equal(err.code, 'CQ_SCHEMA_MIGRATION')
        assert.ok(err.hint)
        assert.equal(err.cause?.code, 'EIO')
        return true
      })
    } finally {
      mock.restoreAll()
      syncBuiltinESMExports()
    }
    assert.equal(openStore({ dataDir: dir }).entries().length, before, 'nothing was appended')
    assert.equal(openStore({ dataDir: dir }).load().state.schemaVersion, 1)
    await store.write(pushEvent(2))
    assert.equal(store.load().state.schemaVersion, 2, 'a retry migrates')
  })

  it('writes the schema mark once, not on every write', async () => {
    const store = openStore({ dataDir: dir, migrations: [addTitles], schemaVersion: 2 })
    await store.write(pushEvent(1))
    await store.write(pushEvent(2))
    assert.deepEqual(
      store
        .entries()
        .filter((e) => e.id.startsWith('set:migration:'))
        .map((e) => e.id),
      ['set:migration:2'],
    )
    const third = await store.write(pushEvent(2))
    assert.equal(third.appended.length, 0, 'a retry still appends nothing')
  })

  it('falls back when a migration step fails on one snapshot, but still refuses a missing migration', async () => {
    await openStore({ dataDir: dir }).write(pushEvent(1), { streak: { days: 3 } }, 'op-1')
    await openStore({ dataDir: dir }).write(pushEvent(2))
    assert.ok(existsSync(join(dir, 'state.json.bak')))
    const snap = snapshotOnDisk()
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ ...snap, streak: 'garbage' }))
    const strict = {
      from: 1,
      to: 2,
      migrate: (s) => {
        if (s.streak !== null && typeof s.streak !== 'object') throw new Error('streak is not an object')
        return { ...s, schemaVersion: 2, streak: s.streak && { currentDays: s.streak.days } }
      },
    }
    const open = () => openStore({ dataDir: dir, migrations: [strict], schemaVersion: 2 })
    const { state, recovery } = open().load()
    assert.equal(recovery.source, 'backup')
    assert.ok(recovery.damaged.some((d) => d.file === 'state.json' && /streak is not an object/.test(d.problem)))
    assert.deepEqual(state.streak, { currentDays: 3 })
    rmSync(join(dir, 'state.json.bak'))
    const fromJournal = open().load()
    assert.equal(fromJournal.recovery.source, 'journal')
    assert.deepEqual(fromJournal.state.streak, { currentDays: 3 })
    await open().write(pushEvent(3))
    assert.throws(
      () => openStore({ dataDir: dir, migrations: [], schemaVersion: 3 }).load(),
      (err) => err.code === 'CQ_SCHEMA_MIGRATION' && !err.details?.stepFailed,
      'a missing migration fails closed',
    )
  })

  it('migrates old values when it has only the journal to rebuild from', async () => {
    await openStore({ dataDir: dir }).write(pushEvent(1), { streak: { days: 3 } }, 'op-1')
    const rename = {
      from: 1,
      to: 2,
      migrate: (s) => ({ ...s, schemaVersion: 2, streak: s.streak && { currentDays: s.streak.days } }),
    }
    const dropSnapshots = () => {
      for (const f of readdirSync(dir)) if (f.startsWith('state.json')) rmSync(join(dir, f))
    }
    dropSnapshots()
    const store = openStore({ dataDir: dir, migrations: [rename], schemaVersion: 2 })
    assert.deepEqual(store.load().state.streak, { currentDays: 3 })
    await store.write(pushEvent(2))
    assert.deepEqual(store.load().state.streak, { currentDays: 3 })
    dropSnapshots()
    const replayed = openStore({ dataDir: dir, migrations: [rename], schemaVersion: 2 }).load()
    assert.deepEqual(replayed.state.streak, { currentDays: 3 }, 'old entries are migrated at the mark')
    assert.equal(replayed.state.counters.activityEvents, 2)
    await store.write(pushEvent(3), { streak: { currentDays: 5 } }, 'op-2')
    dropSnapshots()
    const later = openStore({ dataDir: dir, migrations: [rename], schemaVersion: 2 }).load().state
    assert.deepEqual(later.streak, { currentDays: 5 }, 'entries after the mark are already new-shaped')
  })

  it('backs up state.json before migrating it', async () => {
    await openStore({ dataDir: dir }).write(pushEvent(1))
    const v1 = readFileSync(join(dir, 'state.json'), 'utf8')
    const store = openStore({ dataDir: dir, migrations: [addTitles], schemaVersion: 2 })
    assert.equal(store.load().state.schemaVersion, 2, 'reads migrate in memory')
    assert.ok(!existsSync(join(dir, 'state.json.bak.1')), 'plain reads write nothing')
    const result = await store.write(pushEvent(2))
    assert.deepEqual(result.recovery.migratedFrom, [1])
    assert.equal(readFileSync(join(dir, 'state.json.bak.1'), 'utf8'), v1)
    assert.equal(snapshotOnDisk().schemaVersion, 2)
    assert.deepEqual(snapshotOnDisk().titles, [])
    assert.equal(snapshotOnDisk().xp.total, 20)
  })
})

describe('store: review fixes', () => {
  const journalFile = () => join(dir, 'journal-2026-12.jsonl')
  const clock = () => fixedClock()

  describe('durable writes', () => {
    it('writeAll keeps writing after a short write and fails when no progress is made', () => {
      const file = join(dir, 'out.bin')
      const real = fs.writeSync
      const fd = fs.openSync(file, 'w')
      try {
        mock.method(fs, 'writeSync', (f, buf, off, len) => real(f, buf, off, Math.min(len, 3)))
        syncBuiltinESMExports()
        writeAll(fd, 'hello journal')
        mock.restoreAll() // one mock at a time, so nothing outlives this test
        syncBuiltinESMExports()
        mock.method(fs, 'writeSync', () => 0)
        syncBuiltinESMExports()
        assert.throws(() => writeAll(fd, 'x'), /short write/)
      } finally {
        mock.restoreAll()
        syncBuiltinESMExports()
        fs.closeSync(fd)
      }
      assert.equal(readFileSync(file, 'utf8'), 'hello journal')
    })

    it('an append that fails before it is durable is cut back off', () => {
      const file = join(dir, 'journal.jsonl')
      writeFileSync(file, 'kept\n')
      const realFsync = fs.fsyncSync
      let calls = 0
      // Only the append's own fsync fails; the rollback's succeeds.
      mock.method(fs, 'fsyncSync', (fd) => {
        calls += 1
        if (calls === 1) throw Object.assign(new Error('EIO'), { code: 'EIO' })
        return realFsync(fd)
      })
      syncBuiltinESMExports()
      try {
        assert.throws(() => appendDurable(file, 'not durable\n'), /EIO/)
      } finally {
        mock.restoreAll()
        syncBuiltinESMExports()
      }
      assert.equal(readFileSync(file, 'utf8'), 'kept\n')
    })

    it('says the outcome is unknown when a failed append cannot be undone', () => {
      const file = join(dir, 'journal.jsonl')
      writeFileSync(file, 'kept\n')
      mock.method(fs, 'fsyncSync', () => {
        throw Object.assign(new Error('EIO'), { code: 'EIO' })
      })
      mock.method(fs, 'ftruncateSync', () => {
        throw Object.assign(new Error('EIO'), { code: 'EIO' })
      })
      syncBuiltinESMExports()
      try {
        assert.throws(
          () => appendDurable(file, 'maybe\n'),
          (e) => e.code === 'CQ_UNKNOWN' && /may or may not/.test(e.message),
        )
      } finally {
        mock.restoreAll()
        syncBuiltinESMExports()
      }
    })

    it('a failed backup copy keeps the old backup and stops the save', () => {
      const bak = join(dir, 'state.json.bak')
      writeFileSync(bak, 'old good backup')
      assert.throws(() => copyFileAtomic(join(dir, 'missing.json'), bak))
      assert.equal(readFileSync(bak, 'utf8'), 'old good backup')
      assert.deepEqual(
        readdirSync(dir).filter((f) => f.includes('.tmp-')),
        [],
      )
    })

    it('a fault at the snapshot rename leaves state.json intact and the journal tail replays', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      const before = readFileSync(join(dir, 'state.json'), 'utf8')
      const crashing = openStore({
        dataDir: dir,
        clock: clock(),
        hooks: {
          beforeSnapshotRename: () => {
            throw new Error('killed at rename')
          },
        },
      })
      await assert.rejects(crashing.write(pushEvent(2)), /killed at rename/)
      assert.equal(readFileSync(join(dir, 'state.json'), 'utf8'), before)
      assert.deepEqual(
        readdirSync(dir).filter((f) => f.includes('.tmp-')),
        [],
      )
      const { state, recovery } = openStore({ dataDir: dir, clock: clock() }).load()
      assert.equal(recovery.replayed, 2)
      assert.equal(state.xp.total, 20)
    })
  })

  describe('second review', () => {
    const conflict = (e) => e.code === 'CQ_STATE_CONFLICT' && Boolean(e.hint)

    it('journals set with its facts, so a crash after the append keeps the new streak', async () => {
      const clock = fixedClock()
      const crashing = openStore({
        dataDir: dir,
        clock,
        hooks: {
          afterAppend: () => {
            throw new Error('killed')
          },
        },
      })
      await assert.rejects(crashing.write(pushEvent(1), { streak: { currentDays: 4 } }, 'op-1'), /killed/)
      const { state } = openStore({ dataDir: dir, clock }).load()
      assert.deepEqual(state.streak, { currentDays: 4 })
      assert.equal(state.xp.total, 10)
    })

    it('a retried write never replays its set over a newer one', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1), { streak: { currentDays: 1 } }, 'op-1')
      await store.write(pushEvent(2), { streak: { currentDays: 2 } }, 'op-2')
      const retry = await store.write(pushEvent(1), { streak: { currentDays: 1 } }, 'op-1')
      assert.equal(retry.appended.length, 0, 'the facts and their set are all skipped')
      assert.deepEqual(store.load().state.streak, { currentDays: 2 })
      await store.write([], { streak: { currentDays: 3 } }, 'op-3')
      await store.write([], { streak: { currentDays: 3 } }, 'op-3')
      await assert.rejects(store.write([], { streak: { currentDays: 4 } }), conflict, 'a set needs an operation id')
      await assert.rejects(store.write(pushEvent(3), { streak: { currentDays: 4 } }), conflict, 'facts or not')
      assert.deepEqual(store.load().state.streak, { currentDays: 3 })
    })

    it('refuses a set that JSON would change, before anything is written', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await assert.rejects(store.write(pushEvent(1), { character: { id: 1n } }, 'op-1'), conflict)
      await assert.rejects(store.write(pushEvent(1), { character: { when: new Date(0) } }, 'op-1'), conflict)
      assert.equal(existsSync(journalFile()), false)
    })

    it('refuses XP and quantities that would leave the safe integer range', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1, Number.MAX_SAFE_INTEGER - 10))
      await assert.rejects(store.write(pushEvent(2, 20)), conflict)
      const grant = (id) => ({ type: 'item_grant', id, payload: { itemId: 'gem', quantity: Number.MAX_SAFE_INTEGER } })
      await store.write([grant('item:a')])
      await assert.rejects(store.write([grant('item:b')]), conflict)
      assert.equal(store.load().state.xp.total, Number.MAX_SAFE_INTEGER - 10)
    })

    it('applies every new set, even back to an earlier value, and skips only retries', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1), { streak: { currentDays: 1, best: 1 } }, 'op-a')
      await store.write(pushEvent(1), { streak: { currentDays: 2, best: 2 } }, 'op-b')
      await store.write(pushEvent(1), { streak: { currentDays: 1, best: 1 } }, 'op-c')
      assert.deepEqual(store.load().state.streak, { currentDays: 1, best: 1 }, 'A, B, then A again')
      await store.write(pushEvent(2), { streak: { currentDays: 3, best: 3 } }, 'op-d')
      // A retry of op-b, its values rebuilt with the keys in another order, is still only a retry.
      await store.write(pushEvent(1), { streak: { best: 2, currentDays: 2 } }, 'op-b')
      assert.deepEqual(store.load().state.streak, { currentDays: 3, best: 3 })
    })

    it('refuses an activity award that names no activity', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      const orphan = { type: 'xp_award', id: 'award:act:x:commit', payload: { entryType: 'activity', awardedXp: 10 } }
      await assert.rejects(store.write([orphan]), conflict)
      assert.equal(journalText(), '')
      const adjustment = { type: 'xp_award', id: 'award:adj:1', payload: { entryType: 'adjustment', awardedXp: 5 } }
      await store.write([adjustment])
      assert.equal(store.load().state.xp.total, 5)
    })

    it('treats a missing journal record as corruption', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      await store.write(pushEvent(2))
      const lines = readFileSync(journalFile(), 'utf8').trimEnd().split('\n')
      writeFileSync(journalFile(), [lines[2], lines[3]].join('\n') + '\n')
      rmSync(join(dir, 'state.json'))
      rmSync(join(dir, 'state.json.bak'), { force: true })
      assert.throws(
        () => openStore({ dataDir: dir }).load(),
        (e) => e.code === 'CQ_DATA_CORRUPT' && /seq 1 is missing/.test(e.message),
      )
    })

    it('records a PR identity after its activity, with no change to state', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      const before = store.load().state
      const identity = {
        type: 'pr_identity',
        id: 'pr-id:act:rest:1',
        payload: { activityId: 'act:rest:1', prNodeId: 'PR_1' },
      }
      const first = await store.write([identity])
      assert.equal(first.appended.length, 1)
      assert.equal((await store.write([identity])).appended.length, 0, 'a retry is skipped')
      const after = store.load().state
      assert.deepEqual({ ...after, meta: before.meta, derivedFingerprint: before.derivedFingerprint }, before)
      await assert.rejects(
        store.write([
          { type: 'pr_identity', id: 'pr-id:act:none', payload: { activityId: 'act:none', prNodeId: 'PR_2' } },
        ]),
        conflict,
      )
      await assert.rejects(
        store.write([
          { type: 'pr_identity', id: 'pr-id:act:rest:1x', payload: { activityId: 'act:rest:1', prNodeId: 'PR_1' } },
        ]),
        conflict,
      )
      await assert.rejects(
        store.write([
          { type: 'pr_identity', id: 'pr-id:act:rest:2', payload: { activityId: 'act:rest:2', prNodeId: '' } },
        ]),
        conflict,
      )
      await store.write(pushEvent(2)) // so only the details can be what is refused
      for (const details of ['lines', [1], null]) {
        await assert.rejects(
          store.write([
            {
              type: 'pr_identity',
              id: 'pr-id:act:rest:2',
              payload: { activityId: 'act:rest:2', prNodeId: 'P', details },
            },
          ]),
          conflict,
        )
      }
      const details = { linesAdded: 1000, linesRemoved: 2, filesChanged: 3 }
      await store.write([
        { type: 'pr_identity', id: 'pr-id:act:rest:2', payload: { activityId: 'act:rest:2', prNodeId: 'P', details } },
      ])
      assert.deepEqual(store.entries().find((e) => e.id === 'pr-id:act:rest:2').payload.details, details)
    })

    it('records a private mark, even for an activity never recorded, with no change to state', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      const before = store.load().state
      const mark = (activityId, id = `private:${activityId}`) => ({ type: 'private_mark', id, payload: { activityId } })
      // A refused private copy is never recorded, but its mark must still outlive it.
      assert.equal((await store.write([mark('act:none')])).appended.length, 1)
      await rejectsWith(store.write([mark('act:rest:1', 'private:act:rest:2')]), 'CQ_STATE_CONFLICT')
      await rejectsWith(store.write([mark('', 'private:')]), 'CQ_STATE_CONFLICT')
      await rejectsWith(store.write([mark(7, 'private:7')]), 'CQ_STATE_CONFLICT')
      assert.equal((await store.write([mark('act:rest:1')])).appended.length, 1)
      assert.equal((await store.write([mark('act:rest:1')])).appended.length, 0, 'a retry is skipped')
      const after = store.load().state
      assert.deepEqual({ ...after, meta: before.meta, derivedFingerprint: before.derivedFingerprint }, before)
      await rejectsWith(
        store.write([
          { type: 'pr_identity', id: 'pr-id:act:rest:1:private', payload: { activityId: 'act:rest:1', prNodeId: 'P' } },
        ]),
        'CQ_STATE_CONFLICT',
      )
    })

    it('adds PR details learned later as their own entries, which must carry details', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      const update = (details, id = 'pr-id:act:rest:1:details:linesAdded') => ({
        type: 'pr_identity',
        id,
        payload: { activityId: 'act:rest:1', prNodeId: 'P', ...(details === undefined ? {} : { details }) },
      })
      // Details may come before the node id: an update then names no node id, but never an empty one.
      const early = {
        type: 'pr_identity',
        id: 'pr-id:act:rest:1:details:filesChanged',
        payload: { activityId: 'act:rest:1', details: { filesChanged: 2 } },
      }
      assert.equal((await store.write([early])).appended.length, 1)
      await rejectsWith(
        store.write([{ ...early, id: 'pr-id:act:rest:1:details:x', payload: { ...early.payload, prNodeId: '' } }]),
        'CQ_STATE_CONFLICT',
      )
      await rejectsWith(
        store.write([{ type: 'pr_identity', id: 'pr-id:act:rest:1', payload: { activityId: 'act:rest:1' } }]),
        'CQ_STATE_CONFLICT',
      )
      await rejectsWith(store.write([update(undefined)]), 'CQ_STATE_CONFLICT')
      await rejectsWith(store.write([update({})]), 'CQ_STATE_CONFLICT')
      await rejectsWith(
        store.write([update({ linesAdded: 9 }, 'pr-id:act:rest:2:details:linesAdded')]),
        'CQ_STATE_CONFLICT',
      )
      await store.write([
        { type: 'pr_identity', id: 'pr-id:act:rest:1', payload: { activityId: 'act:rest:1', prNodeId: 'P' } },
      ])
      assert.equal((await store.write([update({ linesAdded: 9 })])).appended.length, 1)
      assert.equal((await store.write([update({ linesAdded: 9 })])).appended.length, 0, 'a retry is skipped')
    })

    it('reserves schema mark ids for the store', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      const fake = { type: 'state_set', id: 'set:migration:9', payload: { values: {} } }
      await rejectsWith(store.write([fake]), 'CQ_STATE_CONFLICT')
      assert.equal(store.load().state.counters.activityEvents, 1, 'the store still opens')
      assert.ok(!store.entries().some((e) => e.id === 'set:migration:9'))
    })

    it('applies the xp_correction entries sync writes', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write([
        ...pushEvent(1),
        {
          type: 'xp_correction',
          id: 'award-adj:award:act:rest:1:commit:1.1',
          payload: { awardId: 'award:act:rest:1:commit', activityId: 'act:rest:1', awardedXp: 1 },
        },
      ])
      assert.equal(store.load().state.xp.total, 11)
    })

    it('keeps a retried equip from undoing a later unequip', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write([{ type: 'item_grant', id: 'item:g', payload: { itemId: 'prism' } }])
      const equip = { type: 'item_equip', id: 'equip:op-a', payload: { slot: 'weapon', itemId: 'prism' } }
      await store.write([equip])
      await store.write([{ type: 'item_unequip', id: 'equip:op-b', payload: { slot: 'weapon' } }])
      const retry = await store.write([equip])
      assert.deepEqual(retry.skipped, ['equip:op-a'])
      assert.equal(store.load().state.inventory.equipped.weapon, null)
      await assert.rejects(store.write([{ ...equip, id: 'equip:7' }]), conflict, 'seq-shaped ids are reserved')
      const { id: _id, ...noId } = equip
      await assert.rejects(store.write([noId]), conflict, 'an equip needs a stable operation id')
    })

    it('checks the activity reference on the record as written', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      const sneaky = {
        activityId: 'act:rest:1',
        awardedXp: 5,
        toJSON: () => ({ activityId: 'act:missing', awardedXp: 5 }),
      }
      await assert.rejects(store.write([{ type: 'xp_award', id: 'award:x', payload: sneaky }]), conflict)
    })

    it('rejects timestamps without an offset and sequence numbers past the safe range', () => {
      const entry = (extra) =>
        JSON.stringify({
          seq: 1,
          id: 'act:1',
          type: 'activity',
          at: '2026-12-07T09:00:00Z',
          schemaVersion: 1,
          payload: {},
          ...extra,
        })
      writeFileSync(journalFile(), entry({ at: '2026-12-07T09:00:00' }) + '\n')
      assert.throws(
        () => openStore({ dataDir: dir }).load(),
        (e) => e.code === 'CQ_DATA_CORRUPT',
      )
      writeFileSync(journalFile(), entry({ seq: 2 ** 53 }) + '\n')
      assert.throws(
        () => openStore({ dataDir: dir }).load(),
        (e) => e.code === 'CQ_DATA_CORRUPT',
      )
    })

    it('counts a dropped tail in bytes, even when it ends inside a multibyte character', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      appendFileSync(journalFile(), Buffer.from([0xc3]))
      const { recovery } = await openStore({ dataDir: dir, clock: clock() }).write([])
      assert.equal(recovery.truncatedBytes, 1)
      assert.equal(readFileSync(journalFile()).at(-1), 0x0a)
    })

    it('rejects a group header inside another group', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      await store.write(pushEvent(2))
      const lines = readFileSync(journalFile(), 'utf8').trimEnd().split('\n')
      lines[0] = lines[0].replace('"batch":2', '"batch":3')
      writeFileSync(journalFile(), lines.slice(0, 3).join('\n') + '\n')
      rmSync(join(dir, 'state.json'))
      rmSync(join(dir, 'state.json.bak'), { force: true })
      assert.throws(
        () => openStore({ dataDir: dir }).load(),
        (e) => e.code === 'CQ_DATA_CORRUPT',
      )
    })

    it('removes the temp file when staging a snapshot fails', () => {
      const target = join(dir, 'x.json')
      mock.method(fs, 'fsyncSync', () => {
        throw new Error('disk gone')
      })
      syncBuiltinESMExports()
      try {
        assert.throws(() => writeFileAtomic(target, '{}'), /disk gone/)
      } finally {
        mock.restoreAll()
        syncBuiltinESMExports()
      }
      assert.deepEqual(
        readdirSync(dir).filter((f) => f.startsWith('x.json')),
        [],
      )
    })

    it('removes a lock it created when writing the owner record fails', () => {
      mock.method(fs, 'writeSync', () => {
        throw Object.assign(new Error('EFBIG'), { code: 'EFBIG' })
      })
      syncBuiltinESMExports()
      try {
        assert.throws(() => acquireLock(dir), /EFBIG/)
      } finally {
        mock.restoreAll()
        syncBuiltinESMExports()
      }
      assert.equal(existsSync(join(dir, LOCK_FILE)), false)
    })
  })

  describe('write groups', () => {
    it('drops a group cut short at the end whole, and the retry writes it again', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      await store.write([...pushEvent(2), battle('PR_9')])
      const lines = readFileSync(journalFile(), 'utf8').split('\n')
      // lose the last line: the battle is gone, but its activity and award reached the disk
      writeFileSync(journalFile(), lines.slice(0, -2).join('\n') + '\n')
      rmSync(join(dir, 'state.json'))
      rmSync(join(dir, 'state.json.bak'), { force: true })

      const { state, recovery } = store.load()
      assert.equal(state.xp.total, 10, 'half a group is not shown')
      assert.equal(state.battles.counters.won, 0)
      assert.ok(recovery.truncatedBytes > 0)
      assert.equal(readFileSync(journalFile(), 'utf8').split('\n').length - 1, 4, 'plain reads leave the file alone')

      const retry = await store.write([...pushEvent(2), battle('PR_9')])
      assert.equal(retry.appended.length, 3)
      assert.equal(openStore({ dataDir: dir }).load().state.xp.total, 20)
      assert.equal(
        readFileSync(journalFile(), 'utf8').split('\n').filter(Boolean).length,
        5,
        'the cut-off half is replaced by the whole group',
      )
    })

    it('a complete group is kept when only the snapshot write was interrupted', async () => {
      await openStore({ dataDir: dir, clock: clock() }).write(pushEvent(1))
      const crashing = openStore({
        dataDir: dir,
        clock: clock(),
        hooks: {
          beforeSnapshot: () => {
            throw new Error('killed')
          },
        },
      })
      await assert.rejects(crashing.write([...pushEvent(2), battle('PR_9')]), /killed/)
      const { state } = openStore({ dataDir: dir }).load()
      assert.equal(state.xp.total, 20)
      assert.equal(state.battles.counters.won, 1)
    })

    it('a group with a hole in the middle is corruption', async () => {
      await openStore({ dataDir: dir, clock: clock() }).write([...pushEvent(1), battle('PR_1')])
      const lines = readFileSync(journalFile(), 'utf8').split('\n')
      writeFileSync(journalFile(), [lines[0], lines[2], ''].join('\n'))
      rmSync(join(dir, 'state.json'))
      rmSync(join(dir, 'state.json.bak'), { force: true })
      assert.throws(
        () => openStore({ dataDir: dir }).load(),
        (e) => e.code === 'CQ_DATA_CORRUPT',
      )
    })
  })

  describe('journal validation', () => {
    it('refuses an entry the reader would reject, before any byte is written', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      const before = journalText()
      const bad = [
        { type: 'activity', id: 'act:1', at: 'not-a-date', payload: {} },
        { type: 'activity', id: 'act:2', payload: [] },
        { type: 'activity', id: 'act:3', payload: { n: 1n } },
      ]
      for (const entry of bad)
        await assert.rejects(
          store.write([...pushEvent(2), entry]),
          (e) => e.code === 'CQ_STATE_CONFLICT' && Boolean(e.hint),
        )
      assert.equal(journalText(), before)
      assert.equal(store.load().state.xp.total, 10)
    })

    it('an award may only refer to an activity', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      const award = (activityId) => ({
        type: 'xp_award',
        id: 'award:x',
        payload: { activityId, baseXp: 5, multiplier: 1, awardedXp: 5 },
      })
      const item = { type: 'item_grant', id: 'item:x', payload: { itemId: 'sword' } }
      await rejectsWith(store.write([item, award('item:x')]), 'CQ_STATE_CONFLICT')
      await rejectsWith(store.write([award(42)]), 'CQ_STATE_CONFLICT')
      assert.equal(journalText(), '')
    })

    it('a buff expiry needs the buff id', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await rejectsWith(store.write([{ type: 'buff_expire', id: 'buff:x', payload: {} }]), 'CQ_STATE_CONFLICT')
      assert.equal(journalText(), '')
    })

    it('a newer journal version asks for an upgrade even when its record type is unknown', () => {
      writeFileSync(
        journalFile(),
        JSON.stringify({ seq: 1, id: 'future:1', type: 'from_the_future', at: 'x', schemaVersion: 2, payload: {} }) +
          '\n',
      )
      assert.throws(
        () => openStore({ dataDir: dir }).load(),
        (e) => e.code === 'CQ_SCHEMA_MIGRATION',
      )
    })

    it('does not truncate a partial tail when the rest of the journal is malformed', async () => {
      await openStore({ dataDir: dir, clock: clock() }).write(pushEvent(1))
      const text = readFileSync(journalFile(), 'utf8')
      const damaged = text + 'not json\n{"seq":9'
      writeFileSync(journalFile(), damaged)
      await rejectsWith(openStore({ dataDir: dir, clock: clock() }).write(pushEvent(2)), 'CQ_DATA_CORRUPT')
      assert.equal(readFileSync(journalFile(), 'utf8'), damaged, 'the journal was left untouched')
    })
  })

  describe('lock', () => {
    const staleBody = (extra = {}) =>
      JSON.stringify({ pid: process.pid, host: hostname(), createdAt: '2020-01-01T00:00:00.000Z', ...extra })

    it('never replaces a lock whose owner is alive, however old it is', () => {
      writeFileSync(join(dir, LOCK_FILE), staleBody())
      assert.throws(
        () => acquireLock(dir, { staleMs: 1 }),
        (e) => e.code === 'CQ_LOCKED',
      )
      assert.ok(existsSync(join(dir, LOCK_FILE)))
    })

    it('treats a lock it cannot read as held, not as abandoned', () => {
      mkdirSync(join(dir, LOCK_FILE)) // reading a directory fails with EISDIR, not ENOENT
      assert.throws(
        () => acquireLock(dir, { staleMs: 0 }),
        (e) => e.code === 'CQ_LOCKED',
      )
      assert.ok(existsSync(join(dir, LOCK_FILE)))
    })

    it('recovers a lock holding null or garbage only after the grace period', () => {
      const clockNow = fixedClock('2099-01-01T00:00:00.000Z') // file age comes from the real mtime
      for (const body of ['null', '[]', '{not json', '']) {
        writeFileSync(join(dir, LOCK_FILE), body)
        assert.throws(
          () => acquireLock(dir, { clock: fixedClock('2000-01-01T00:00:00.000Z') }),
          (e) => e.code === 'CQ_LOCKED',
          `fresh ${JSON.stringify(body)} is protected`,
        )
        acquireLock(dir, { clock: clockNow })()
        assert.ok(!existsSync(join(dir, LOCK_FILE)))
      }
    })

    it('lets only one contender clear a stale lock at a time', () => {
      writeFileSync(join(dir, LOCK_FILE), staleBody({ pid: 2 ** 22 + 99 }))
      writeFileSync(join(dir, '.lock.recover'), '')
      assert.throws(
        () => acquireLock(dir),
        (e) => e.code === 'CQ_LOCKED',
      )
      assert.ok(existsSync(join(dir, LOCK_FILE)), 'the stale lock stays while someone else is recovering')
    })

    it('a holder can check that it still owns the lock', () => {
      const release = acquireLock(dir)
      release.assertOwned()
      writeFileSync(join(dir, LOCK_FILE), JSON.stringify({ pid: 1, host: 'x', token: 'theirs' }))
      assert.throws(
        () => release.assertOwned(),
        (e) => e.code === 'CQ_LOCKED',
      )
    })

    it('a transaction that lost its lock writes nothing', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      const before = journalText()
      await rejectsWith(
        store.transaction(() => {
          writeFileSync(join(dir, LOCK_FILE), JSON.stringify({ pid: 1, host: 'x', token: 'theirs' }))
          return { entries: pushEvent(2) }
        }),
        'CQ_LOCKED',
      )
      assert.equal(journalText(), before)
    })
  })

  describe('snapshots', () => {
    it('does not choose a snapshot whose nested state cannot be replayed', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      await store.write(pushEvent(2)) // state.json is now seq 4, state.json.bak is seq 2
      const snap = snapshotOnDisk()
      snap.inventory = {}
      writeFileSync(join(dir, 'state.json'), JSON.stringify(snap))
      const { state, recovery } = store.load()
      assert.equal(recovery.source, 'backup')
      assert.equal(state.xp.total, 20)
      assert.equal(recovery.damaged[0].problem, 'bad inventory')
    })

    it('stops without touching a snapshot it could not read', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      rmSync(join(dir, 'state.json'))
      mkdirSync(join(dir, 'state.json')) // unreadable as a file: EISDIR
      await assert.rejects(store.write(pushEvent(2)), (e) => e.code === 'CQ_UNKNOWN')
      assert.ok(existsSync(join(dir, 'state.json')))
      assert.deepEqual(
        readdirSync(dir).filter((f) => f.includes('corrupt')),
        [],
      )
    })

    it('a refused write after a recoverable load leaves the damaged snapshot where it was', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      writeFileSync(join(dir, 'state.json'), 'garbage')
      const bad = {
        type: 'xp_award',
        id: 'award:act:none:commit',
        payload: { entryType: 'activity', activityId: 'act:none', awardedXp: 1 },
      }
      await rejectsWith(store.write([bad]), 'CQ_STATE_CONFLICT')
      assert.equal(readFileSync(join(dir, 'state.json'), 'utf8'), 'garbage')
      assert.deepEqual(
        readdirSync(dir).filter((f) => f.includes('corrupt')),
        [],
      )
      await store.write(pushEvent(2))
      assert.equal(readdirSync(dir).filter((f) => f.includes('corrupt')).length, 1, 'moved aside once a write commits')
      assert.equal(store.load().state.xp.total, 20)
    })

    it('falls back when the journal does not replay onto a snapshot', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      const snap = snapshotOnDisk()
      for (const total of [-10, Number.MAX_SAFE_INTEGER - 1]) {
        // -10 fails the shape check; a total near the limit passes it but overflows when the tail replays.
        writeFileSync(
          join(dir, 'state.json'),
          JSON.stringify({
            ...snap,
            xp: { ...snap.xp, total },
            meta: { ...snap.meta, lastSeq: 0 },
            derivedFingerprint: 'journal:0',
          }),
        )
        rmSync(join(dir, 'state.json.bak'), { force: true })
        const { state, recovery } = openStore({ dataDir: dir, clock: clock() }).load()
        assert.equal(state.xp.total, 10, `total ${total}`)
        assert.equal(recovery.source, 'journal')
        assert.equal(recovery.damaged.length, 1)
      }
    })

    it('a refused write does not repair the journal tail first', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      appendFileSync(journalFile(), '{"seq":3,"id":"act:rest:half')
      const before = readFileSync(journalFile())
      await rejectsWith(store.write(pushEvent(2), { streak: { currentDays: 2 } }), 'CQ_STATE_CONFLICT')
      assert.deepEqual(readFileSync(journalFile()), before, 'refused: the partial line is still there')
      const ok = await store.write(pushEvent(2))
      assert.ok(ok.recovery.truncatedBytes > 0)
      assert.equal(store.load().state.xp.total, 20)
    })

    it('syncs the journal before acknowledging a write that skips everything', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      const realOpen = fs.openSync
      const realFsync = fs.fsyncSync
      const journalFds = new Set()
      const events = []
      mock.method(fs, 'openSync', (path, flags, ...rest) => {
        const fd = realOpen(path, flags, ...rest)
        if (String(path) === journalFile()) journalFds.add(fd)
        return fd
      })
      const realClose = fs.closeSync
      mock.method(fs, 'closeSync', (fd) => {
        journalFds.delete(fd) // descriptor numbers are reused once closed
        return realClose(fd)
      })
      mock.method(fs, 'fsyncSync', (fd) => {
        if (journalFds.has(fd)) events.push('journal synced')
        return realFsync(fd)
      })
      syncBuiltinESMExports()
      try {
        const retry = await store.write(pushEvent(1))
        events.push('acknowledged')
        assert.equal(retry.appended.length, 0)
      } finally {
        mock.restoreAll()
        syncBuiltinESMExports()
      }
      assert.deepEqual(events, ['journal synced', 'acknowledged'])
    })

    it('a journal that cannot be synced fails the write with a typed error', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      const realOpen = fs.openSync
      const realFsync = fs.fsyncSync
      const journalFds = new Set()
      mock.method(fs, 'openSync', (path, flags, ...rest) => {
        const fd = realOpen(path, flags, ...rest)
        if (String(path) === journalFile()) journalFds.add(fd)
        return fd
      })
      const realClose = fs.closeSync
      mock.method(fs, 'closeSync', (fd) => {
        journalFds.delete(fd) // descriptor numbers are reused once closed
        return realClose(fd)
      })
      mock.method(fs, 'fsyncSync', (fd) => {
        if (journalFds.has(fd)) throw Object.assign(new Error('EIO'), { code: 'EIO' })
        return realFsync(fd)
      })
      syncBuiltinESMExports()
      try {
        await assert.rejects(store.write(pushEvent(1)), (e) => e.code === 'CQ_UNKNOWN' && Boolean(e.hint))
      } finally {
        mock.restoreAll()
        syncBuiltinESMExports()
      }
    })

    it('does not trust a snapshot at the journal tip whose totals differ from the journal', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1))
      const snap = snapshotOnDisk()
      writeFileSync(join(dir, 'state.json'), JSON.stringify({ ...snap, xp: { ...snap.xp, total: 999 } }))
      rmSync(join(dir, 'state.json.bak'), { force: true })
      const { state, recovery } = openStore({ dataDir: dir, clock: clock() }).load()
      assert.equal(state.xp.total, 10)
      assert.equal(recovery.source, 'journal')
      assert.deepEqual(
        recovery.damaged.map((d) => d.file),
        ['state.json'],
      )
    })

    it('does not trust a snapshot whose item quantity differs from the journal', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write([{ type: 'item_grant', id: 'item:a', payload: { itemId: 'gem', quantity: 1 } }])
      const snap = snapshotOnDisk()
      const items = snap.inventory.items.map((i) => ({ ...i, quantity: 99 }))
      writeFileSync(join(dir, 'state.json'), JSON.stringify({ ...snap, inventory: { ...snap.inventory, items } }))
      rmSync(join(dir, 'state.json.bak'), { force: true })
      const { state, recovery } = openStore({ dataDir: dir, clock: clock() }).load()
      assert.equal(state.inventory.items[0].quantity, 1)
      assert.equal(recovery.source, 'journal')
    })

    it('keeps a migration that reshapes a journaled value, and journals it on the next write', async () => {
      await openStore({ dataDir: dir, clock: clock() }).write(pushEvent(1), { streak: { days: 3 } }, 'op-1')
      const rename = {
        from: 1,
        to: 2,
        migrate: (s) => ({ ...s, schemaVersion: 2, streak: s.streak && { currentDays: s.streak.days } }),
      }
      const store = openStore({ dataDir: dir, clock: clock(), migrations: [rename], schemaVersion: 2 })
      const loaded = store.load()
      assert.equal(loaded.recovery.source, 'snapshot', 'the migrated snapshot is kept')
      assert.deepEqual(loaded.state.streak, { currentDays: 3 })
      await store.write(pushEvent(2))
      assert.ok(store.entries().some((e) => e.id === 'set:migration:2'))
      rmSync(join(dir, 'state.json'))
      rmSync(join(dir, 'state.json.bak'), { force: true })
      const rebuilt = openStore({ dataDir: dir, clock: clock(), migrations: [rename], schemaVersion: 2 }).load()
      assert.equal(rebuilt.recovery.source, 'journal')
      assert.deepEqual(rebuilt.state.streak, { currentDays: 3 }, 'a replay now gives the migrated value')
      const reread = openStore({ dataDir: dir, clock: clock(), migrations: [rename], schemaVersion: 2 })
      await reread.write(pushEvent(3))
      assert.equal(reread.load().recovery.source, 'snapshot', 'and the next snapshot matches the journal')
    })

    it('falls back from a snapshot with a malformed list member instead of failing the load', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write([{ type: 'item_grant', id: 'item:a', payload: { itemId: 'gem', quantity: 1 } }])
      const snap = snapshotOnDisk()
      for (const bad of [
        { inventory: { ...snap.inventory, items: [null] } },
        { battles: { ...snap.battles, recent: [null] } },
        { achievements: { unlocked: [null] } },
        { quests: { claims: [null] } },
        { buffs: [null] },
      ]) {
        writeFileSync(join(dir, 'state.json'), JSON.stringify({ ...snap, ...bad }))
        rmSync(join(dir, 'state.json.bak'), { force: true })
        const { state, recovery } = openStore({ dataDir: dir, clock: clock() }).load()
        assert.equal(state.inventory.items[0].quantity, 1, Object.keys(bad)[0])
        assert.equal(recovery.source, 'journal')
      }
      await openStore({ dataDir: dir, clock: clock() }).write(pushEvent(1))
    })

    it('lets the caller change a value in the same write that journals its migration', async () => {
      await openStore({ dataDir: dir, clock: clock() }).write(pushEvent(1), { streak: { days: 3 } }, 'op-1')
      const rename = {
        from: 1,
        to: 2,
        migrate: (s) => ({ ...s, schemaVersion: 2, streak: s.streak && { currentDays: s.streak.days } }),
      }
      const store = openStore({ dataDir: dir, clock: clock(), migrations: [rename], schemaVersion: 2 })
      const result = await store.write(pushEvent(2), { streak: { currentDays: 4 } }, 'op-2')
      assert.deepEqual(result.state.streak, { currentDays: 4 })
      assert.deepEqual(store.load().state.streak, { currentDays: 4 })
      rmSync(join(dir, 'state.json'))
      rmSync(join(dir, 'state.json.bak'), { force: true })
      const replayed = openStore({ dataDir: dir, clock: clock(), migrations: [rename], schemaVersion: 2 }).load()
      assert.deepEqual(replayed.state.streak, { currentDays: 4 }, 'the journal replays the same order')
    })

    it('keeps a valid snapshot that a migration reshaped', async () => {
      await openStore({ dataDir: dir, clock: clock() }).write([
        { type: 'item_grant', id: 'item:a', payload: { itemId: 'gem', quantity: 1 } },
      ])
      const addRarity = {
        from: 1,
        to: 2,
        migrate: (s) => ({
          ...s,
          schemaVersion: 2,
          inventory: { ...s.inventory, items: s.inventory.items.map((i) => ({ ...i, rarity: 'common' })) },
        }),
      }
      const { state, recovery } = openStore({ dataDir: dir, migrations: [addRarity], schemaVersion: 2 }).load()
      assert.equal(recovery.source, 'snapshot')
      assert.deepEqual(recovery.damaged, [])
      assert.equal(state.inventory.items[0].rarity, 'common')
    })

    it('does not trust a snapshot whose journaled streak differs from the journal', async () => {
      const store = openStore({ dataDir: dir, clock: clock() })
      await store.write(pushEvent(1), { streak: { currentDays: 3 } }, 'op-1')
      const snap = snapshotOnDisk()
      writeFileSync(join(dir, 'state.json'), JSON.stringify({ ...snap, streak: { currentDays: 99 } }))
      rmSync(join(dir, 'state.json.bak'), { force: true })
      const { state, recovery } = openStore({ dataDir: dir, clock: clock() }).load()
      assert.deepEqual(state.streak, { currentDays: 3 })
      assert.equal(recovery.source, 'journal')
    })

    /** Records which paths reach fsync while open, tracking descriptors from open to close. */
    const trackSyncs = (failOn) => {
      const realOpen = fs.openSync
      const realFsync = fs.fsyncSync
      const realClose = fs.closeSync
      const open = new Map()
      const synced = []
      mock.method(fs, 'openSync', (path, flags, ...rest) => {
        const fd = realOpen(path, flags, ...rest)
        open.set(fd, String(path))
        return fd
      })
      mock.method(fs, 'fsyncSync', (fd) => {
        const path = open.get(fd)
        if (failOn && path === failOn) throw Object.assign(new Error('EIO'), { code: 'EIO' })
        synced.push(path)
        return realFsync(fd)
      })
      mock.method(fs, 'closeSync', (fd) => {
        open.delete(fd)
        return realClose(fd)
      })
      syncBuiltinESMExports()
      return synced
    }
    const untrack = () => {
      mock.restoreAll()
      syncBuiltinESMExports()
    }
    const posixOnly = { skip: process.platform === 'win32' && 'Windows has no directory fsync' }

    it('syncs every directory a first save creates', posixOnly, async () => {
      const dataDir = join(dir, 'a', 'b', 'c')
      const synced = trackSyncs()
      try {
        await openStore({ dataDir, clock: clock() }).write(pushEvent(1))
      } finally {
        untrack()
      }
      for (const d of [dir, join(dir, 'a'), join(dir, 'a', 'b'), dataDir]) assert.ok(synced.includes(d), `${d} synced`)
    })

    it('a parent directory that cannot be synced fails the first save with a typed error', posixOnly, async () => {
      const dataDir = join(dir, 'a', 'b')
      trackSyncs(join(dir, 'a'))
      try {
        await assert.rejects(openStore({ dataDir, clock: clock() }).write(pushEvent(1)), (e) => e.code === 'CQ_UNKNOWN')
      } finally {
        untrack()
      }
    })

    it('a retry, even in a new process, syncs the folder path a failed first save left', posixOnly, async () => {
      const dataDir = join(dir, 'a', 'b')
      trackSyncs(join(dir, 'a'))
      try {
        await assert.rejects(openStore({ dataDir, clock: clock() }).write(pushEvent(1)), (e) => e.code === 'CQ_UNKNOWN')
      } finally {
        untrack()
      }
      assert.ok(existsSync(dataDir), 'the folders exist now, so the retry creates nothing')
      const synced = trackSyncs()
      try {
        await openStore({ dataDir, clock: clock() }).write(pushEvent(1))
      } finally {
        untrack()
      }
      for (const d of [dir, join(dir, 'a')]) assert.ok(synced.includes(d), `${d} synced on the retry`)
    })

    it('keeps every file in one folder when the data path goes through a symlink and ..', posixOnly, async () => {
      fs.mkdirSync(join(dir, 'real', 'deep'), { recursive: true })
      fs.symlinkSync(join(dir, 'real', 'deep'), join(dir, 'link'))
      const dataDir = `${dir}/link/../data`
      await openStore({ dataDir, clock: clock() }).write(pushEvent(1))
      await openStore({ dataDir, clock: clock() }).write(pushEvent(2))
      const files = fs.readdirSync(join(dir, 'data'))
      assert.ok(files.some((f) => f.startsWith('journal-')) && files.includes('state.json'), files.join(','))
      assert.ok(!fs.existsSync(join(dir, 'real', 'data')), 'nothing was written through the symlink')
      assert.equal(openStore({ dataDir, clock: clock() }).load().state.counters.activityEvents, 2)
    })

    it('creates the data folder and its files for the owner only', posixOnly, async () => {
      const dataDir = join(dir, 'private', 'cq')
      const store = openStore({ dataDir, clock: clock() })
      await store.write(pushEvent(1))
      const mode = (p) => fs.statSync(p).mode & 0o777
      assert.equal(mode(dataDir), 0o700)
      assert.equal(mode(join(dir, 'private')), 0o700)
      for (const f of fs.readdirSync(dataDir)) assert.equal(mode(join(dataDir, f)) & 0o077, 0, `${f} is owner-only`)
    })

    it('fails a first save when the folder holding its new link cannot be opened to sync', posixOnly, async () => {
      const dataDir = join(dir, 'a', 'b')
      const realOpen = fs.openSync
      mock.method(fs, 'openSync', (path, flags, ...rest) => {
        if (String(path) === dir && flags === 'r') throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
        return realOpen(path, flags, ...rest)
      })
      syncBuiltinESMExports()
      try {
        await assert.rejects(openStore({ dataDir, clock: clock() }).write(pushEvent(1)), (e) => e.code === 'CQ_UNKNOWN')
      } finally {
        mock.restoreAll()
        syncBuiltinESMExports()
      }
    })

    it('excuses an unreadable ancestor above the folders a save created', posixOnly, async () => {
      const dataDir = join(dir, 'a')
      const above = dirname(dir)
      const realOpen = fs.openSync
      mock.method(fs, 'openSync', (path, flags, ...rest) => {
        if (String(path) === above && flags === 'r') throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
        return realOpen(path, flags, ...rest)
      })
      syncBuiltinESMExports()
      try {
        await openStore({ dataDir, clock: clock() }).write(pushEvent(1))
      } finally {
        mock.restoreAll()
        syncBuiltinESMExports()
      }
    })

    it('a new journal file whose folder cannot be synced is an unknown outcome', posixOnly, async () => {
      const store = openStore({ dataDir: dir, clock: clock() }) // the folder exists, the journal file doesn't
      trackSyncs(dir)
      try {
        await assert.rejects(
          store.write(pushEvent(1)),
          (e) => e.code === 'CQ_UNKNOWN' && /may or may not/.test(e.message),
        )
      } finally {
        untrack()
      }
    })

    it('does not move damaged snapshots aside when the write is refused', async () => {
      writeFileSync(join(dir, 'state.json'), 'garbage')
      const store = openStore({ dataDir: dir, clock: clock() })
      await rejectsWith(store.write(pushEvent(1)), 'CQ_DATA_CORRUPT')
      await rejectsWith(store.write(pushEvent(1)), 'CQ_DATA_CORRUPT')
      assert.equal(readFileSync(join(dir, 'state.json'), 'utf8'), 'garbage')
    })

    it('gives each quarantined file its own name', () => {
      const now = new Date('2026-12-07T12:00:00.000Z')
      const names = new Set()
      for (let i = 0; i < 3; i += 1) {
        writeFileSync(join(dir, 'state.json'), `damaged ${i}`)
        names.add(quarantine(dir, 'state.json', now))
      }
      assert.equal(names.size, 3)
      assert.equal(readdirSync(dir).filter((f) => f.includes('.corrupt-')).length, 3)
    })
  })

  describe('migrations', () => {
    const addTitles = { from: 1, to: 2, migrate: (s) => ({ ...s, schemaVersion: 2, titles: [] }) }

    it('rejects a migration that moves the replay cursor', () => {
      const rewind = {
        from: 1,
        to: 2,
        migrate: (s) => ({ ...s, schemaVersion: 2, meta: { ...s.meta, lastSeq: s.meta.lastSeq - 1 } }),
      }
      const base = { ...emptyState(), meta: { ...emptyState().meta, lastSeq: 2 }, derivedFingerprint: 'journal:2' }
      assert.throws(
        () => runMigrations(base, [rewind], 2),
        (e) => e.code === 'CQ_SCHEMA_MIGRATION' && /cursor/.test(e.message),
      )
      assert.equal(runMigrations(base, [addTitles], 2).state.meta.lastSeq, 2, 'shape-only migrations still pass')
    })

    it('turns a thrown null into a migration error', () => {
      const boom = {
        from: 1,
        to: 2,
        migrate: () => {
          throw null
        },
      }
      assert.throws(
        () => runMigrations(emptyState(), [boom], 2),
        (e) => e.code === 'CQ_SCHEMA_MIGRATION',
      )
    })

    it('applies migrations when the state is rebuilt from the journal and when a store is new', async () => {
      const store = openStore({ dataDir: dir, clock: clock(), migrations: [addTitles], schemaVersion: 2 })
      const first = await store.write(pushEvent(1))
      assert.equal(first.state.schemaVersion, 2, 'a new store starts at the current schema')
      assert.deepEqual(first.state.titles, [])
      rmSync(join(dir, 'state.json'))
      rmSync(join(dir, 'state.json.bak'), { force: true })
      const { state, recovery } = store.load()
      assert.equal(recovery.source, 'journal')
      assert.equal(state.schemaVersion, 2)
      assert.deepEqual(state.titles, [])
    })
  })
})
