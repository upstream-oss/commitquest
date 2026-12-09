import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  MAX_LEVEL,
  xpForLevel,
  levelFromXp,
  xpProgress,
  levelUps,
  activeDates,
  streakAsOf,
  longestStreak,
  streakMultiplier,
  currentStreak,
  shiftDate,
  countedUnits,
  compareActivities,
  isBot,
  isMergeCommit,
  countMergeCommits,
  earnsCredit,
  isEligible,
  commitXp,
  itemXpBonus,
  awardActivities,
  battleXp,
  totalXp,
  RULES_VERSION,
} from '../../src/engine/domain/index.js'

let n = 0
const act = (kind, localDate, extra = {}) => ({
  id: extra.id ?? `act:${String(++n).padStart(4, '0')}`,
  kind,
  localDate,
  occurredAt: extra.occurredAt ?? `${localDate}T12:00:00.000Z`,
  units: extra.units ?? 1,
  ...(extra.mergeCommits === undefined ? {} : { mergeCommits: extra.mergeCommits }),
  actor: extra.actor ?? 'octo-dev',
  attribution: extra.attribution ?? (kind === 'pr_reviewed' ? 'reviewed' : 'authored'),
})
const days = (start, count) => Array.from({ length: count }, (_, i) => shiftDate(start, i))

describe('levels', () => {
  it('matches the canonical table at L1, L2, L3, L12 and L99', () => {
    assert.equal(xpForLevel(1), 0)
    assert.equal(xpForLevel(2), 100)
    assert.equal(xpForLevel(3), 283)
    assert.equal(xpForLevel(4), 520)
    assert.equal(xpForLevel(10), 2700)
    assert.equal(xpForLevel(12), 3648)
    assert.equal(xpForLevel(99), 97015)
  })

  it('finds the level at and around each boundary', () => {
    for (const level of [2, 3, 12, 50, 99]) {
      assert.equal(levelFromXp(xpForLevel(level)), level, `exactly L${level}`)
      assert.equal(levelFromXp(xpForLevel(level) - 1), level - 1, `just under L${level}`)
    }
    assert.equal(levelFromXp(0), 1)
    assert.equal(levelFromXp(99), 1)
  })

  it('caps at level 99 while XP keeps growing', () => {
    assert.equal(levelFromXp(10_000_000), MAX_LEVEL)
    assert.equal(xpForLevel(150), xpForLevel(99))
    const { level, xp } = xpProgress(xpForLevel(99) + 500)
    assert.equal(level, 99)
    assert.deepEqual(xp, {
      total: 97515,
      currentLevelXp: 97015,
      nextLevelXp: 97015,
      intoLevel: 500,
      span: 0,
      percent: 100,
    })
  })

  it('builds the progress block', () => {
    assert.deepEqual(xpProgress(150), {
      level: 2,
      xp: { total: 150, currentLevelXp: 100, nextLevelXp: 283, intoLevel: 50, span: 183, percent: 27 },
    })
  })

  it('reports a multi-level jump as one entry, not one per level', () => {
    assert.deepEqual(levelUps(0, 5000), [{ from: 1, to: levelFromXp(5000) }])
    assert.deepEqual(levelUps(97014, 97015), [{ from: 98, to: 99 }])
    assert.deepEqual(levelUps(100, 100), [])
  })

  it('reports level-ups', () => {
    assert.deepEqual(levelUps(90, 300), [{ from: 1, to: 3 }])
    assert.deepEqual(levelUps(300, 310), [])
  })

  it('treats the PRD table value 3,637 as level 11: the formula, not the typo, is the rule', () => {
    assert.equal(xpForLevel(12), 3648)
    assert.equal(levelFromXp(3637), 11)
  })

  it('rejects invalid input', () => {
    assert.throws(() => xpForLevel(0), RangeError)
    assert.throws(() => xpForLevel(2.5), RangeError)
    assert.throws(() => levelFromXp(-1), RangeError)
    assert.throws(() => levelFromXp(Number.NaN), RangeError)
  })
})

