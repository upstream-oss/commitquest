// @ts-check
/**
 * Turn GitHub REST events (the `RawEvent` shape from the GitHub adapter,
 * #41) into journal activity payloads (DATA_MODELS.md §3.3).
 *
 * Counted: pushes (commits), PR opened, PR merged, PR reviews, issues opened
 * and closed. Excluded, with a reason: bots, other people's events, empty or
 * tag pushes, merge commits, and every other event type.
 *
 * Merge commits: the Events API reports `distinct_size`, which leaves out
 * commits that already exist in the repository (the usual merge case). When
 * a push carries commit messages, "Merge …" commits are removed as well.
 */

/** @typedef {{ id: string, type: string, actor: string|null, repo: { name: string|null, id: number|null }, createdAt: string, visibility: 'public'|'private', payload: Record<string, any> }} RawEvent */

/**
 * @typedef {{
 *   id: string,
 *   payload: {
 *     source: 'rest-events', kind: string, occurredAt: string, localDate: string, timezone: string,
 *     repository: { nameWithOwner: string, private: boolean, language: null },
 *     actor: string, attribution: 'authored'|'reviewed', units: number,
 *     details: Record<string, any>, coverage: 'event'
 *   }
 * }} NormalizedActivity
 * @typedef {'bot'|'not-own'|'unsupported'|'empty-push'|'tag-push'|'merge-only'} ExclusionReason
 */

const BOT = /(\[bot\]|-bot|^dependabot|^renovate|^github-actions)$/i
const MERGE_MESSAGE = /^Merge (pull request|branch|remote-tracking branch) /

/** Stable activity id (DATA_MODELS.md §7). @param {RawEvent} e */
export const activityId = (e) => `act:rest:${e.type}:${e.id}`

/**
 * Local calendar date of an instant in an IANA timezone.
 * @param {string} iso @param {string} timezone
 */
export function localDate(iso, timezone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(iso))
  const get = (/** @type {string} */ t) => parts.find((p) => p.type === t)?.value
  return `${get('year')}-${get('month')}-${get('day')}`
}

/** @param {RawEvent} e */
function pushUnits(e) {
  const p = e.payload
  if (typeof p.ref === 'string' && !p.ref.startsWith('refs/heads/')) return { units: 0, reason: 'tag-push' }
  if (Array.isArray(p.commits)) {
    const counted = p.commits.filter((c) => c?.distinct !== false && !MERGE_MESSAGE.test(String(c?.message ?? '')))
    if (p.commits.length > 0 && counted.length === 0) return { units: 0, reason: 'merge-only' }
    return { units: counted.length, reason: 'empty-push' }
  }
  const units = Number.isInteger(p.distinctSize) ? p.distinctSize : Number(p.size) || 0
  // GitHub no longer sends commit counts with push events (only `before` and `head`). A push that reached a branch
  // had at least one commit, so an unknown count is one, never zero. An explicit 0 (size or distinct_size) stays empty.
  if (units === 0 && p.distinctSize == null && p.size == null && p.head) return { units: 1, reason: 'empty-push' }
  return { units, reason: 'empty-push' }
}

/**
 * @param {RawEvent} e
 * @param {{ username: string, timezone: string }} ctx
 * @returns {{ activity: NormalizedActivity } | { excluded: ExclusionReason }}
 */
export function normalizeEvent(e, { username, timezone }) {
  const actor = e.actor ?? ''
  if (BOT.test(actor)) return { excluded: 'bot' }
  if (actor.toLowerCase() !== username.toLowerCase()) return { excluded: 'not-own' }
  const p = e.payload ?? {}

  /** @type {string|null} */
  let kind = null
  let units = 1
  /** @type {'authored'|'reviewed'} */
  let attribution = 'authored'
  /** @type {Record<string, any>} */
  let details = {}

  switch (e.type) {
    case 'PushEvent': {
      const push = pushUnits(e)
      if (push.units <= 0) return { excluded: /** @type {ExclusionReason} */ (push.reason) }
      kind = 'commit'
      units = push.units
      details = { ref: p.ref ?? null, head: p.head ?? null }
      break
    }
    case 'PullRequestEvent':
      if (p.action === 'opened') kind = 'pr_opened'
      else if (p.action === 'closed' && p.merged) kind = 'pr_merged'
      details = {
        prNumber: p.number ?? null,
        prNodeId: p.nodeId ?? null,
        title: p.title ?? null,
        linesAdded: p.additions ?? null,
        linesRemoved: p.deletions ?? null,
        filesChanged: p.changedFiles ?? null,
        merged: Boolean(p.merged),
      }
      break
    case 'PullRequestReviewEvent':
      if ((p.action === 'created' || p.action === 'submitted') && p.state !== 'dismissed') kind = 'pr_reviewed'
      attribution = 'reviewed'
      details = { prNumber: p.prNumber ?? null, prNodeId: p.prNodeId ?? null, state: p.state ?? null }
      break
    case 'IssuesEvent':
      if (p.action === 'opened') kind = 'issue_opened'
      else if (p.action === 'closed') kind = 'issue_closed'
      details = { issueNumber: p.number ?? null, title: p.title ?? null }
      break
    default:
      break
  }
  if (!kind) return { excluded: 'unsupported' }

  return {
    activity: {
      id: activityId(e),
      payload: {
        source: 'rest-events',
        kind,
        occurredAt: new Date(e.createdAt).toISOString(),
        localDate: localDate(e.createdAt, timezone),
        timezone,
        repository: {
          nameWithOwner: e.repo?.name ?? 'unknown/unknown',
          private: e.visibility === 'private',
          language: null,
        },
        actor,
        attribution,
        units,
        details,
        coverage: 'event',
      },
    },
  }
}

/**
 * Normalize a batch: dedupe by id, then order by (occurredAt, id), so the
 * same events give the same result whatever order the API returned them in.
 * @param {RawEvent[]} events @param {{ username: string, timezone: string }} ctx
 */
export function normalizeEvents(events, ctx) {
  /** @type {Map<string, NormalizedActivity>} */
  const byId = new Map()
  /** @type {Record<string, number>} */
  const excluded = {}
  for (const e of events) {
    const result = normalizeEvent(e, ctx)
    if ('excluded' in result) excluded[result.excluded] = (excluded[result.excluded] ?? 0) + 1
    else {
      const seen = byId.get(result.activity.id)
      byId.set(result.activity.id, seen ? combineCopies(seen, result.activity) : result.activity)
    }
  }
  const activities = [...byId.values()].sort(compareActivities)
  return { activities, excluded }
}

/**
 * Two copies of the same event in one batch are combined, never one dropped: the result is private if either copy
 * is (privacy only tightens), and each detail comes from whichever copy has it, so a sparse copy can't hide a PR
 * node id the other carries. The planner decides what a private result may be used for.
 * @param {NormalizedActivity} first @param {NormalizedActivity} other @returns {NormalizedActivity}
 */
function combineCopies(first, other) {
  /** @type {Record<string, unknown>} */
  const details = { ...first.payload.details }
  for (const [key, value] of Object.entries(other.payload.details ?? {})) if (details[key] == null) details[key] = value
  const repository = first.payload.repository && {
    ...first.payload.repository,
    private: Boolean(first.payload.repository.private || other.payload.repository?.private),
  }
  return { ...first, payload: { ...first.payload, repository, details: /** @type {any} */ (details) } }
}

/** (occurredAt, id) ascending. @param {NormalizedActivity} a @param {NormalizedActivity} b */
export function compareActivities(a, b) {
  if (a.payload.occurredAt !== b.payload.occurredAt) return a.payload.occurredAt < b.payload.occurredAt ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}
