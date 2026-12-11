// @ts-check
/** Incremental REST sync pipeline (#33). */
export { runSync, planEntries, MAX_EVENT_PAGES } from './pipeline.js'
export { normalizeEvent, normalizeEvents, activityId, localDate, compareActivities } from './normalize.js'
export { defaultRules, commitXp, streakDays, streakMultiplier, BASE_XP, RULES_VERSION } from './rules.js'