describe('streaks', () => {
  it('a 9-day streak gives 1.45x, day 1 gives 1.05x, day 20+ caps at 2.0x', () => {
    const dates = new Set(days('2026-12-01', 30))
    assert.equal(streakAsOf(dates, '2026-12-09'), 9)
    assert.equal(streakMultiplier(9), 1.45)
    assert.equal(streakMultiplier(1), 1.05)
    assert.equal(streakMultiplier(0), 1)
    assert.equal(streakMultiplier(20), 2)
    assert.equal(streakMultiplier(300), 2)
    assert.equal(streakMultiplier(30, 1.5), 1.5)
    assert.throws(() => streakMultiplier(-1), RangeError)
  })

  it('a missed day resets the streak', () => {
    const dates = new Set(['2026-12-01', '2026-12-02', '2026-12-04'])
    assert.equal(streakAsOf(dates, '2026-12-02'), 2)
    assert.equal(streakAsOf(dates, '2026-12-04'), 1)
    assert.equal(streakAsOf(dates, '2026-12-03'), 0)
    assert.equal(longestStreak(dates), 2)
  })

  it('crosses month and year boundaries', () => {
    const dates = new Set(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'])
    assert.equal(streakAsOf(dates, '2027-01-02'), 4)
    assert.equal(streakAsOf(new Set(['2028-02-28', '2028-02-29', '2028-03-01']), '2028-03-01'), 3, 'leap day')
  })

  it('the current streak survives until today has activity', () => {
    const dates = new Set(days('2026-12-01', 6))
    const yesterdayOnly = currentStreak(dates, '2026-12-07')
    assert.equal(yesterdayOnly.currentDays, 6)
    assert.equal(yesterdayOnly.activeToday, false)
    assert.equal(currentStreak(dates, '2026-12-08').currentDays, 0, 'two days without activity')
    dates.add('2026-12-07')
    const today = currentStreak(dates, '2026-12-07')
    assert.deepEqual(today, {
      currentDays: 7,
      longestDays: 7,
      multiplier: 1.35,
      lastActiveDate: '2026-12-07',
      activeToday: true,
      focused: true,
    })
    assert.deepEqual(currentStreak(new Set(), '2026-12-07').lastActiveDate, null)
  })

  it('counts qualifying activity only, or commits only when configured', () => {
    const activities = [act('commit', '2026-12-01'), act('pr_reviewed', '2026-12-02'), act('watch', '2026-12-03')]
    assert.deepEqual([...activeDates(activities)].sort(), ['2026-12-01', '2026-12-02'])
    assert.deepEqual([...activeDates(activities, { streakActivity: 'commits' })], ['2026-12-01'])
    assert.deepEqual([...activeDates([act('commit', '2026-12-05', { units: 0 })])], [])
  })

  it('validates dates', () => {
    assert.throws(() => shiftDate('12/07/2026', 1), RangeError)
  })

  it('rejects a day offset that is not a whole number', () => {
    for (const days of [1.5, Number.NaN, '1'])
      assert.throws(() => shiftDate('2026-12-01', /** @type {any} */ (days)), RangeError)
  })

  it('rejects a multiplier cap below 1, which would cut every award', () => {
    assert.throws(() => streakMultiplier(5, 0.5), RangeError)
    assert.throws(() => streakMultiplier(5, Number.NaN), RangeError)
    assert.equal(streakMultiplier(5, 1), 1, 'a cap of exactly 1 turns the bonus off')
    assert.throws(
      () => awardActivities([act('commit', '2026-12-01')], { gameplay: { maxStreakMultiplier: 0.5 } }),
      RangeError,
    )
  })

  it('rejects dates that do not exist instead of rolling them over', () => {
    for (const date of ['2026-02-31', '2026-13-01', '2026-00-10', '2027-02-29', '2026-04-31']) {
      assert.throws(() => shiftDate(date, 0), RangeError, date)
    }
    assert.equal(shiftDate('2028-02-29', 1), '2028-03-01', 'a real leap day is fine')
  })

  it('the longest streak ignores dates after today', () => {
    const dates = new Set(['2026-12-01', '2026-12-02', '2027-01-01', '2027-01-02', '2027-01-03'])
    const streak = currentStreak(dates, '2026-12-02')
    assert.equal(streak.longestDays, 2)
    assert.equal(streak.currentDays, 2)
    assert.equal(streak.lastActiveDate, '2026-12-02')
  })

  it('a push of only merge commits is not an active day', () => {
    const dates = activeDates([
      act('commit', '2026-12-01', { units: 3, mergeCommits: 3 }),
      act('commit', '2026-12-02', { units: 3, mergeCommits: 1 }),
    ])
    assert.deepEqual([...dates], ['2026-12-02'])
  })
})

describe('xp rules', () => {
  it('commit tiers: 10 for the first 20 a day, 1 for the next 20, then 0', () => {
    assert.equal(commitXp(0, 1), 10)
    assert.equal(commitXp(0, 20), 200)
    assert.equal(commitXp(0, 21), 201)
    assert.equal(commitXp(0, 40), 220)
    assert.equal(commitXp(0, 100), 220)
    assert.equal(commitXp(15, 10), 55)
    assert.equal(commitXp(38, 5), 2)
    assert.equal(commitXp(40, 3), 0)
    assert.equal(commitXp(0, 10, { commitDailySoftCap: 5, commitDailyHardCap: 8 }), 53)
    assert.throws(() => commitXp(-1, 1), RangeError)
    assert.throws(
      () => commitXp(0, 1, { commitDailySoftCap: 30, commitDailyHardCap: 10 }),
      RangeError,
      'soft above hard',
    )
    assert.throws(() => commitXp(0, 1, { commitDailySoftCap: -1 }), RangeError)
    assert.throws(
      () => commitXp(0, 1, { commitDailySoftCap: 0, commitDailyHardCap: -1 }),
      RangeError,
      'negative hard cap',
    )
    assert.throws(() => commitXp(0, 1, { commitDailySoftCap: 2.5, commitDailyHardCap: 10 }), RangeError)
    assert.equal(
      commitXp(0, 30, { commitDailySoftCap: 10, commitDailyHardCap: 10 }),
      100,
      'equal caps: no reduced tier',
    )
  })

  it('item bonus is additive and capped at +20%', () => {
    assert.equal(itemXpBonus(), 0)
    assert.equal(
      itemXpBonus([
        { type: 'xp_bonus', value: 0.05 },
        { type: 'stat', value: 3 },
        { type: 'xp_bonus', value: 0.1 },
      ]),
      0.15,
    )
    assert.equal(
      itemXpBonus([
        { type: 'xp_bonus', value: 0.15 },
        { type: 'xp_bonus', value: 0.15 },
      ]),
      0.2,
    )
    assert.equal(itemXpBonus([{ type: 'xp_bonus', value: -1 }]), 0)
  })

  it('excludes bots, merge commits and non-earning attribution', () => {
    assert.ok(isBot('dependabot[bot]'))
    assert.ok(isBot('renovate'))
    assert.ok(!isBot('octo-dev'))
    assert.ok(isMergeCommit('Merge pull request #12 from a/b'))
    assert.ok(!isMergeCommit('Fix merge sort'))
    assert.ok(!isEligible(act('commit', '2026-12-01', { actor: 'github-actions' })))
    assert.ok(!isEligible(act('issue_opened', '2026-12-01', { attribution: 'commented' })))
    assert.ok(!isEligible(act('commit', '2026-12-01', { units: 0 })))
    assert.ok(!isEligible(act('watch', '2026-12-01')))
    assert.ok(!isEligible(act('battle_win', '2026-12-01')), 'battle XP is not an activity award')
    assert.ok(isEligible(act('pr_reviewed', '2026-12-01')))
  })

  it('awards the PRD table with the streak as of each activity date', () => {
    const awards = awardActivities([
      act('pr_opened', '2026-12-01'),
      act('pr_merged', '2026-12-02'),
      act('pr_reviewed', '2026-12-03'),
      act('issue_opened', '2026-12-04'),
      act('issue_closed', '2026-12-05'),
      act('commit', '2026-12-05', { units: 2 }),
    ])
    assert.deepEqual(
      awards.map((a) => [a.kind, a.baseXp, a.multiplier, a.awardedXp]),
      [
        ['pr_opened', 15, 1.05, 16],
        ['pr_merged', 50, 1.1, 55],
        ['pr_reviewed', 15, 1.15, 17],
        ['issue_opened', 10, 1.2, 12],
        ['issue_closed', 10, 1.25, 13],
        ['commit', 20, 1.25, 25],
      ],
    )
    assert.equal(awards[0].meta.rulesVersion, RULES_VERSION)
    assert.equal(totalXp(awards), 138)
  })

  it('a 9-day streak awards 1.45x on day 9', () => {
    const activities = days('2026-12-01', 9).map((d) => act('pr_merged', d))
    const day9 = awardActivities(activities).at(-1)
    assert.equal(day9.meta.streakDays, 9)
    assert.equal(day9.multiplier, 1.45)
    assert.equal(day9.awardedXp, 73)
  })

  it('ignores an item bonus that is not a number', () => {
    assert.equal(
      itemXpBonus([
        { type: 'xp_bonus', value: /** @type {any} */ ('lots') },
        { type: 'xp_bonus', value: 0.1 },
      ]),
      0.1,
    )
    assert.equal(itemXpBonus([{ type: 'xp_bonus', value: Number.NaN }, { type: 'xp_bonus' }]), 0)
  })

  it('a late commit from earlier in the day is tiered after the ones already awarded', () => {
    const late = act('commit', '2026-12-01', { id: 'late', units: 20, occurredAt: '2026-12-01T18:00:00.000Z' })
    const early = act('commit', '2026-12-01', { id: 'early', units: 5, occurredAt: '2026-12-01T09:00:00.000Z' })
    assert.equal(awardActivities([late])[0].baseXp, 200)
    const [award] = awardActivities([early], { history: [late] })
    assert.equal(award.meta.commitIndex, 20, 'awards are immutable, so it follows the 20 already awarded')
    assert.equal(award.baseXp, 5, 'reduced tier')
  })

  it('rejects an activity without an id instead of silently merging it with others', () => {
    const { id: _id, ...noId } = act('pr_opened', '2026-12-01')
    assert.throws(() => awardActivities([noId, { ...noId, kind: 'pr_merged' }]), RangeError)
    assert.throws(() => awardActivities([{ ...noId, id: '' }]), RangeError)
  })

  it('reordered and duplicated events give identical awards in the same order', () => {
    const activities = [
      act('commit', '2026-12-01', { units: 15, occurredAt: '2026-12-01T09:00:00.000Z' }),
      act('commit', '2026-12-01', { units: 10, occurredAt: '2026-12-01T17:00:00.000Z' }),
      act('pr_merged', '2026-12-02'),
      act('pr_reviewed', '2026-12-03'),
      act('commit', '2026-12-03', { units: 30 }),
    ]
    const expected = awardActivities(activities)
    for (const shuffled of [
      [...activities].reverse(),
      [activities[2], activities[4], activities[0], activities[3], activities[1]],
    ]) {
      assert.deepEqual(awardActivities([...shuffled, ...shuffled]), expected)
    }
    assert.deepEqual(
      expected.map((a) => a.baseXp),
      [150, 55, 50, 15, 210],
    )
  })

  it('uses history for streaks and the daily cap, and never re-awards it', () => {
    const history = [act('commit', '2026-12-05', { units: 18 }), act('commit', '2026-12-06', { units: 1 })]
    const fresh = [act('commit', '2026-12-06', { units: 4 }), history[0]]
    const awards = awardActivities(fresh, { history })
    assert.equal(awards.length, 1, 'the history activity is not awarded again')
    assert.equal(awards[0].baseXp, 40, 'commits 2–5 of the day at full rate')
    assert.equal(awards[0].meta.commitIndex, 1)
    assert.equal(awards[0].multiplier, 1.1, 'yesterday from history extends the streak')
  })

  it('applies the item bonus and configured multiplier cap', () => {
    const activities = days('2026-12-01', 25).map((d) => act('pr_merged', d))
    const last = awardActivities(activities, {
      gameplay: { maxStreakMultiplier: 1.5 },
      itemEffects: [{ type: 'xp_bonus', value: 0.5 }],
    }).at(-1)
    assert.equal(last.multiplier, 1.5)
    assert.equal(last.itemXpBonus, 0.2)
    assert.equal(last.awardedXp, Math.round(50 * 1.5 * 1.2))
  })

  it('"Focused" adds no XP beyond the streak formula', () => {
    const awards = awardActivities(days('2026-12-01', 8).map((d) => act('pr_opened', d)))
    assert.deepEqual(
      awards.map((a) => a.awardedXp),
      [1.05, 1.1, 1.15, 1.2, 1.25, 1.3, 1.35, 1.4].map((m) => Math.round(15 * m)),
    )
  })

  it('battle XP: 10 for a win, nothing for a loss', () => {
    assert.equal(battleXp('win'), 10)
    assert.equal(battleXp('loss'), 0)
  })
})

describe('who earns credit', () => {
  it('recognises bot logins and ordinary ones', () => {
    for (const login of [
      'dependabot[bot]',
      'dependabot-preview[bot]',
      'renovate[bot]',
      'github-actions[bot]',
      'Rob-bot',
    ]) {
      assert.ok(isBot(login), login)
    }
    for (const login of ['octo-dev', 'robot', 'bot', 'dependabot-fan', '', null, undefined])
      assert.ok(!isBot(login), String(login))
  })

  it('bots earn no XP and make no active day', () => {
    const bot = act('commit', '2026-12-01', { actor: 'dependabot[bot]' })
    const human = act('commit', '2026-12-03')
    assert.deepEqual([...activeDates([bot, human])], ['2026-12-03'])
    assert.deepEqual(
      awardActivities([bot, human]).map((a) => a.activityId),
      [human.id],
    )
    assert.ok(!earnsCredit(bot) && earnsCredit(human))
  })

  it('co-authored, assigned and commented activity earns no XP but still keeps a streak day', () => {
    // DATA_MODELS: only authored/reviewed count for XP; a streak day needs only a qualifying activity.
    for (const attribution of ['coauthored', 'assigned', 'commented']) {
      const other = act('commit', '2026-12-01', { attribution })
      assert.ok(!earnsCredit(other), attribution)
      assert.deepEqual(awardActivities([other]), [], attribution)
      assert.deepEqual([...activeDates([other])], ['2026-12-01'], attribution)
    }
    const [award] = awardActivities([
      act('commit', '2026-12-01', { attribution: 'coauthored' }),
      act('pr_merged', '2026-12-02'),
    ])
    assert.equal(award.meta.streakDays, 2, 'the co-authored day extends the streak the PR benefits from')
  })

  it('a missing attribution counts as authored', () => {
    const { attribution: _omitted, ...noAttribution } = act('pr_opened', '2026-12-01')
    assert.ok(earnsCredit(noAttribution))
    assert.equal(awardActivities([noAttribution]).length, 1)
    assert.ok(!earnsCredit({ ...noAttribution, attribution: 'assigned' }))
  })

  it('the displayed streak and the award streak agree', () => {
    const activities = [
      act('commit', '2026-12-01'),
      act('commit', '2026-12-02', { actor: 'renovate[bot]' }),
      act('commit', '2026-12-03'),
    ]
    const award = awardActivities(activities).at(-1)
    assert.equal(award.meta.streakDays, 1, 'the bot day did not extend the streak')
    assert.equal(currentStreak(activeDates(activities), '2026-12-03').currentDays, 1)
  })
})

describe('backfilled days', () => {
  it('reconstruct a streak, so the next award gets the right multiplier', () => {
    const backfill = act('backfill_day', '2026-12-01', { units: 10 })
    const pr = act('pr_merged', '2026-12-02')
    assert.deepEqual([...activeDates([backfill, pr])], ['2026-12-01', '2026-12-02'])
    const [award] = awardActivities([backfill, pr])
    assert.equal(award.kind, 'pr_merged')
    assert.equal(award.meta.streakDays, 2)
    assert.equal(award.multiplier, 1.1)
    assert.equal(award.awardedXp, 55)
    assert.equal(currentStreak(activeDates([backfill, pr]), '2026-12-02').currentDays, 2)
  })

  it('earn no XP here (their legacy XP is #31), and an empty day is not active', () => {
    assert.deepEqual(awardActivities([act('backfill_day', '2026-12-01', { units: 10 })]), [])
    assert.deepEqual([...activeDates([act('backfill_day', '2026-12-01', { units: 0 })])], [])
  })

  it('are ignored in commits-only mode, since a contribution count includes more than commits', () => {
    const dates = activeDates([act('backfill_day', '2026-12-01', { units: 5 }), act('commit', '2026-12-02')], {
      streakActivity: 'commits',
    })
    assert.deepEqual([...dates], ['2026-12-02'])
  })

  it('bots still do not count', () => {
    assert.deepEqual([...activeDates([act('backfill_day', '2026-12-01', { units: 5, actor: 'renovate[bot]' })])], [])
  })
})

describe('daily commit cap', () => {
  it('still returns a zero-XP award once the cap is reached, so the journal shows why', () => {
    const singles = Array.from({ length: 41 }, (_, i) =>
      act('commit', '2026-12-01', {
        id: `k${String(i).padStart(2, '0')}`,
        occurredAt: `2026-12-01T10:${String(i).padStart(2, '0')}:00.000Z`,
      }),
    )
    const awards = awardActivities(singles)
    assert.equal(awards.length, 41)
    assert.deepEqual([awards[0].baseXp, awards[19].baseXp, awards[20].baseXp, awards[39].baseXp], [10, 10, 1, 1])
    assert.equal(awards[40].baseXp, 0)
    assert.equal(awards[40].awardedXp, 0)
  })
})

describe('merge commits', () => {
  it('recognises GitHub merge messages, including octopus merges and tags', () => {
    const merges = [
      'Merge pull request #4 from a/b',
      'Merge branch main into x',
      "Merge branches 'a' and 'b'",
      "Merge remote-tracking branch 'origin/main'",
      "Merge remote-tracking branches 'x' and 'y'",
      "Merge tag 'v1.0'",
    ]
    for (const message of merges) assert.ok(isMergeCommit(message), message)
    for (const message of ['Fix merge sort', 'Merged PR 123: fix', 'merge conflict notes', '', null]) {
      assert.ok(!isMergeCommit(message), String(message))
    }
  })

  it('counts merge commits from commit messages', () => {
    assert.equal(
      countMergeCommits(['Fix bug', 'Merge pull request #4 from a/b', 'Merge branch main into x', null, undefined]),
      2,
    )
    assert.equal(countMergeCommits([]), 0)
  })

  it('count nothing: a push of only merge commits earns no XP', () => {
    assert.deepEqual(awardActivities([act('commit', '2026-12-01', { units: 5, mergeCommits: 5 })]), [])
  })

  it('are taken out of a mixed push before the daily tiers apply', () => {
    const [award] = awardActivities([act('commit', '2026-12-01', { units: 5, mergeCommits: 2 })])
    assert.equal(award.baseXp, 30, '3 real commits at 10 XP')
    assert.equal(award.meta.commitIndex, 0)
  })

  it('do not use up the daily cap or extend a streak', () => {
    const history = [
      act('commit', '2026-12-05', { units: 20, mergeCommits: 20 }),
      act('commit', '2026-12-06', { units: 10, mergeCommits: 10 }),
    ]
    const [award] = awardActivities([act('commit', '2026-12-06', { units: 1 })], { history })
    assert.equal(award.baseXp, 10, 'still the first counted commit of the day')
    assert.equal(award.multiplier, 1.05, 'the merge-only days did not build a streak')
  })

  it('only apply to commits, and must be a count from 0 to units', () => {
    assert.equal(countedUnits({ kind: 'commit', units: 4, mergeCommits: 1 }), 3)
    assert.equal(countedUnits({ kind: 'pr_merged', units: 1, mergeCommits: 1 }), 1)
    assert.equal(countedUnits({ kind: 'commit' }), 1)
    for (const mergeCommits of [-1, 1.5, 6]) {
      assert.throws(() => countedUnits({ kind: 'commit', units: 5, mergeCommits }), RangeError, String(mergeCommits))
    }
    assert.throws(() => countedUnits({ kind: 'commit', units: -2 }), RangeError)
  })
})

describe('ordering', () => {
  it('compares timestamps as instants, so UTC offsets cannot change the order', () => {
    const utc = act('commit', '2026-12-01', { id: 'b', occurredAt: '2026-12-01T10:00:00.000Z' })
    const ist = act('commit', '2026-12-01', { id: 'a', occurredAt: '2026-12-01T15:30:00+05:30' }) // the same instant
    const earlier = act('commit', '2026-12-01', { id: 'c', occurredAt: '2026-12-01T09:00:00.000Z' })
    assert.deepEqual(
      [utc, ist].sort(compareActivities).map((a) => a.id),
      ['a', 'b'],
      'same instant: by id',
    )
    assert.deepEqual(
      [ist, earlier].sort(compareActivities).map((a) => a.id),
      ['c', 'a'],
      'earlier instant first',
    )
    const batch = [utc, ist, earlier]
    assert.deepEqual(awardActivities([...batch].reverse()), awardActivities(batch))
  })

  it('rejects a timestamp that is not valid', () => {
    const bad = act('commit', '2026-12-01', { occurredAt: 'yesterday' })
    assert.throws(() => compareActivities(bad, act('commit', '2026-12-01')), RangeError)
  })

  it('rejects a timestamp without a UTC offset, which would depend on the host time zone', () => {
    const naive = act('commit', '2026-12-01', { occurredAt: '2026-12-01T10:00:00' })
    assert.throws(() => compareActivities(naive, act('commit', '2026-12-01')), RangeError)
    assert.throws(() => awardActivities([naive]), RangeError, 'even a single activity is checked')
    for (const ok of [
      '2026-12-01T10:00:00Z',
      '2026-12-01T10:00:00.000Z',
      '2026-12-01T15:30:00+05:30',
      '2026-12-01T15:30:00+0530',
    ]) {
      assert.equal(awardActivities([act('commit', '2026-12-01', { occurredAt: ok })]).length, 1, ok)
    }
  })

  it('rejects timestamps that are not real calendar moments instead of rolling them over', () => {
    const impossible = [
      '2026-02-30T10:00:00Z', // Date.parse reads this as March 2
      '2026-02-29T10:00:00Z', // 2026 is not a leap year
      '2100-02-29T00:00:00Z', // century years are leap years only when divisible by 400
      '2026-04-31T10:00:00Z',
      '2026-13-01T10:00:00Z',
      '2026-00-10T10:00:00Z',
      '2026-12-00T10:00:00Z',
      '2026-12-32T10:00:00Z',
      '2026-12-01T24:00:00Z',
      '2026-12-01T10:60:00Z',
      '2026-12-01T10:00:60Z',
      '2026-12-01T10:00:00+24:00',
      '2026-12-01T10:00:00+05:60',
      '2026-12-01',
      '2026-12-01T10:00:00z',
      '12/01/2026 10:00:00Z',
      '',
    ]
    for (const occurredAt of impossible) {
      assert.throws(() => awardActivities([act('commit', '2026-12-01', { occurredAt })]), RangeError, occurredAt)
      assert.throws(
        () => compareActivities(act('commit', '2026-12-01', { occurredAt }), act('commit', '2026-12-01')),
        RangeError,
        occurredAt,
      )
    }
    for (const occurredAt of [undefined, null, 20261201, {}]) {
      // built directly: the act() helper would replace undefined and null with a valid default
      assert.throws(
        () => awardActivities([{ ...act('commit', '2026-12-01'), occurredAt }]),
        RangeError,
        String(occurredAt),
      )
    }
  })

  it('accepts real leap days and every valid offset form', () => {
    for (const occurredAt of [
      '2028-02-29T10:00:00Z',
      '2000-02-29T00:00:00Z',
      '2026-12-01T23:59:59Z',
      '2026-12-01T10:00Z',
      '2026-12-01T10:00:00.123456789Z',
      '2026-12-01T04:30:00-05:30',
      '2026-12-01T15:30:00+05:30',
    ]) {
      assert.equal(awardActivities([act('commit', '2026-12-01', { occurredAt })]).length, 1, occurredAt)
    }
  })

  it('reads every valid form as the same instant that Date.parse gives', () => {
    const a = (occurredAt) => act('commit', '2026-12-01', { id: 'a', occurredAt })
    const b = (occurredAt) => act('commit', '2026-12-01', { id: 'b', occurredAt })
    // Equal instants fall through to the id tie-break, so a-before-b in both directions means "same instant".
    const same = (x, y) => compareActivities(a(x), b(y)) === -1 && compareActivities(a(y), b(x)) === -1
    for (const text of [
      '2026-12-01T10:00:00Z',
      '2026-12-01T10:00:00.000Z',
      '2026-12-01T15:30:00+05:30',
      '2026-12-01T15:30:00+0530',
      '2026-12-01T04:30:00-05:30',
      '2026-12-01T10:00:00.5Z',
      '2028-02-29T23:59:59Z',
      '0001-01-01T00:00:00Z',
    ]) {
      assert.ok(same(text, new Date(Date.parse(text)).toISOString()), text)
    }
    assert.equal(
      compareActivities(a('2026-12-01T10:00:00.5Z'), b('2026-12-01T10:00:00Z')),
      1,
      'fractions order correctly',
    )
    assert.equal(compareActivities(a('2026-12-01T10:00:00.5Z'), b('2026-12-01T10:00:01Z')), -1)
  })
})

describe('purity', () => {
  it('domain code has no I/O, clock, randomness or module state', () => {
    const dir = fileURLToPath(new URL('../../src/engine/domain/', import.meta.url))
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.js'))) {
      const source = readFileSync(dir + file, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '') // code only
      assert.doesNotMatch(source, /Date\.now|new Date\(\)|Math\.random|process\.|from 'node:/, file)
      assert.doesNotMatch(source, /^let /m, `${file} has module-level mutable state`)
    }
  })
})
