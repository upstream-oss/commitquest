import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import {
  QuestClaimError,
  drawQuests,
  isoWeekKey,
  periodCounters,
  periodKey,
  periodRange,
  planQuestClaim,
  questBoard,
} from '../../src/engine/domain/quests.js'
import { fnv1a32, mulberry32 } from '../../src/engine/domain/random.js'

const questDir = new URL('../../data/quests/', import.meta.url)
const content = readdirSync(questDir).map((f) => ({
  id: f.replace(/\.json$/, ''),
  ...JSON.parse(readFileSync(new URL(f, questDir), 'utf8')),
}))

const quest = (id, period, counter, count = 1, xp = 10) => ({
  id,
  name: id,
  description: id,
  xp_reward: xp,
  period,
  goal: { counter, count },
})
const pool = [
  quest('d-commit', 'daily', 'commits'),
  quest('d-review', 'daily', 'reviews'),
  quest('d-issue', 'daily', 'issues_closed'),
  quest('w-merge', 'weekly', 'prs_merged', 2, 50),
  quest('w-days', 'weekly', 'consecutive_days', 3, 45),
  quest('w-repos', 'weekly', 'repos', 2, 40),
]
const act = (kind, localDate, extra = {}) => ({ kind, localDate, ...extra })

/** Local calendar date of an instant in an explicit IANA zone, as sync computes it. */
const localDateIn = (instant, timeZone) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(instant),
  )

describe('seeded randomness', () => {
  it('matches known vectors, so every machine draws the same', () => {
    assert.equal(fnv1a32(''), 0x811c9dc5)
    assert.equal(fnv1a32('a'), 0xe40c292c)
    assert.equal(fnv1a32('foobar'), 0xbf9cf968)
    const next = mulberry32(0)
    const draws = [next(), next(), next()].map((x) => Math.round(x * 1e9))
    const again = mulberry32(0)
    assert.deepEqual(
      [again(), again(), again()].map((x) => Math.round(x * 1e9)),
      draws,
    )
    for (const x of draws) assert.ok(x >= 0 && x < 1e9)
  })
})

describe('period keys', () => {
  it('uses ISO weeks, including the ones that cross a year', () => {
    assert.equal(isoWeekKey('2026-12-05'), '2026-W49')
    assert.equal(isoWeekKey('2026-01-01'), '2026-W01')
    assert.equal(isoWeekKey('2021-01-03'), '2020-W53')
    assert.equal(isoWeekKey('2024-12-30'), '2025-W01')
    assert.equal(isoWeekKey('2026-12-28'), '2026-W53')
  })

  it('daily keys are the local date, weekly ranges run Monday to Sunday', () => {
    assert.equal(periodKey('daily', '2026-12-05'), '2026-12-05')
    assert.deepEqual(periodRange('weekly', '2026-12-05'), { key: '2026-W49', start: '2026-11-30', end: '2026-12-06' })
    assert.deepEqual(periodRange('daily', '2026-12-05'), { key: '2026-12-05', start: '2026-12-05', end: '2026-12-05' })
  })

  it('rejects dates that are not real calendar dates', () => {
    for (const bad of ['2026-02-30', '2026-13-01', '05-12-2026', '']) {
      assert.throws(() => periodKey('daily', bad), RangeError, bad)
    }
    assert.throws(() => periodKey('monthly', '2026-12-05'), RangeError)
  })

  it('keys a late-evening activity by its local date in the configured zone (PRD appendix)', () => {
    const local = localDateIn('2026-12-04T23:30:00Z', 'Asia/Kolkata')
    assert.equal(local, '2026-12-05')
    assert.equal(periodKey('daily', local), '2026-12-05')
    assert.equal(localDateIn('2026-12-04T23:30:00Z', 'America/Los_Angeles'), '2026-12-04')
  })
})

describe('drawing quests', () => {
  it('is the same for the same period and only uses quests with a goal', () => {
    const extra = [...pool, { id: 'no-goal', name: 'x', description: 'x', period: 'daily' }]
    const a = drawQuests(extra, 'daily', '2026-12-05').map((q) => q.id)
    assert.deepEqual(
      drawQuests([...extra].reverse(), 'daily', '2026-12-05').map((q) => q.id),
      a,
      'input order',
    )
    assert.equal(a.length, 3)
    assert.ok(!a.includes('no-goal'))
  })

  it('draws three of a larger pool, and different periods can differ', () => {
    const big = Array.from({ length: 10 }, (_, i) => quest(`d${i}`, 'daily', 'commits'))
    const boards = new Set()
    for (let day = 1; day <= 20; day += 1) {
      const key = `2026-12-${String(day).padStart(2, '0')}`
      const ids = drawQuests(big, 'daily', key).map((q) => q.id)
      assert.equal(new Set(ids).size, 3)
      boards.add(ids.join(','))
    }
    assert.ok(boards.size > 1, 'the board rotates')
  })

  it('gives three daily and three weekly quests from the real content', () => {
    assert.equal(drawQuests(content, 'daily', '2026-12-05').length, 3)
    assert.equal(drawQuests(content, 'weekly', '2026-W49').length, 3)
  })
})

