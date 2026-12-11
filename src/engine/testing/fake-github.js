// @ts-check
/**
 * In-memory GithubClient for tests (MODULE_CONTRACTS §6.1). Serves fixtures,
 * simulates ETags (a repeat call with the returned etag is notModified), and
 * can be told to fail with any CommitQuestError.
 */
/**
 * @param {{
 *   viewer?: { login: string, id: number, name: string | null, scopes?: string[] },
 *   events?: import('../ingest/github/client.js').RawEvent[],
 *   repos?: import('../ingest/github/client.js').RepoInfo[],
 *   contributions?: import('../ingest/github/client.js').ContributionWindow,
 *   rateLimit?: import('../ingest/github/client.js').RateLimitInfo,
 *   fail?: Partial<Record<'getViewer'|'listEvents'|'listUserRepos'|'fetchContributions'|'rateLimit', import('../../shared/errors.js').CommitQuestError>>,
 * }} [fixtures]
 */
export function createFakeGithub(fixtures = {}) {
  const {
    viewer = { login: 'octo', id: 1, name: 'Octo Cat', scopes: ['read:user'] },
    events = [],
    repos = [],
    contributions = {
      includesPrivate: false,
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-12-31T00:00:00.000Z',
      total: 0,
      days: [],
      totals: { commits: 0, pullRequests: 0, reviews: 0, issues: 0, restricted: 0 },
    },
    rateLimit = { limit: 5000, remaining: 5000, resetAt: null, resource: 'core' },
    fail = {},
  } = fixtures
  // One ETag per visibility selection, as on GitHub: a public response's ETag says nothing about a private-inclusive one.
  const etagFor = (/** @type {boolean} */ withPrivate) =>
    `W/"fake-${withPrivate ? 'all' : 'public'}-${withPrivate ? events.length : events.filter((e) => e.visibility === 'public').length}"`
  const calls = /** @type {{ method: string, input?: unknown }[]} */ ([])
  /** @param {keyof typeof fail} method @param {unknown} [input] */
  const enter = (method, input) => {
    calls.push({ method, input })
    if (fail[method]) throw fail[method]
  }
  return {
    calls,
    getViewer: async () => (enter('getViewer'), { ...viewer }),
    /** @param {{ username: string, etag?: string, includePrivate?: boolean }} input */
    listEvents: async (input) => {
      enter('listEvents', input)
      const includePrivate = Boolean(input.includePrivate)
      const etag = etagFor(includePrivate)
      if (input.etag === etag) return { events: [], etag, notModified: true, includesPrivate: includePrivate }
      const visible = includePrivate ? events : events.filter((e) => e.visibility === 'public')
      return { events: visible.map((e) => ({ ...e })), etag, notModified: false, includesPrivate: includePrivate }
    },
    /** @param {{ username: string, includePrivate?: boolean }} input */
    listUserRepos: async (input) => {
      enter('listUserRepos', input)
      return (input.includePrivate ? repos : repos.filter((r) => !r.private)).map((r) => ({ ...r }))
    },
    /** @param {{ username: string, from: string, to: string, includePrivate?: boolean }} input */
    fetchContributions: async (input) => {
      enter('fetchContributions', input)
      const copy = structuredClone(contributions)
      if (input.includePrivate) return { ...copy, includesPrivate: true }
      // Like the real client: public counts only, and no calendar.
      return { ...copy, includesPrivate: false, days: [], totals: { ...copy.totals, restricted: 0 } }
    },
    rateLimit: async () => (enter('rateLimit'), { ...rateLimit }),
  }
}
