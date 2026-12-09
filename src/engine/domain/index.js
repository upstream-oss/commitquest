// @ts-check
/**
 * Pure engine domain: levels, streaks and XP awards (#32).
 * No I/O, no `Date.now()`, no `Math.random()`, no hidden state.
 */
export { countedUnits, countMergeCommits, earnsCredit, isBot, isMergeCommit } from './activity.js'
export { MAX_LEVEL, xpForLevel, levelFromXp, xpProgress, levelUps } from './levels.js'
export { activeDates, streakAsOf, longestStreak, streakMultiplier, currentStreak, shiftDate } from './streak.js'
export {
  RULES_VERSION,
  BASE_XP,
  COMMIT_XP,
  MAX_ITEM_XP_BONUS,
  isEligible,
  commitXp,
  itemXpBonus,
  compareActivities,
  awardActivities,
  battleXp,
  totalXp,
} from './xp.js'
