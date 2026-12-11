import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { addDays, dayNumber, trailingWindow } from '../../src/engine/domain/calendar.js'
import { baseStats, effectiveStats, statInputs } from '../../src/engine/domain/stats.js'
import { FALLBACK_CLASS, detectClass, scoreClasses } from '../../src/engine/domain/class-detection.js'
import { achievementList, evaluateAchievements } from '../../src/engine/domain/achievements.js'
import { planBackfill } from '../../src/engine/domain/backfill.js'

const load = (dir) => {
  const url = new URL(`../../data/${dir}/`, import.meta.url)
  return readdirSync(url).map((f) => ({
    id: f.replace(/\.json$/, ''),
    ...JSON.parse(readFileSync(new URL(f, url), 'utf8')),
  }))
}
const classes = load('classes')
const achievements = load('achievements')
const items = load('items')
const act = (kind, localDate, extra = {}) => ({ kind, localDate, repo: 'octo/app', ...extra })

describe('calendar', () => {
  it('does date arithmetic on local dates and rejects impossible ones', () => {
    assert.equal(addDays('2026-03-01', -1), '2026-02-28')
    assert.equal(addDays('2024-03-01', -1), '2024-02-29')
    assert.deepEqual(trailingWindow('2026-12-05', 30), { start: '2026-11-06', end: '2026-12-05' })
    assert.throws(() => dayNumber('2026-02-30'), RangeError)
  })
})

describe('stats', () => {
  it('uses the PRD formulas', () => {
    assert.deepEqual(baseStats({ commits: 0, reviews: 0, streakDays: 0, repos: 0 }), {
      str: 10,
      int: 10,
      dex: 10,
      con: 10,
    })
    // 10 + round(6 × log2(1 + 75/25)) = 10 + 12
    assert.deepEqual(baseStats({ commits: 75, reviews: 30, streakDays: 9, repos: 6 }), {
      str: 22,
      int: 22,
      dex: 22,
      con: 22,
    })
  })

  it('counts the trailing 30 local days of event detail only, and merged PRs once and not as commits', () => {
    const activities = [
      act('commit', '2026-11-05', { units: 50 }), // a day before the window
      act('commit', '2026-11-06', { units: 4 }),
      act('commit', '2026-12-05', { units: 1, repo: 'octo/lib' }),
      act('commit', '2026-12-01', { units: 99, coverage: 'aggregate' }),
      act('pr_reviewed', '2026-12-02'),
      act('pr_merged', '2026-12-03', { prNodeId: 'PR_1' }),
      act('pr_merged', '2026-12-03', { prNodeId: 'PR_1' }),
    ]
    const { inputs, window, mergedPrs } = statInputs(activities, { today: '2026-12-05', currentStreakDays: 4 })
    assert.deepEqual(window, { start: '2026-11-06', end: '2026-12-05', days: 30 })
    assert.deepEqual(inputs, { commits: 5, reviews: 1, streakDays: 4, repos: 2 })
    assert.equal(mergedPrs, 1)
  })

  it('adds +3 to the class primary stat, item and buff bonuses, clamps to 99 and explains each', () => {
    const s = effectiveStats({
      inputs: { commits: 0, reviews: 0, streakDays: 0, repos: 0 },
      classPrimary: 'int',
      items: [
        { itemId: 'parser-prism', stat_bonus: { int: 4 } },
        { itemId: 'huge', stat_bonus: { str: 200 } },
      ],
      buffs: [{ id: 'focus', stat: 'dex', bonus: 2 }],
    })
    assert.equal(s.int.value, 17)
    assert.deepEqual(s.int.bonuses, [
      { source: 'class', bonus: 3 },
      { source: 'item:parser-prism', bonus: 4 },
    ])
    assert.equal(s.str.value, 99)
    assert.equal(s.dex.value, 12)
    assert.equal(s.con.value, 10)
    assert.match(s.str.formula, /commits\/25/)
    assert.deepEqual(s.str.input, { name: 'commits', value: 0 })
  })
})

