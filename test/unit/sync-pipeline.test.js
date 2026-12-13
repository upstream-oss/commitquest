import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { CommitQuestError } from '../../src/shared/errors.js'
import {
  runSync,
  normalizeEvent,
  normalizeEvents,
  localDate,
  commitXp,
  streakDays,
  streakMultiplier,
  planEntries,
  defaultRules,
} from '../../src/engine/sync/index.js'

const USER = 'octo-dev'
const clock = { now: () => new Date('2026-12-07T12:00:00.000Z') }

// ------------------------------------------------------------------ fixtures

let nextId = 1000
const ev = (type, payload, createdAt = '2026-12-06T10:00:00Z', extra = {}) => ({
  id: String(extra.id ?? nextId++),
  type,
  actor: extra.actor ?? USER,
  repo: { name: 'acme/web', id: 1 },
  createdAt,
  visibility: 'public',
  payload,
})
const push = (size, at, extra) =>
  ev('PushEvent', { ref: 'refs/heads/main', size, distinctSize: size, head: 'abc' }, at, extra)
const prOpened = (n, at) =>
  ev('PullRequestEvent', { action: 'opened', number: n, nodeId: `PR_${n}`, title: `PR ${n}`, merged: false }, at)
const prMerged = (n, at, extra) =>
  ev('PullRequestEvent', { action: 'closed', number: n, nodeId: `PR_${n}`, title: `PR ${n}`, merged: true }, at, extra)
const review = (n, at) =>
  ev('PullRequestReviewEvent', { action: 'created', state: 'approved', prNumber: n, prNodeId: `PR_${n}` }, at)
const issue = (action, n, at) => ev('IssuesEvent', { action, number: n, title: `Issue ${n}` }, at)

/** In-memory stand-in for the #38 store: same id dedupe and transaction shape. */
function memoryStore() {
  const journal = []
  let transactions = 0
  return {
    journal,
    get transactions() {
      return transactions
    },
    entries: () => journal.map((e) => structuredClone(e)),
    async transaction(fn) {
      transactions += 1
      const plan = await fn(null)
      const ids = new Set(journal.map((e) => e.id))
      const appended = []
      const skipped = []
      for (const entry of plan.entries) {
        if (ids.has(entry.id)) {
          skipped.push(entry.id)
          continue
        }
        // As in the store (#45): a private_mark may name an activity never recorded; everything else must follow it.
        const refers = entry.type !== 'private_mark' && entry.payload.activityId
        if (refers && !ids.has(entry.payload.activityId)) throw new Error(`write order: ${entry.id}`)
        const stored = { seq: journal.length + 1, ...structuredClone(entry) }
        journal.push(stored)
        appended.push(stored)
        ids.add(entry.id)
      }
      return { appended, skipped }
    },
  }
}

/** Fake GitHub adapter returning a fixed list of events. */
function fakeClient(events, { notModified = false } = {}) {
  const calls = []
  return {
    calls,
    async listEvents(input) {
      calls.push(input)
      return { events: notModified ? [] : events, notModified, etag: '"e1"' }
    },
  }
}

const normalized = (events) => normalizeEvents(events, { username: USER, timezone: 'UTC' }).activities

const sync = (events, store, extra = {}) =>
  runSync({ client: fakeClient(events), store, username: USER, clock, ...extra })

// ------------------------------------------------------------------- tests

describe('normalize', () => {
  const ctx = { username: USER, timezone: 'UTC' }

  it('maps the supported events to activity kinds', () => {
    const kinds = [push(3), prOpened(1), prMerged(1), review(2), issue('opened', 3), issue('closed', 3)].map(
      (e) => normalizeEvent(e, ctx).activity?.payload.kind,
    )
    assert.deepEqual(kinds, ['commit', 'pr_opened', 'pr_merged', 'pr_reviewed', 'issue_opened', 'issue_closed'])
    const commit = normalizeEvent(push(3), ctx).activity
    assert.equal(commit.payload.units, 3)
    assert.match(commit.id, /^act:rest:PushEvent:\d+$/)
    assert.equal(normalizeEvent(review(2), ctx).activity.payload.attribution, 'reviewed')
  })

  it('a push with no size at all (GitHub dropped it) counts as one commit, an explicit zero stays empty', () => {
    const bare = ev(
      'PushEvent',
      { ref: 'refs/heads/main', size: null, distinctSize: null, head: 'abc', before: 'def' },
      '2026-12-01T10:00:00Z',
    )
    assert.equal(normalizeEvent(bare, ctx).activity.payload.units, 1)
    const empty = ev(
      'PushEvent',
      { ref: 'refs/heads/main', size: 0, distinctSize: 0, head: 'abc' },
      '2026-12-01T10:00:00Z',
    )
    assert.equal(normalizeEvent(empty, ctx).excluded, 'empty-push')
  })

  it('excludes bots, other people, tag pushes, empty pushes, merges and other events', () => {
    const reason = (e) => normalizeEvent(e, ctx).excluded
    assert.equal(reason(push(1, undefined, { actor: 'dependabot[bot]' })), 'bot')
    assert.equal(reason(push(1, undefined, { actor: 'someone-else' })), 'not-own')
    assert.equal(reason(ev('PushEvent', { ref: 'refs/tags/v1.0.0', size: 1, distinctSize: 1 })), 'tag-push')
    assert.equal(reason(ev('PushEvent', { ref: 'refs/heads/main', size: 2, distinctSize: 0 })), 'empty-push')
    assert.equal(
      reason(
        ev('PushEvent', {
          ref: 'refs/heads/main',
          commits: [{ message: 'Merge pull request #4 from x/y', distinct: true }],
        }),
      ),
      'merge-only',
    )
    assert.equal(
      normalizeEvent(
        ev('PushEvent', {
          ref: 'refs/heads/main',
          commits: [
            { message: 'Merge branch main into feature', distinct: true },
            { message: 'Fix bug', distinct: true },
          ],
        }),
        ctx,
      ).activity.payload.units,
      1,
    )
    assert.equal(reason(ev('PullRequestEvent', { action: 'closed', merged: false })), 'unsupported')
    assert.equal(reason(ev('WatchEvent', {})), 'unsupported')
  })

  it('uses the local date of the configured timezone', () => {
    assert.equal(localDate('2026-12-06T20:00:00Z', 'Asia/Kolkata'), '2026-12-07')
    assert.equal(localDate('2026-12-06T20:00:00Z', 'America/Los_Angeles'), '2026-12-06')
    const a = normalizeEvent(push(1, '2026-12-06T20:00:00Z'), { username: USER, timezone: 'Asia/Kolkata' }).activity
    assert.equal(a.payload.localDate, '2026-12-07')
  })

  it('dedupes by id and orders by (occurredAt, id)', () => {
    const later = push(1, '2026-12-06T12:00:00Z', { id: 1 })
    const earlier = push(1, '2026-12-06T08:00:00Z', { id: 2 })
    const { activities, excluded } = normalizeEvents([later, earlier, later, ev('WatchEvent', {})], ctx)
    assert.deepEqual(
      activities.map((a) => a.id),
      ['act:rest:PushEvent:2', 'act:rest:PushEvent:1'],
    )
    assert.deepEqual(excluded, { unsupported: 1 })
  })
})

