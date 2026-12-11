// @ts-check
/**
 * Achievements (PRD sections 8.9 and 9.9, ADR-0001 D12). Pure.
 *
 * - Triggers count over all time: commits, merged PRs, reviews, closed issues,
 *   the longest streak and the current level.
 * - Evaluated after each sync (and after claims and equips). Each unlock is
 *   planned under stable ids (`ach:<id>`, `award:ach:<id>`, `item:ach:<id>`),
 *   and already-unlocked achievements plan nothing, so a repeated sync adds
 *   nothing.
 * - Hidden achievements show as "???" until unlocked.
 * - Each XP award records the `rulesVersion` that produced it (pass the engine's RULES_VERSION).
 * - An item reward that names no known item is a content error: the unlock is refused rather than planned
 *   without its reward, because a later sync would never grant it.
 */

/**
 * @typedef {{ id: string, name: string, description: string, hidden?: boolean,
 *   trigger: { event: 'commit'|'pr_merged'|'pr_reviewed'|'issue_closed'|'streak_days'|'level_reached', count: number },
 *   xp_reward: number, item_reward?: string }} Achievement
 * @typedef {{ commits: number, prsMerged: number, reviews: number, issuesClosed: number, longestStreakDays: number,
 *   level: number }} AchievementCounters
 */

/** @type {Record<Achievement['trigger']['event'], keyof AchievementCounters>} */
const COUNTER_FOR = {
  commit: 'commits',
  pr_merged: 'prsMerged',
  pr_reviewed: 'reviews',
  issue_closed: 'issuesClosed',
  streak_days: 'longestStreakDays',
  level_reached: 'level',
}

/** @param {Achievement} a @param {AchievementCounters} counters */
export function achievementProgress(a, counters) {
  const counter = COUNTER_FOR[a.trigger.event]
  const value = counter ? (counters[counter] ?? 0) : 0
  return { counter, value: Math.min(value, a.trigger.count), target: a.trigger.count, done: value >= a.trigger.count }
}

/**
 * Plan the unlocks that the counters now reach.
 * @param {{ achievements: readonly Achievement[], counters: AchievementCounters, unlocked: Iterable<string>,
 *   items: readonly { id: string, name: string }[], rulesVersion: number }} input
 */
export function evaluateAchievements({ achievements, counters, unlocked, items, rulesVersion }) {
  if (!Number.isInteger(rulesVersion) || rulesVersion < 1)
    throw new RangeError('rulesVersion must be a positive integer')
  const have = new Set(unlocked)
  /** @type {{ type: string, id: string, payload: Record<string, unknown> }[]} */
  const entries = []
  const newlyUnlocked = []
  for (const a of [...achievements].sort((x, y) => (x.id < y.id ? -1 : 1))) {
    if (have.has(a.id) || !achievementProgress(a, counters).done) continue
    // Content may still name the item instead of giving its id.
    const item = a.item_reward
      ? (items.find((i) => i.id === a.item_reward) ?? items.find((i) => i.name === a.item_reward))
      : null
    if (a.item_reward && !item) {
      throw new RangeError(`achievement "${a.id}" rewards unknown item "${a.item_reward}"`)
    }
    newlyUnlocked.push(a.id)
    entries.push({ type: 'achievement_unlock', id: `ach:${a.id}`, payload: { achievementId: a.id } })
    if (a.xp_reward > 0) {
      entries.push({
        type: 'xp_award',
        id: `award:ach:${a.id}`,
        payload: {
          entryType: 'achievement',
          achievementId: a.id,
          baseXp: a.xp_reward,
          multiplier: 1,
          awardedXp: a.xp_reward,
          rulesVersion,
        },
      })
    }
    if (item) {
      entries.push({
        type: 'item_grant',
        id: `item:ach:${a.id}`,
        payload: { itemId: item.id, quantity: 1, source: `ach:${a.id}` },
      })
    }
  }
  return { entries, unlocked: newlyUnlocked }
}

/**
 * The achievement list, with hidden locked ones masked.
 * @param {readonly Achievement[]} achievements @param {AchievementCounters} counters @param {Iterable<string>} unlocked
 */
export function achievementList(achievements, counters, unlocked) {
  const have = new Set(unlocked)
  return achievements.map((a) => {
    const done = have.has(a.id)
    const masked = Boolean(a.hidden) && !done
    const progress = achievementProgress(a, counters)
    return {
      id: a.id,
      name: masked ? '???' : a.name,
      description: masked ? '???' : a.description,
      unlocked: done,
      progress: masked ? null : { value: progress.value, target: progress.target },
      xpReward: masked ? null : a.xp_reward,
    }
  })
}