describe('class detection', () => {
  const today = '2026-12-05'

  it('a first detection stays provisional on repeated calls until its leader has led 14 days', () => {
    const touched = { '.tsx': 60, '.py': 25 }
    const first = detectClass({ classes, touched, today })
    const again = detectClass({ classes, touched, today, previous: first.state })
    assert.deepEqual([again.classId, again.provisional], ['frontend-knight', true])
    const later = detectClass({ classes, touched, today: addDays(today, 14), previous: again.state })
    assert.deepEqual(
      [later.classId, later.provisional, later.state.classId],
      ['frontend-knight', false, 'frontend-knight'],
    )
  })

  it('a no-evidence call does not store the fallback, so the next detection still waits 14 days', () => {
    const empty = detectClass({ classes, touched: {}, today })
    assert.equal(empty.state.classId, null)
    const next = detectClass({ classes, touched: { '.tsx': 5 }, today, previous: empty.state })
    assert.deepEqual([next.classId, next.provisional, next.state.classId], ['frontend-knight', true, null])
  })

  it('no evidence in the window gives the ranger even after another class, provisionally', () => {
    const r = detectClass({
      classes,
      touched: {},
      today,
      previous: { classId: 'backend-mage', leaderId: 'backend-mage', leaderSince: '2026-01-01' },
    })
    assert.deepEqual([r.classId, r.provisional, r.reason], [FALLBACK_CLASS, true, 'no-evidence'])
  })

  it('60% .tsx over the window gives Frontend Knight; no files give the ranger', () => {
    const r = detectClass({ classes, touched: { '.tsx': 60, '.py': 25, '.sql': 15 }, today })
    assert.equal(r.classId, 'frontend-knight')
    assert.equal(r.provisional, true, 'a first result firms up after 14 days')
    assert.equal(detectClass({ classes, touched: {}, today }).classId, FALLBACK_CLASS)
    assert.equal(detectClass({ classes, touched: { '.md': 40 }, today }).classId, FALLBACK_CLASS)
  })

  it('scores by file pattern, including file names', () => {
    assert.equal(scoreClasses(classes, { Dockerfile: 2, '.yml': 3 })['devops-paladin'], 5)
  })

  it('changes only on a 20% lead held for 14 days', () => {
    const start = { classId: 'backend-mage', leaderId: 'backend-mage', leaderSince: '2026-10-01' }
    const lead = { '.tsx': 130, '.py': 100 }
    const day0 = detectClass({ classes, touched: lead, today, previous: start })
    assert.deepEqual([day0.classId, day0.provisional, day0.reason], ['backend-mage', true, 'lead-too-recent'])
    const day13 = detectClass({ classes, touched: lead, today: addDays(today, 13), previous: day0.state })
    assert.equal(day13.classId, 'backend-mage')
    const day14 = detectClass({ classes, touched: lead, today: addDays(today, 14), previous: day13.state })
    assert.deepEqual([day14.classId, day14.provisional, day14.reason], ['frontend-knight', false, 'changed'])
  })

  it('a flip-flopping or small lead keeps the current class', () => {
    const start = { classId: 'backend-mage', leaderId: 'backend-mage', leaderSince: '2026-10-01' }
    const small = detectClass({
      classes,
      touched: { '.tsx': 110, '.py': 100 },
      today,
      previous: { ...start, leaderId: 'frontend-knight', leaderSince: '2026-01-01' },
    })
    assert.deepEqual([small.classId, small.reason], ['backend-mage', 'lead-too-small'])
    let state = start
    for (let d = 0; d < 20; d += 1) {
      const touched = d % 2 ? { '.tsx': 200, '.py': 100 } : { '.py': 200, '.tsx': 100 }
      const r = detectClass({ classes, touched, today: addDays(today, d), previous: state })
      assert.equal(r.classId, 'backend-mage', `day ${d}`)
      state = r.state
    }
  })

  it('aggregate-only history is provisional', () => {
    const r = detectClass({ classes, touched: {}, today, aggregateOnly: true })
    assert.deepEqual([r.classId, r.provisional, r.reason], [FALLBACK_CLASS, true, 'aggregate-only'])
  })
})