describe('award rules', () => {
  it('commit XP: 10 for the first 20 a day, 1 for the next 20, then 0', () => {
    assert.equal(commitXp(0, 1), 10)
    assert.equal(commitXp(0, 20), 200)
    assert.equal(commitXp(0, 25), 205)
    assert.equal(commitXp(38, 5), 2)
    assert.equal(commitXp(40, 3), 0)
  })

  it('streak multiplier is 1 + 0.05 per day, capped at 2.0', () => {
    const dates = new Set(Array.from({ length: 9 }, (_, i) => `2026-12-0${i + 1}`))
    assert.equal(streakDays(dates, '2026-12-09'), 9)
    assert.equal(streakDays(dates, '2026-12-10'), 0)
    assert.equal(streakMultiplier(9), 1.45)
    assert.equal(streakMultiplier(30), 2)
  })
})

describe('runSync', () => {
  it('writes activities and awards, and returns a sync report', async () => {
    const store = memoryStore()
    const phases = []
    const result = await sync(
      [
        push(2, '2026-12-06T09:00:00Z'),
        prOpened(5, '2026-12-06T10:00:00Z'),
        review(6, '2026-12-06T11:00:00Z'),
        issue('closed', 7, '2026-12-06T12:00:00Z'),
      ],
      store,
      {
        onProgress: (p) => phases.push(p.phase),
      },
    )
    assert.equal(result.newActivities, 4)
    assert.equal(result.duplicatesSkipped, 0)
    // all on one day → 1-day streak → multiplier 1.05
    assert.deepEqual(
      result.awards.map((a) => [a.kind, a.baseXp, a.multiplier, a.awardedXp]),
      [
        ['commit', 20, 1.05, 21],
        ['pr_opened', 15, 1.05, 16],
        ['pr_reviewed', 15, 1.05, 16],
        ['issue_closed', 10, 1.05, 11],
      ],
    )
    assert.equal(result.xpAwarded, 64)
    assert.equal(phases.at(-1), 'done')
    assert.deepEqual(
      store.journal.map((e) => e.type),
      ['activity', 'xp_award', 'activity', 'xp_award', 'activity', 'xp_award', 'activity', 'xp_award'],
    )
  })

  it('a second sync of the same events awards nothing', async () => {
    const store = memoryStore()
    const events = [push(3), prMerged(9)]
    await sync(events, store)
    const before = store.entries()
    const again = await sync(events, store)
    assert.equal(again.newActivities, 0)
    assert.equal(again.xpAwarded, 0)
    assert.equal(again.duplicatesSkipped, 2)
    assert.deepEqual(store.entries(), before)
  })

  it('ids survive reruns and API order does not change awards', async () => {
    const events = [
      push(5, '2026-12-04T09:00:00Z'),
      push(18, '2026-12-05T09:00:00Z'),
      push(4, '2026-12-05T18:00:00Z'),
      prMerged(3, '2026-12-05T12:00:00Z'),
      review(4, '2026-12-06T09:00:00Z'),
    ]
    const a = memoryStore()
    const b = memoryStore()
    await sync(events, a)
    await sync([...events].reverse(), b)
    assert.deepEqual(b.entries(), a.entries())
  })

  it('applies the daily commit cap across syncs', async () => {
    const store = memoryStore()
    await sync([push(15, '2026-12-06T09:00:00Z')], store)
    const second = await sync([push(10, '2026-12-06T15:00:00Z')], store)
    assert.equal(second.awards[0].baseXp, 5 * 10 + 5 * 1)
  })

  it('corrects an earlier award when a late activity lengthens its streak', async () => {
    const late = push(5, '2026-12-06T10:00:00Z', { id: 1 })
    const earlier = push(1, '2026-12-05T10:00:00Z', { id: 2 })
    const xp = (store) =>
      store.journal.filter((e) => e.payload.awardedXp !== undefined).reduce((n, e) => n + e.payload.awardedXp, 0)

    const store = memoryStore()
    await sync([late], store)
    const award = store.journal.find((e) => e.type === 'xp_award')
    assert.equal(award.payload.multiplier, 1.05)
    const original = structuredClone(award)

    const second = await sync([late, earlier], store)
    const [correction] = store.journal.filter((e) => e.type === 'xp_correction')
    assert.deepEqual(
      store.journal.find((e) => e.id === award.id),
      original,
      'the award itself is never edited',
    )
    assert.equal(correction.payload.awardId, award.id)
    assert.equal(correction.payload.previousMultiplier, 1.05)
    assert.equal(correction.payload.multiplier, 1.1)
    assert.equal(correction.payload.awardedXp, 2)
    assert.equal(second.xpAwarded, 11 + 2, 'the new activity, plus the correction')

    const together = memoryStore()
    await sync([late, earlier], together)
    assert.equal(xp(store), xp(together), 'same total as processing both together')

    const size = store.journal.length
    const rerun = await sync([late, earlier], store)
    assert.equal(rerun.xpAwarded, 0)
    assert.equal(store.journal.length, size)
  })

  it('creates one battle per merged PR, after its activity and award', async () => {
    const store = memoryStore()
    let calls = 0
    const resolveBattle = (activity) => {
      calls += 1
      return { outcome: 'win', seed: 7, prNumber: activity.payload.details.prNumber }
    }
    const merged = prMerged(11, '2026-12-06T10:00:00Z', { id: 1 })
    const mergedAgain = prMerged(11, '2026-12-06T10:05:00Z', { id: 2 }) // GitHub reported it twice
    const result = await sync([merged, mergedAgain], store, { resolveBattle })
    assert.equal(calls, 1)
    assert.deepEqual(
      result.battles.map((b) => b.id),
      ['battle:PR_11'],
    )
    assert.deepEqual(
      store.journal.map((e) => e.type),
      ['activity', 'xp_award', 'battle', 'activity', 'xp_award'],
    )
    const rerun = await sync([merged, mergedAgain], store, { resolveBattle })
    assert.equal(rerun.battles.length, 0)
    assert.equal(calls, 1)
  })

  it('a merge synced without a resolver gets its battle on a later sync', async () => {
    const store = memoryStore()
    const merged = prMerged(12, '2026-12-06T10:00:00Z', { id: 31 })
    await sync([merged], store)
    assert.equal(store.journal.filter((e) => e.type === 'battle').length, 0)
    const resolveBattle = () => ({ outcome: 'win', seed: 1 })
    const later = await sync([], store, { resolveBattle })
    assert.deepEqual(
      later.battles.map((b) => b.id),
      ['battle:PR_12'],
    )
    const again = await sync([merged], store, { resolveBattle })
    assert.equal(again.battles.length, 0, 'still one battle per PR')
  })

  it('a recorded private merge reaches the resolver only when the run opts in', async () => {
    const store = memoryStore()
    const priv = { ...prMerged(13, '2026-12-06T10:00:00Z', { id: 51 }), visibility: 'private' }
    await sync([priv], store, { includePrivate: true })
    let calls = 0
    const resolveBattle = () => {
      calls += 1
      return { outcome: 'win', seed: 1 }
    }
    const publicRun = await sync([], store, { resolveBattle })
    assert.equal(calls, 0)
    assert.equal(publicRun.battles.length, 0)
    const optedIn = await sync([], store, { resolveBattle, includePrivate: true })
    assert.equal(optedIn.battles.length, 1)
  })

  it('a merge recorded without its PR node id is settled when a later batch brings it', async () => {
    const store = memoryStore()
    const bare = ev(
      'PullRequestEvent',
      { action: 'closed', number: 14, title: 'PR 14', merged: true },
      '2026-12-06T10:00:00Z',
      {
        id: 61,
      },
    )
    await sync([bare], store)
    const full = prMerged(14, '2026-12-06T10:00:00Z', { id: 61 })
    const resolveBattle = () => ({ outcome: 'win', seed: 1 })
    const later = await sync([full], store, { resolveBattle })
    assert.equal(later.newActivities, 0, 'still one activity')
    assert.deepEqual(
      later.battles.map((b) => b.id),
      ['battle:PR_14'],
    )
  })

  it('keeps a PR node id learned while the battle could not settle, for a later empty sync', async () => {
    const store = memoryStore()
    const bare = ev(
      'PullRequestEvent',
      { action: 'closed', number: 16, title: 'PR 16', merged: true },
      '2026-12-06T10:00:00Z',
      { id: 81 },
    )
    await sync([bare], store)
    const full = prMerged(16, '2026-12-06T10:00:00Z', { id: 81 })
    const unsettled = await sync([full], store, { resolveBattle: () => null })
    assert.equal(unsettled.battles.length, 0)
    const noResolver = await sync([full], store)
    assert.equal(noResolver.battles.length, 0)
    assert.deepEqual(
      store.journal.filter((e) => e.type === 'pr_identity').map((e) => [e.id, e.payload.prNodeId]),
      [['pr-id:act:rest:PullRequestEvent:81', 'PR_16']],
      'recorded once, without awarding the merge again',
    )
    const xpEntries = store.journal.filter((e) => e.type === 'xp_award').length
    const later = await sync([], store, { resolveBattle: () => ({ outcome: 'win', seed: 1 }) })
    assert.deepEqual(
      later.battles.map((b) => b.id),
      ['battle:PR_16'],
    )
    assert.equal(store.journal.filter((e) => e.type === 'xp_award').length, xpEntries)
  })

  it('gives the resolver the newest details of a recorded merge, keeping its known node id', async () => {
    const store = memoryStore()
    await sync([prMerged(17, '2026-12-06T10:00:00Z', { id: 91 })], store)
    const resolveBattle = (a) => (a.payload.details.linesAdded == null ? null : { outcome: 'win', seed: 1 })
    const enriched = ev(
      'PullRequestEvent',
      { action: 'closed', number: 17, title: 'PR 17', merged: true, additions: 1000 },
      '2026-12-06T10:00:00Z',
      { id: 91 },
    )
    const result = await sync([enriched], store, { resolveBattle })
    assert.deepEqual(
      result.battles.map((b) => b.id),
      ['battle:PR_17'],
    )
  })

  it('a sparse copy of a recorded merge does not hide its PR node id', async () => {
    const store = memoryStore()
    const full = prMerged(15, '2026-12-06T10:00:00Z', { id: 71 })
    await sync([full], store)
    const sparse = ev(
      'PullRequestEvent',
      { action: 'closed', number: 15, title: 'PR 15', merged: true },
      '2026-12-06T10:00:00Z',
      { id: 71 },
    )
    const result = await sync([sparse], store, { resolveBattle: () => ({ outcome: 'win', seed: 1 }) })
    assert.deepEqual(
      result.battles.map((b) => b.id),
      ['battle:PR_15'],
    )
  })

  it('async observers that reject in any phase neither cancel the run nor go unhandled', async () => {
    const unhandled = []
    const onUnhandled = (e) => unhandled.push(e)
    process.on('unhandledRejection', onUnhandled)
    try {
      const result = await runSync({
        client: fakeClient([push(1)]),
        store: memoryStore(),
        username: USER,
        clock,
        onProgress: async () => {
          throw new Error('async observer broke')
        },
      })
      assert.equal(result.newActivities, 1)
      await new Promise((resolve) => setImmediate(resolve))
      assert.deepEqual(unhandled, [])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('an async done observer that rejects does not fail the run or go unhandled', async () => {
    const unhandled = []
    const onUnhandled = (e) => unhandled.push(e)
    process.on('unhandledRejection', onUnhandled)
    try {
      const result = await runSync({
        client: fakeClient([push(1)]),
        store: memoryStore(),
        username: USER,
        clock,
        onProgress: async (p) => {
          if (p.phase === 'done') throw new Error('async observer broke')
        },
      })
      assert.equal(result.newActivities, 1)
      await new Promise((resolve) => setImmediate(resolve))
      assert.deepEqual(unhandled, [])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('closing, reopening and closing an issue again earns XP once', async () => {
    const store = memoryStore()
    const first = await sync([issue('closed', 9, '2026-12-06T09:00:00Z')], store)
    const second = await sync(
      [issue('reopened', 9, '2026-12-06T10:00:00Z'), issue('closed', 9, '2026-12-06T11:00:00Z')],
      store,
    )
    assert.equal(first.awards.length, 1)
    assert.equal(second.newActivities, 1, 'the second closure is still recorded')
    assert.equal(second.awards.length, 0)
    const sameBatch = await sync(
      [issue('closed', 10, '2026-12-06T09:00:00Z'), issue('closed', 10, '2026-12-06T12:00:00Z')],
      memoryStore(),
    )
    assert.equal(sameBatch.awards.length, 1)
  })

  it('never corrects an award made under other rules', () => {
    const v2 = {
      ...defaultRules,
      award: (p, h) => {
        const a = defaultRules.award(p, h)
        return a && { ...a, meta: { ...a.meta, rulesVersion: 2 } }
      },
    }
    const old = planEntries(normalized([push(1, '2026-12-06T10:00:00Z', { id: 41 })]), []).entries.map((e, i) => ({
      seq: i + 1,
      ...e,
    }))
    const late = planEntries(normalized([push(1, '2026-12-05T10:00:00Z', { id: 42 })]), old, { rules: v2 })
    assert.equal(late.corrections.length, 0)
    const same = planEntries(normalized([push(1, '2026-12-05T10:00:00Z', { id: 42 })]), old)
    assert.equal(same.corrections.length, 1)
  })

  it('a clock that fails after the write does not fail the run', async () => {
    const store = memoryStore()
    let calls = 0
    const flaky = {
      now: () =>
        calls++
          ? (() => {
              throw new Error('clock broke')
            })()
          : new Date('2026-12-07T12:00:00Z'),
    }
    const result = await runSync({ client: fakeClient([push(1)]), store, username: USER, clock: flaky })
    assert.equal(result.finishedAt, result.startedAt)
    assert.equal(result.newActivities, 1)
  })

  it('leaves local state untouched on network errors, rate limits and cancel', async () => {
    const store = memoryStore()
    await sync([push(1)], store)
    const before = store.entries()

    const failing = {
      listEvents: async () => {
        throw new CommitQuestError('CQ_RATE_LIMIT', 'GitHub rate limit reached.')
      },
    }
    await assert.rejects(runSync({ client: failing, store, username: USER }), (e) => e.code === 'CQ_RATE_LIMIT')

    const controller = new AbortController()
    const slow = {
      listEvents: async () => {
        controller.abort()
        return { events: [push(4)], notModified: false }
      },
    }
    await assert.rejects(
      runSync({ client: slow, store, username: USER, signal: controller.signal }),
      (e) => e.code === 'CQ_CANCELLED' && e.exitCode === 130,
    )
    assert.deepEqual(store.entries(), before)
    assert.equal(store.transactions, 1, 'no write was attempted')
  })

  it('honours a cancel raised from the progress callback at the award phase', async () => {
    const store = memoryStore()
    await sync([push(1)], store)
    const before = store.entries()
    const controller = new AbortController()
    await assert.rejects(
      runSync({
        client: fakeClient([push(4)]),
        store,
        username: USER,
        signal: controller.signal,
        onProgress: (p) => p.phase === 'award' && controller.abort(),
      }),
      (e) => e.code === 'CQ_CANCELLED',
    )
    assert.deepEqual(store.entries(), before)
  })

  for (const phase of ['normalize', 'save']) {
    it(`honours a cancel raised at ${phase} when there is nothing to save`, async () => {
      const store = memoryStore()
      await sync([push(1)], store)
      const before = store.entries()
      const controller = new AbortController()
      await assert.rejects(
        runSync({
          client: fakeClient([push(1)], { notModified: true }),
          store,
          username: USER,
          signal: controller.signal,
          onProgress: (p) => p.phase === phase && controller.abort(),
        }),
        (e) => e.code === 'CQ_CANCELLED' && e.exitCode === 130,
      )
      assert.deepEqual(store.entries(), before)
    })
  }

  it('a callback that throws at save leaves nothing written', async () => {
    const store = memoryStore()
    await sync([push(1)], store)
    const before = store.entries()
    const cancel = (p) => {
      if (p.phase === 'save') throw new CommitQuestError('CQ_CANCELLED', 'Cancelled by the caller.')
    }
    await assert.rejects(
      runSync({ client: fakeClient([push(4)]), store, username: USER, onProgress: cancel }),
      (e) => e.code === 'CQ_CANCELLED',
    )
    assert.deepEqual(store.entries(), before)
  })

  it('a callback that throws at done does not fail a committed run', async () => {
    const store = memoryStore()
    const result = await runSync({
      client: fakeClient([push(2)]),
      store,
      username: USER,
      onProgress: (p) => {
        if (p.phase === 'done') throw new Error('observer broke')
      },
    })
    assert.equal(result.newActivities, 1)
    assert.equal(store.journal.filter((e) => e.type === 'activity').length, 1)
  })

  it('handles 304 Not Modified without writing', async () => {
    const store = memoryStore()
    const result = await runSync({ client: fakeClient([push(1)], { notModified: true }), store, username: USER })
    assert.equal(result.notModified, true)
    assert.equal(result.fetched.pages, 0)
    assert.equal(store.transactions, 0)
  })

  it('asks for at most 3 pages and bypasses the ETag on force', async () => {
    const client = fakeClient([])
    await runSync({ client, store: memoryStore(), username: USER, maxPages: 10, force: true, includePrivate: true })
    assert.deepEqual(client.calls[0], { username: USER, includePrivate: true, maxPages: 3, etag: '' })
  })

  it('planEntries is pure and skips what the journal already has', () => {
    const { activities } = normalizeEvents([push(2, '2026-12-06T09:00:00Z', { id: 1 })], {
      username: USER,
      timezone: 'UTC',
    })
    const first = planEntries(activities, [])
    const journal = first.entries.map((e, i) => ({ seq: i + 1, ...e }))
    const second = planEntries(activities, journal)
    assert.equal(second.entries.length, 0)
    assert.equal(second.duplicates, 1)
  })
})

describe('planEntries privacy', () => {
  it('neither plans nor resolves a private activity without the opt-in', () => {
    const [activity] = normalizeEvents([{ ...prMerged(18, '2026-12-06T10:00:00Z'), visibility: 'private' }], {
      username: USER,
    }).activities
    assert.ok(activity, 'normalize keeps it; the planner must still refuse it')
    let calls = 0
    const resolveBattle = () => {
      calls += 1
      return { outcome: 'win', seed: 1 }
    }
    const plan = planEntries([activity], [], { resolveBattle })
    // Only the mark that keeps a later public copy out: nothing from the activity itself.
    assert.deepEqual(plan.entries, [
      { type: 'private_mark', id: `private:${activity.id}`, payload: { activityId: activity.id } },
    ])
    assert.equal(calls, 0)
    const optedIn = planEntries([activity], [], { resolveBattle, includePrivate: true })
    assert.ok(optedIn.entries.some((e) => e.type === 'activity'))
    assert.equal(calls, 1)
  })
})

describe('private history in a public-only run', () => {
  it('keeps recorded merge details when a repeat is sparse', async () => {
    const store = memoryStore()
    const rich = ev(
      'PullRequestEvent',
      { action: 'closed', number: 21, nodeId: 'PR_21', title: 'PR 21', merged: true, additions: 1000 },
      '2026-12-06T10:00:00Z',
      { id: 201 },
    )
    await sync([rich], store)
    const resolveBattle = (a) => (a.payload.details.linesAdded == null ? null : { outcome: 'win', seed: 1 })
    const result = await sync([prMerged(21, '2026-12-06T10:00:00Z', { id: 201 })], store, { resolveBattle })
    assert.deepEqual(
      result.battles.map((b) => b.id),
      ['battle:PR_21'],
    )
  })

  it('keeps a node id learned from a private copy private', async () => {
    const store = memoryStore()
    const bare = ev(
      'PullRequestEvent',
      { action: 'closed', number: 22, title: 'PR 22', merged: true },
      '2026-12-06T10:00:00Z',
      { id: 202 },
    )
    await sync([bare], store)
    const privateCopy = { ...prMerged(22, '2026-12-06T10:00:00Z', { id: 202 }), visibility: 'private' }
    await sync([privateCopy], store, { includePrivate: true, resolveBattle: () => null })
    assert.ok(
      store.journal.some((e) => e.id === 'pr-id:act:rest:PullRequestEvent:202'),
      'the node id is kept',
    )
    assert.ok(
      store.journal.some((e) => e.id === 'private:act:rest:PullRequestEvent:202'),
      'and marked private',
    )
    let calls = 0
    const resolveBattle = () => {
      calls += 1
      return { outcome: 'win', seed: 1 }
    }
    const publicRun = await sync([], store, { resolveBattle })
    assert.equal(calls, 0)
    assert.equal(publicRun.battles.length, 0)
    const optedIn = await sync([], store, { resolveBattle, includePrivate: true })
    assert.equal(optedIn.battles.length, 1)
  })

  it('does not correct a private award in a run without the opt-in', async () => {
    const store = memoryStore()
    const privatePush = { ...push(5, '2026-12-06T10:00:00Z', { id: 203 }), visibility: 'private' }
    await sync([privatePush], store, { includePrivate: true })
    const earlier = push(1, '2026-12-05T10:00:00Z', { id: 204 })
    const corrections = () => store.journal.filter((e) => e.type === 'xp_correction').length
    await sync([earlier], store)
    assert.equal(corrections(), 0)
    await sync([push(1, '2026-12-05T11:00:00Z', { id: 205 })], store, { includePrivate: true })
    assert.equal(corrections(), 1, 'with the opt-in the private award is corrected as before')
  })

  it('catches up a skipped private correction on an opted-in run with nothing new', async () => {
    const store = memoryStore()
    await sync([{ ...push(5, '2026-12-06T10:00:00Z', { id: 207 }), visibility: 'private' }], store, {
      includePrivate: true,
    })
    const corrections = () => store.journal.filter((e) => e.type === 'xp_correction').length
    await sync([push(1, '2026-12-05T10:00:00Z', { id: 208 })], store)
    assert.equal(corrections(), 0, 'skipped without the opt-in')
    await runSync({
      client: fakeClient([], { notModified: true }),
      store,
      username: USER,
      clock,
      includePrivate: true,
    })
    assert.equal(corrections(), 1, 'a 304 with the opt-in still catches up')
  })

  it('labels a merge private for the resolver when its private copy is what allows it', async () => {
    const store = memoryStore()
    const bare = ev(
      'PullRequestEvent',
      { action: 'closed', number: 23, title: 'PR 23', merged: true },
      '2026-12-06T10:00:00Z',
      { id: 209 },
    )
    await sync([bare], store)
    const privateCopy = { ...prMerged(23, '2026-12-06T10:00:00Z', { id: 209 }), visibility: 'private' }
    await sync([privateCopy], store, { includePrivate: true, resolveBattle: () => null })
    const seen = []
    const resolveBattle = (a) => {
      seen.push(a.payload.repository.private)
      return { outcome: 'win', seed: 1 }
    }
    await sync([], store, { includePrivate: true, resolveBattle })
    assert.deepEqual(seen, [true], 'an opted-in retry from the saved identity keeps the private label')
  })

  it('remembers a private copy of a merge already known by node id', async () => {
    const store = memoryStore()
    await sync([prMerged(24, '2026-12-06T10:00:00Z', { id: 210 })], store)
    const privateCopy = { ...prMerged(24, '2026-12-06T10:00:00Z', { id: 210 }), visibility: 'private' }
    await sync([privateCopy], store, { includePrivate: true, resolveBattle: () => null })
    assert.deepEqual(
      store.journal.filter((e) => e.type === 'pr_identity' || e.type === 'private_mark').map((e) => e.id),
      ['private:act:rest:PullRequestEvent:210'],
    )
    let calls = 0
    const resolveBattle = () => {
      calls += 1
      return { outcome: 'win', seed: 1 }
    }
    await runSync({ client: fakeClient([], { notModified: true }), store, username: USER, clock, resolveBattle })
    assert.equal(calls, 0, 'a public-only 304 run does not settle it')
    const optedIn = await sync([], store, { includePrivate: true, resolveBattle })
    assert.equal(optedIn.battles.length, 1)
  })

  it('keeps a refused private copy refused on later runs, without storing its details', async () => {
    const store = memoryStore()
    await sync([prMerged(25, '2026-12-06T10:00:00Z', { id: 211 })], store)
    const privateCopy = { ...prMerged(25, '2026-12-06T10:00:00Z', { id: 211 }), visibility: 'private' }
    const activities = normalizeEvents([privateCopy], { username: USER }).activities
    const plan = planEntries(activities, store.entries(), { resolveBattle: () => ({ outcome: 'win', seed: 1 }) })
    assert.deepEqual(
      plan.entries.map((e) => [e.id, e.payload]),
      [['private:act:rest:PullRequestEvent:211', { activityId: 'act:rest:PullRequestEvent:211' }]],
      'only ids already known, nothing from the private copy',
    )
    assert.equal(plan.battles.length, 0)
  })

  it('does not correct a merge marked private in a public-only run', async () => {
    const store = memoryStore()
    await sync([prMerged(26, '2026-12-06T10:00:00Z', { id: 212 })], store)
    const privateCopy = { ...prMerged(26, '2026-12-06T10:00:00Z', { id: 212 }), visibility: 'private' }
    await sync([privateCopy], store, { includePrivate: true })
    const corrections = () => store.journal.filter((e) => e.type === 'xp_correction').length
    await sync([push(1, '2026-12-05T10:00:00Z', { id: 213 })], store)
    assert.equal(corrections(), 0, 'the marked-private merge is not re-awarded without the opt-in')
    await sync([], store, { includePrivate: true })
    assert.equal(corrections(), 1, 'with the opt-in it catches up')
  })

  it('does not count a refused private activity as a duplicate', async () => {
    const store = memoryStore()
    const privatePush = { ...push(1, '2026-12-06T10:00:00Z', { id: 206 }), visibility: 'private' }
    const result = await sync([privatePush], store)
    assert.equal(result.newActivities, 0)
    assert.equal(result.duplicatesSkipped, 0)
    assert.deepEqual(
      store.journal.map((e) => [e.type, e.payload]),
      [['private_mark', { activityId: 'act:rest:PushEvent:206' }]],
      'only the mark',
    )
  })
})

describe('privacy marks', () => {
  const bareMerge = (n, id, visibility = 'public') => ({
    ...ev('PullRequestEvent', { action: 'closed', number: n, title: `PR ${n}`, merged: true }, '2026-12-06T10:00:00Z', {
      id,
    }),
    visibility,
  })
  const corrections = (store) => store.journal.filter((e) => e.type === 'xp_correction').length

  it('keeps refusing a merge whose private copy had no node id', async () => {
    const store = memoryStore()
    await sync([bareMerge(31, 301)], store)
    await sync([bareMerge(31, 301, 'private')], store) // no opt-in, sparse private copy
    assert.ok(store.journal.some((e) => e.id === 'private:act:rest:PullRequestEvent:301'))
    await sync([push(1, '2026-12-05T10:00:00Z', { id: 302 })], store)
    assert.equal(corrections(store), 0, 'a public-only run does not correct the merge now known private')
  })

  it('stores no node id from a refused private copy, and a later public copy cannot unlock it', async () => {
    const store = memoryStore()
    await sync([bareMerge(32, 303)], store)
    const privateFull = { ...prMerged(32, '2026-12-06T10:00:00Z', { id: 303 }), visibility: 'private' }
    await sync([privateFull], store) // no opt-in
    assert.equal(store.journal.filter((e) => e.type === 'pr_identity').length, 0, 'the private node id is not kept')
    let calls = 0
    const resolveBattle = () => {
      calls += 1
      return { outcome: 'win', seed: 1 }
    }
    await sync([prMerged(32, '2026-12-06T10:00:00Z', { id: 303 })], store, { resolveBattle })
    assert.equal(calls, 0, 'a public-labeled copy does not undo the mark')
    assert.equal(store.journal.filter((e) => e.type === 'pr_identity').length, 0, 'nor from a public-labeled one')
    const optedIn = await sync([privateFull], store, { resolveBattle, includePrivate: true })
    assert.equal(optedIn.battles.length, 1, 'with the opt-in it settles')
  })

  it('marks a private copy of any recorded activity, not only merges', async () => {
    const store = memoryStore()
    await sync([push(5, '2026-12-06T10:00:00Z', { id: 304 })], store)
    await sync([{ ...push(5, '2026-12-06T10:00:00Z', { id: 304 }), visibility: 'private' }], store)
    assert.ok(store.journal.some((e) => e.id === 'private:act:rest:PushEvent:304'))
    await sync([push(1, '2026-12-05T10:00:00Z', { id: 305 })], store)
    assert.equal(corrections(store), 0)
  })
})

describe('copies of one event in a batch', () => {
  const bareMerge = (n, id, visibility = 'public') => ({
    ...ev('PullRequestEvent', { action: 'closed', number: n, title: `PR ${n}`, merged: true }, '2026-12-06T10:00:00Z', {
      id,
    }),
    visibility,
  })

  it('a private copy after a public one keeps a new activity out without the opt-in', async () => {
    const store = memoryStore()
    let calls = 0
    const resolveBattle = () => {
      calls += 1
      return { outcome: 'win', seed: 1 }
    }
    const publicCopy = prMerged(41, '2026-12-06T10:00:00Z', { id: 401 })
    const result = await sync([publicCopy, { ...publicCopy, visibility: 'private' }], store, { resolveBattle })
    assert.equal(result.newActivities, 0)
    assert.deepEqual(
      store.journal.map((e) => [e.type, e.payload]),
      [['private_mark', { activityId: 'act:rest:PullRequestEvent:401' }]],
      'nothing recorded or awarded, only the mark',
    )
    assert.equal(calls, 0)
  })

  it('a private copy after a public one marks a recorded activity private', async () => {
    const store = memoryStore()
    const publicCopy = prMerged(42, '2026-12-06T10:00:00Z', { id: 402 })
    await sync([publicCopy], store)
    await sync([publicCopy, { ...publicCopy, visibility: 'private' }], store)
    assert.ok(store.journal.some((e) => e.id === 'private:act:rest:PullRequestEvent:402'))
  })

  it('a sparse copy before an enriched one does not lose the node id', async () => {
    const store = memoryStore()
    await sync([bareMerge(43, 403)], store)
    const enriched = prMerged(43, '2026-12-06T10:00:00Z', { id: 403 })
    await sync([bareMerge(43, 403), enriched], store, { resolveBattle: () => null })
    assert.ok(
      store.journal.some((e) => e.id === 'pr-id:act:rest:PullRequestEvent:403'),
      'the node id is kept',
    )
    const later = await runSync({
      client: fakeClient([], { notModified: true }),
      store,
      username: USER,
      clock,
      resolveBattle: () => ({ outcome: 'win', seed: 1 }),
    })
    assert.deepEqual(
      later.battles.map((b) => b.id),
      ['battle:PR_43'],
    )
  })
})

describe('details kept for a pending battle', () => {
  const needsLines = (a) => (a.payload.details.linesAdded == null ? null : { outcome: 'win', seed: 1 })
  const merge = (n, id, fields) =>
    ev(
      'PullRequestEvent',
      { action: 'closed', number: n, title: `PR ${n}`, merged: true, ...fields },
      '2026-12-06T10:00:00Z',
      {
        id,
      },
    )
  const settleLater = (store) =>
    runSync({ client: fakeClient([], { notModified: true }), store, username: USER, clock, resolveBattle: needsLines })

  it('settles on a later 304 with the lines an enriched copy brought before a resolver was wired in', async () => {
    const store = memoryStore()
    await sync([merge(51, 501, {})], store)
    await sync([merge(51, 501, { nodeId: 'PR_51', additions: 1000 })], store)
    const later = await settleLater(store)
    assert.deepEqual(
      later.battles.map((b) => b.id),
      ['battle:PR_51'],
    )
  })

  it('keeps lines a copy adds to a merge whose node id was recorded, while its battle is pending', async () => {
    const store = memoryStore()
    await sync([merge(52, 502, { nodeId: 'PR_52' })], store)
    await sync([merge(52, 502, { nodeId: 'PR_52', additions: 1000 })], store, { resolveBattle: () => null })
    const later = await settleLater(store)
    assert.deepEqual(
      later.battles.map((b) => b.id),
      ['battle:PR_52'],
    )
  })

  it('writes nothing extra once the battle is settled, or when a copy adds nothing', async () => {
    const store = memoryStore()
    await sync([merge(53, 503, { nodeId: 'PR_53', additions: 10 })], store, { resolveBattle: needsLines })
    const size = store.journal.length
    await sync([merge(53, 503, { nodeId: 'PR_53', additions: 10, deletions: 4 })], store, { resolveBattle: needsLines })
    await sync([merge(53, 503, { nodeId: 'PR_53' })], store)
    assert.equal(store.journal.length, size)
  })
})

describe('privacy across runs for an event never recorded', () => {
  const resolver = () => {
    const r = () => {
      r.calls += 1
      return { outcome: 'win', seed: 1 }
    }
    r.calls = 0
    return r
  }

  it('refuses a later public copy of a private event a public-only run refused', async () => {
    const store = memoryStore()
    const publicCopy = prMerged(61, '2026-12-06T10:00:00Z', { id: 601 })
    await sync([{ ...publicCopy, visibility: 'private' }], store)
    const resolveBattle = resolver()
    const later = await sync([publicCopy], store, { resolveBattle })
    assert.equal(later.newActivities, 0)
    assert.equal(resolveBattle.calls, 0)
    assert.deepEqual(
      store.journal.map((e) => e.type),
      ['private_mark'],
      'no activity, award or battle',
    )
  })

  it('records it as private, not public, when a later run opts in', async () => {
    const store = memoryStore()
    const publicCopy = prMerged(62, '2026-12-06T10:00:00Z', { id: 602 })
    await sync([{ ...publicCopy, visibility: 'private' }], store)
    const resolveBattle = resolver()
    const optedIn = await sync([publicCopy], store, { resolveBattle, includePrivate: true })
    assert.equal(optedIn.newActivities, 1)
    const activity = store.journal.find((e) => e.type === 'activity')
    assert.equal(activity.payload.repository.private, true, 'the stricter label is kept')
    const after = await sync([], store, { resolveBattle: resolver() })
    assert.equal(after.battles.length, 0, 'and a public-only run leaves it alone')
  })

  it('writes the mark once', async () => {
    const store = memoryStore()
    const privateCopy = { ...prMerged(63, '2026-12-06T10:00:00Z', { id: 603 }), visibility: 'private' }
    await sync([privateCopy], store)
    await sync([privateCopy], store)
    assert.equal(store.journal.length, 1)
  })
})

describe('details learned after the node id', () => {
  const needsLines = (a) => (a.payload.details.linesAdded == null ? null : { outcome: 'win', seed: 1 })
  const merge = (n, id, fields) =>
    ev(
      'PullRequestEvent',
      { action: 'closed', number: n, title: `PR ${n}`, merged: true, ...fields },
      '2026-12-06T10:00:00Z',
      {
        id,
      },
    )

  it('keeps lines a copy brings after the node id was learned without them', async () => {
    const store = memoryStore()
    await sync([merge(71, 701, {})], store)
    await sync([merge(71, 701, { nodeId: 'PR_71' })], store)
    await sync([merge(71, 701, { nodeId: 'PR_71', additions: 1000 })], store)
    assert.ok(store.journal.some((e) => e.id === 'pr-id:act:rest:PullRequestEvent:701:details:linesAdded'))
    const later = await runSync({
      client: fakeClient([], { notModified: true }),
      store,
      username: USER,
      clock,
      resolveBattle: needsLines,
    })
    assert.deepEqual(
      later.battles.map((b) => b.id),
      ['battle:PR_71'],
    )
    await sync([merge(71, 701, { nodeId: 'PR_71', additions: 1000, deletions: 5 })], store, {
      resolveBattle: needsLines,
    })
    assert.ok(
      !store.journal.some((e) => e.id.includes(':details:linesRemoved')),
      'nothing more once the battle is settled',
    )
  })
})