describe('progress', () => {
  it('counts only the period, with commit units, repos and the longest run of days', () => {
    const activities = [
      act('commit', '2026-11-29', { units: 9, repo: 'a' }), // the Sunday before the week
      act('commit', '2026-11-30', { units: 3, repo: 'a' }),
      act('pr_merged', '2026-12-01', { repo: 'b' }),
      act('pr_reviewed', '2026-12-02', { repo: 'b' }),
      act('issue_closed', '2026-12-04', { repo: 'c' }),
      act('release', '2026-12-04', { repo: 'd' }),
    ]
    const c = periodCounters(activities, periodRange('weekly', '2026-12-05'))
    assert.equal(c.commits, 3)
    assert.equal(c.prs_merged, 1)
    assert.equal(c.reviews, 1)
    assert.equal(c.issues_closed, 1)
    assert.equal(c.repos, 3, 'unknown kinds do not count')
    assert.equal(c.active_days, 4)
    assert.equal(c.consecutive_days, 3)
  })

  it('resets when the period ends', () => {
    const activities = [act('commit', '2026-12-05')]
    const today = questBoard({ quests: pool, activities, today: '2026-12-05' })
    const tomorrow = questBoard({ quests: pool, activities, today: '2026-12-06' })
    const find = (board, id) => board.daily.quests.find((q) => q.questId === id)
    assert.equal(find(today, 'd-commit').status, 'completed')
    assert.equal(find(tomorrow, 'd-commit').status, 'active')
    assert.equal(find(tomorrow, 'd-commit').progress, 0)
  })
})

describe('shipped weekly quests', () => {
  const status = (activities, questId) =>
    questBoard({ quests: content, activities, today: '2026-12-05' }).weekly.quests.find((q) => q.questId === questId)
      ?.status

  it('Merge the Path needs three merges, as PRD section 15 says', () => {
    const merges = (n) => Array.from({ length: n }, (_, i) => act('pr_merged', `2026-12-0${i + 1}`))
    assert.equal(status(merges(2), 'merge-the-path'), 'active')
    assert.equal(status(merges(3), 'merge-the-path'), 'completed')
  })

  it('Keep the Streak counts any qualifying activity, as its description says', () => {
    const reviews = ['2026-12-01', '2026-12-02', '2026-12-03'].map((d) => act('pr_reviewed', d))
    assert.equal(status(reviews, 'keep-the-streak'), 'completed')
    assert.match(content.find((q) => q.id === 'keep-the-streak').description, /review/)
  })
})

describe('claiming', () => {
  const activities = [act('commit', '2026-12-05'), act('pr_merged', '2026-12-01'), act('pr_merged', '2026-12-02')]
  const claim = (claims = [], questId = 'd-commit') =>
    planQuestClaim({ quests: pool, activities, today: '2026-12-05', claims, questId, rulesVersion: 1 })

  it('plans the claim and its XP under stable ids', () => {
    const { entries } = claim()
    assert.deepEqual(entries, [
      {
        type: 'quest_claim',
        id: 'quest:d-commit:2026-12-05',
        payload: { questId: 'd-commit', periodKey: '2026-12-05' },
      },
      {
        type: 'xp_award',
        id: 'award:quest:d-commit:2026-12-05',
        payload: {
          entryType: 'quest',
          questId: 'd-commit',
          periodKey: '2026-12-05',
          baseXp: 10,
          multiplier: 1,
          awardedXp: 10,
          rulesVersion: 1,
        },
      },
    ])
    assert.equal(claim([], 'w-merge').entries[0].id, 'quest:w-merge:2026-W49')
  })

  it('requires the rules version the award records', () => {
    assert.throws(
      () => planQuestClaim({ quests: pool, activities, today: '2026-12-05', questId: 'd-commit' }),
      RangeError,
    )
  })

  it('refuses a second claim and grants nothing', () => {
    const claims = [{ questId: 'd-commit', periodKey: '2026-12-05' }]
    assert.throws(
      () => claim(claims),
      (e) => e instanceof QuestClaimError && e.reason === 'already-claimed',
    )
    const board = questBoard({ quests: pool, activities, today: '2026-12-05', claims })
    assert.equal(board.daily.quests.find((q) => q.questId === 'd-commit').status, 'claimed')
  })

  it('a claim from an earlier period does not block this one', () => {
    const { entries } = claim([{ questId: 'd-commit', periodKey: '2026-12-04' }])
    assert.equal(entries[0].id, 'quest:d-commit:2026-12-05')
  })

  it('refuses incomplete quests and quests not on the board', () => {
    assert.throws(
      () => claim([], 'd-review'),
      (e) => e.reason === 'not-complete' && e.details.target === 1,
    )
    assert.throws(
      () => claim([], 'nope'),
      (e) => e.reason === 'not-on-board',
    )
  })

  it('is pure: the same input gives the same plan', () => {
    assert.deepEqual(claim(), claim())
  })
})