describe('achievements', () => {
  const counters = { commits: 12, prsMerged: 1, reviews: 1, issuesClosed: 0, longestStreakDays: 8, level: 3 }

  it('unlocks what the counters reach, with XP and item under stable ids', () => {
    const { entries, unlocked } = evaluateAchievements({ rulesVersion: 1, achievements, counters, unlocked: [], items })
    assert.deepEqual(unlocked, ['first-blood', 'first-review', 'merged-pr', 'ten-commits', 'week-of-code'])
    assert.deepEqual(
      entries.filter((e) => e.id.includes('week-of-code')).map((e) => [e.type, e.id]),
      [
        ['achievement_unlock', 'ach:week-of-code'],
        ['xp_award', 'award:ach:week-of-code'],
        ['item_grant', 'item:ach:week-of-code'],
      ],
    )
    assert.equal(entries.find((e) => e.id === 'item:ach:week-of-code').payload.itemId, 'lockfile-buckler')
  })

  it('a repeated sync unlocks nothing new', () => {
    const first = evaluateAchievements({ rulesVersion: 1, achievements, counters, unlocked: [], items })
    const second = evaluateAchievements({ rulesVersion: 1, achievements, counters, unlocked: first.unlocked, items })
    assert.deepEqual(second, { entries: [], unlocked: [] })
  })

  it('streak achievements use the longest streak and level ones the current level', () => {
    const r = evaluateAchievements({
      rulesVersion: 1,
      achievements,
      counters: { ...counters, longestStreakDays: 30, level: 5 },
      unlocked: [],
      items,
    })
    assert.ok(r.unlocked.includes('streak-master'))
    assert.ok(r.unlocked.includes('level-five'))
  })

  it('records the rules version on every award', () => {
    const { entries } = evaluateAchievements({ rulesVersion: 3, achievements, counters, unlocked: [], items })
    const awards = entries.filter((e) => e.type === 'xp_award')
    assert.ok(awards.length > 0)
    for (const e of awards) assert.equal(e.payload.rulesVersion, 3)
    assert.throws(() => evaluateAchievements({ achievements, counters, unlocked: [], items }), RangeError)
  })

  it('refuses an unlock whose item reward cannot be resolved, instead of dropping the item', () => {
    assert.throws(
      () => evaluateAchievements({ rulesVersion: 1, achievements, counters, unlocked: [], items: [] }),
      /week-of-code.*lockfile-buckler|unknown item/,
    )
  })

  it('masks hidden achievements until unlocked', () => {
    const secret = {
      id: 's',
      name: 'Secret',
      description: 'Hidden thing',
      hidden: true,
      trigger: { event: 'commit', count: 99 },
      xp_reward: 5,
    }
    const [locked] = achievementList([secret], counters, [])
    assert.deepEqual([locked.name, locked.description, locked.progress], ['???', '???', null])
    assert.equal(achievementList([secret], counters, ['s'])[0].name, 'Secret')
  })
})

describe('backfill', () => {
  const days = [
    { date: '2026-12-01', count: 30 },
    { date: '2026-12-02', count: 5 },
    { date: '2026-12-03', count: 0 },
    { date: '2026-12-04', count: 7 },
  ]

  it('never counts a date that event data covers, and caps each day at 20 legacy XP', () => {
    const { entries, coverage, estimatedDates } = planBackfill({ rulesVersion: 1, days, eventDates: ['2026-12-04'] })
    assert.deepEqual(
      entries.map((e) => [e.id, e.payload.awardedXp, e.payload.label]),
      [
        ['award:backfill:day:2026-12-01', 20, 'legacy'],
        ['award:backfill:day:2026-12-02', 5, 'legacy'],
      ],
    )
    assert.deepEqual(coverage, {
      '2026-12-01': 'aggregate',
      '2026-12-02': 'aggregate',
      '2026-12-03': 'aggregate',
      '2026-12-04': 'event',
    })
    assert.deepEqual(estimatedDates, ['2026-12-01', '2026-12-02'])
  })

  it('awards the window summary once, under one id', () => {
    const { entries } = planBackfill({
      rulesVersion: 1,
      days: [],
      eventDates: [],
      totals: { pullRequests: 2, reviews: 4, issues: 1 },
    })
    assert.deepEqual(entries, [
      {
        type: 'xp_award',
        id: 'award:backfill:summary',
        payload: {
          entryType: 'backfill',
          label: 'legacy',
          totals: { pullRequests: 2, reviews: 4, issues: 1 },
          baseXp: 55,
          multiplier: 1,
          awardedXp: 55,
          rulesVersion: 1,
        },
      },
    ])
  })

  it('is the same when run again, and refuses more than 365 days', () => {
    assert.deepEqual(
      planBackfill({ rulesVersion: 1, days, eventDates: [] }),
      planBackfill({ rulesVersion: 1, days: [...days].reverse(), eventDates: [] }),
    )
    const long = [
      { date: '2025-01-01', count: 1 },
      { date: '2026-01-01', count: 1 },
    ]
    assert.throws(() => planBackfill({ rulesVersion: 1, days: long, eventDates: [] }), RangeError)
    const year = [
      { date: '2025-01-02', count: 1 },
      { date: '2026-01-01', count: 1 },
    ]
    assert.equal(planBackfill({ rulesVersion: 1, days: year, eventDates: [] }).entries.length, 2)
  })
})
