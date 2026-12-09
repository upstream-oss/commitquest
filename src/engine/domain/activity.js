// @ts-check
/**
 * Commits that count toward XP and streaks. Pure.
 *
 * A push of `units` commits can include `mergeCommits` merge commits; those earn
 * nothing (PRD §9, anti-inflation). Callers that can see commit messages count
 * them with `isMergeCommit`; callers that can't leave `mergeCommits` out.
 */

/**
 * @param {{ kind: string, units?: number, mergeCommits?: number }} activity
 * @returns {number}
 */
export function countedUnits(activity) {
  const units = activity.units ?? 1
  const merges = activity.kind === 'commit' ? (activity.mergeCommits ?? 0) : 0
  if (!Number.isInteger(units) || units < 0) throw new RangeError(`units must be an integer >= 0, got ${units}`)
  if (!Number.isInteger(merges) || merges < 0 || merges > units) {
    throw new RangeError(`mergeCommits must be an integer from 0 to units (${units}), got ${merges}`)
  }
  return units - merges
}

const BOT = /(\[bot\]|-bot|^dependabot|^renovate|^github-actions)$/i
const MERGE_MESSAGE = /^Merge (pull request|branch(es)?|remote-tracking branch(es)?|tag) /
const EARNING_ATTRIBUTION = new Set(['authored', 'reviewed'])

/** @param {string|null|undefined} login */
export const isBot = (login) => typeof login === 'string' && BOT.test(login)

/** @param {string|null|undefined} message */
export const isMergeCommit = (message) => typeof message === 'string' && MERGE_MESSAGE.test(message)

/**
 * How many of a push's commit messages are merge commits: the value for an
 * activity's `mergeCommits`.
 * @param {(string|null|undefined)[]} messages
 */
export const countMergeCommits = (messages) => messages.filter(isMergeCommit).length

/**
 * Can this activity earn XP? Bots can't, and only `authored` and `reviewed` activity counts. An activity with no
 * `attribution` (missing or null) is treated as `authored`.
 * @param {{ actor?: string|null, attribution?: string }} activity
 */
export function earnsCredit(activity) {
  if (isBot(activity.actor)) return false
  return EARNING_ATTRIBUTION.has(activity.attribution ?? 'authored')
}
