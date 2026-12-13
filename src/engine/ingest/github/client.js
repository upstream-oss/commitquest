// @ts-check
/**
 * GitHub adapter (MODULE_CONTRACTS §6.1, ADR-004). The only module that talks
 * to GitHub; engine domain code receives plain objects and never imports
 * Octokit. Every method maps failures to CommitQuestError via mapGithubError.
 */
import { Octokit } from '@octokit/rest'
import { retry } from '@octokit/plugin-retry'
import { throttling } from '@octokit/plugin-throttling'
import { CommitQuestError } from '../../../shared/errors.js'
import { createMemoryEtagStore } from './etag-store.js'
import { mapGithubError } from './errors.js'

const GitHub = Octokit.plugin(throttling, retry)
const API_VERSION = '2022-11-28'
const USERNAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const MAX_WINDOW_DAYS = 366
const SILENT = { debug() {}, info() {}, warn() {}, error() {} }

/** @typedef {{ id: string, type: string, actor: string | null, repo: { name: string | null, id: number | null }, createdAt: string, visibility: 'public'|'private', payload: Record<string, unknown> }} RawEvent */
/** @typedef {{ nameWithOwner: string, private: boolean, visibility: 'public'|'private', language: string | null, fork: boolean, archived: boolean, pushedAt: string | null }} RepoInfo */
/**
 * `includesPrivate` says whether private contributions are counted. When it is false, `totals` count public
 * repositories only (the first 100 per kind) and `days` is empty: GitHub's calendar has no public-only form.
 * @typedef {{ from: string, to: string, includesPrivate: boolean, total: number, days: { date: string, count: number }[], totals: { commits: number, pullRequests: number, reviews: number, issues: number, restricted: number } }} ContributionWindow
 */
/** @typedef {{ limit: number, remaining: number, resetAt: string | null, resource: string, graphql?: { limit: number, remaining: number, resetAt: string | null } }} RateLimitInfo */

// The calendar and the aggregate totals mix in private work for a token that can see it, so they are only
// asked for on opt-in. Without it the per-repository counts are used, and private repositories are skipped.
const CONTRIBUTIONS_QUERY = `query($login: String!, $from: DateTime!, $to: DateTime!, $withPrivate: Boolean!) {
  user(login: $login) {
    contributionsCollection(from: $from, to: $to) {
      totalCommitContributions @include(if: $withPrivate)
      totalPullRequestContributions @include(if: $withPrivate)
      totalPullRequestReviewContributions @include(if: $withPrivate)
      totalIssueContributions @include(if: $withPrivate)
      restrictedContributionsCount @include(if: $withPrivate)
      contributionCalendar @include(if: $withPrivate) { totalContributions weeks { contributionDays { date contributionCount } } }
      commitContributionsByRepository(maxRepositories: 100) @skip(if: $withPrivate) { repository { isPrivate } contributions { totalCount } }
      pullRequestContributionsByRepository(maxRepositories: 100) @skip(if: $withPrivate) { repository { isPrivate } contributions { totalCount } }
      pullRequestReviewContributionsByRepository(maxRepositories: 100) @skip(if: $withPrivate) { repository { isPrivate } contributions { totalCount } }
      issueContributionsByRepository(maxRepositories: 100) @skip(if: $withPrivate) { repository { isPrivate } contributions { totalCount } }
    }
  }
}`

/** Sum the contribution counts of public repositories only. @param {any[] | undefined} rows */
const publicCount = (rows) =>
  (rows ?? []).reduce((sum, r) => (r?.repository?.isPrivate ? sum : sum + (r?.contributions?.totalCount ?? 0)), 0)

const MAX_PUSH_LOOKUPS = 60
const PUSH_LOOKUP_BATCH = 6

/**
 * @param {{
 *   token?: import('./secret.js').Secret | null,
 *   fetch?: typeof globalThis.fetch,
 *   etags?: import('./etag-store.js').EtagStore,
 *   timeoutMs?: number,
 *   retries?: number,
 *   retryAfterBaseValue?: number,
 *   maxRateLimitWaitSec?: number,
 *   baseUrl?: string,
 *   includePrivate?: boolean,
 *   now?: () => number,
 * }} [o]
 */
export function createGithubClient({
  token = null,
  fetch: fetchImpl = globalThis.fetch,
  etags = createMemoryEtagStore(),
  timeoutMs = 15_000,
  retries = 2,
  retryAfterBaseValue = 1000,
  maxRateLimitWaitSec = 60,
  baseUrl,
  includePrivate: defaultPrivate = false,
  now = Date.now,
} = {}) {
  // The token goes out on every request, so it only goes to an https API.
  if (baseUrl !== undefined) {
    let protocol = ''
    try {
      protocol = new URL(baseUrl).protocol
    } catch {
      /* reported below */
    }
    if (protocol !== 'https:') {
      throw new CommitQuestError('CQ_USAGE', 'The GitHub API URL must be a valid https:// URL.', {
        hint: 'Use https, so the token is never sent unencrypted.',
      })
    }
  }
  const secrets = token ? [token.reveal()] : []

  /** @type {typeof globalThis.fetch} */
  const timedFetch = async (url, init = {}) => {
    const timeout = AbortSignal.timeout(timeoutMs)
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
    // AbortSignal.timeout's timer is unref'd, and on Node 22 an await on a fetch that only that timer can end lets
    // the event loop exit ("Promise resolution is still pending"). A ref'd timer holds the loop open meanwhile.
    const keepAlive = setTimeout(() => {}, timeoutMs + 50)
    try {
      return await fetchImpl(url, { ...init, signal })
    } finally {
      clearTimeout(keepAlive)
    }
  }

  /** Wait out a short rate limit once; longer ones fail fast as CQ_RATE_LIMIT. */
  const onLimit = (/** @type {number} */ retryAfter, _options, _octokit, /** @type {number} */ retryCount) =>
    retryCount < 1 && retryAfter <= maxRateLimitWaitSec

  const octokit = new GitHub({
    auth: token ? token.reveal() : undefined,
    userAgent: 'commitquest',
    ...(baseUrl ? { baseUrl } : {}),
    request: { fetch: timedFetch },
    retry: { retries, retryAfterBaseValue },
    throttle: { onRateLimit: onLimit, onSecondaryRateLimit: onLimit },
    log: SILENT,
  })
  // Pin the REST API version on every request (Octokit has no constructor option for it).
  octokit.hook.before('request', (options) => {
    options.headers['x-github-api-version'] = API_VERSION
  })

  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  const guard = async (fn) => {
    try {
      return await fn()
    } catch (e) {
      throw mapGithubError(e, { secrets, now })
    }
  }

  /** @param {string} what */
  const needToken = (what) => {
    if (!token) {
      throw new CommitQuestError('CQ_AUTH_MISSING', `${what} needs a GitHub token.`, {
        hint: 'Set GITHUB_TOKEN, or run `gh auth login`.',
      })
    }
  }

  /** @param {string} username */
  const checkUsername = (username) => {
    if (typeof username !== 'string' || !USERNAME_RE.test(username)) {
      throw new CommitQuestError('CQ_USAGE', `"${String(username)}" is not a valid GitHub username.`)
    }
  }

  /**
   * GitHub's events API stopped sending commit counts and messages with push events (only `before` and `head`),
   * so a push would count as no commits. The range is looked up instead; a push whose lookup fails or is over
   * the cap keeps no count and is treated as one commit downstream (sync/normalize.js), never as zero.
   * @param {RawEvent[]} events
   */
  async function countPushCommits(events) {
    const todo = events
      .filter((e) => {
        const p = e.payload
        const unknown = p.distinctSize == null && !p.size && !Array.isArray(p.commits)
        return (
          e.type === 'PushEvent' &&
          unknown &&
          typeof p.before === 'string' &&
          !/^0+$/.test(p.before) &&
          p.head &&
          e.repo.name
        )
      })
      .slice(0, MAX_PUSH_LOOKUPS)
    for (let i = 0; i < todo.length; i += PUSH_LOOKUP_BATCH) {
      await Promise.all(
        todo.slice(i, i + PUSH_LOOKUP_BATCH).map(async (e) => {
          try {
            const [owner, repo] = String(e.repo.name).split('/')
            const res = await octokit.request('GET /repos/{owner}/{repo}/compare/{basehead}', {
              owner,
              repo,
              basehead: `${e.payload.before}...${e.payload.head}`,
              per_page: 100,
            })
            const commits = res.data.commits ?? []
            // A forced or very large range can report more than the page holds: keep the count GitHub gives.
            e.payload.commits = commits.map((/** @type {any} */ c) => ({
              message: String(c.commit?.message ?? '').split('\n')[0],
              distinct: true,
            }))
            e.payload.distinctSize = Math.max(commits.length, Number(res.data.ahead_by) || 0)
          } catch {
            // Keep the push uncounted here; normalize treats it as one commit.
          }
        }),
      )
    }
  }

  return {
    /** @returns {Promise<{ login: string, id: number, name: string | null, scopes?: string[] }>} */
    getViewer: () =>
      guard(async () => {
        needToken('Signing in')
        const res = await octokit.request('GET /user')
        const raw = res.headers['x-oauth-scopes']
        const scopes =
          typeof raw === 'string'
            ? raw
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            : undefined
        return {
          login: res.data.login,
          id: Number(res.data.id),
          name: res.data.name ?? null,
          ...(scopes ? { scopes } : {}),
        }
      }),

    /**
     * Recent events, newest first, up to `maxPages` × 100. Sends the stored ETag;
     * a 304 returns `notModified: true` and no events. The ETag is saved only
     * after every page succeeded. Private events need `includePrivate` (opt-in)
     * and a token; each event is labelled with its visibility.
     * @param {{ username: string, etag?: string, includePrivate?: boolean, maxPages?: number }} input
     * @returns {Promise<{ events: RawEvent[], etag?: string, pollInterval?: number, notModified: boolean, includesPrivate: boolean }>}
     */
    listEvents: ({ username, etag, includePrivate = defaultPrivate, maxPages = 3 }) =>
      guard(async () => {
        checkUsername(username)
        if (includePrivate) needToken('Private activity')
        const route = includePrivate ? 'GET /users/{username}/events' : 'GET /users/{username}/events/public'
        const key = `events:${username.toLowerCase()}:${includePrivate ? 'all' : 'public'}`
        const stored = etag === undefined ? await etags.get(key) : undefined
        // The ETag validates page 1 only, so a stored one is reused only if it already covers the pages asked for.
        const covers = stored && (stored.complete === true || maxPages <= (stored.pages ?? 1))
        const known = etag ?? (covers ? stored?.etag : undefined)
        /** @type {any} */
        let first
        try {
          first = await octokit.request(route, {
            username,
            per_page: 100,
            page: 1,
            headers: known ? { 'if-none-match': known } : {},
          })
        } catch (e) {
          if (/** @type {any} */ (e)?.status === 304) {
            const poll = Number(/** @type {any} */ (e).response?.headers?.['x-poll-interval'])
            return {
              events: [],
              etag: known,
              ...(poll > 0 ? { pollInterval: poll } : {}),
              notModified: true,
              includesPrivate: includePrivate,
            }
          }
          throw e
        }
        const pages = [first.data]
        for (let page = 2; page <= maxPages && pages[pages.length - 1].length === 100; page++) {
          pages.push((await octokit.request(route, { username, per_page: 100, page })).data)
        }
        /** @type {Map<string, RawEvent>} */
        const byId = new Map()
        for (const ev of pages.flat()) {
          const mapped = toRawEvent(ev)
          if (!byId.has(mapped.id)) byId.set(mapped.id, mapped)
        }
        await countPushCommits([...byId.values()])
        const newEtag = first.headers.etag
        const poll = Number(first.headers['x-poll-interval'])
        const pollInterval = poll > 0 ? poll : undefined
        if (newEtag) {
          const complete = pages[pages.length - 1].length < 100
          await etags.set(key, {
            etag: newEtag,
            pages: pages.length,
            complete,
            ...(pollInterval ? { pollInterval } : {}),
          })
        }
        return {
          events: [...byId.values()],
          ...(newEtag ? { etag: newEtag } : {}),
          ...(pollInterval ? { pollInterval } : {}),
          notModified: false,
          includesPrivate: includePrivate,
        }
      }),

    /**
     * Public repos of `username`, or (opt-in, token required) every repo the
     * signed-in user can access, private ones included and labelled.
     * @param {{ username: string, includePrivate?: boolean, maxPages?: number }} input
     * @returns {Promise<RepoInfo[]>}
     */
    listUserRepos: ({ username, includePrivate = defaultPrivate, maxPages = 10 }) =>
      guard(async () => {
        checkUsername(username)
        if (includePrivate) needToken('Private repositories')
        const iterator = includePrivate
          ? octokit.paginate.iterator('GET /user/repos', {
              per_page: 100,
              visibility: 'all',
              affiliation: 'owner,collaborator,organization_member',
            })
          : octokit.paginate.iterator('GET /users/{username}/repos', { username, per_page: 100, type: 'owner' })
        /** @type {RepoInfo[]} */
        const repos = []
        let page = 0
        for await (const res of iterator) {
          for (const r of res.data) {
            repos.push({
              nameWithOwner: r.full_name,
              private: Boolean(r.private),
              visibility: r.private ? 'private' : 'public',
              language: r.language ?? null,
              fork: Boolean(r.fork),
              archived: Boolean(r.archived),
              pushedAt: r.pushed_at ?? null,
            })
          }
          if (++page >= maxPages) break
        }
        return repos
      }),

    /**
     * Contribution counts for a window of at most one year. Private work is
     * excluded unless `includePrivate` is set (opt-in): then the result has the
     * daily GraphQL calendar and the aggregate totals, and is labelled
     * `includesPrivate: true`. Otherwise only public repositories are counted
     * and `days` is empty (see ContributionWindow).
     * @param {{ username: string, from: string, to: string, includePrivate?: boolean }} input
     * @returns {Promise<ContributionWindow>}
     */
    fetchContributions: ({ username, from, to, includePrivate = defaultPrivate }) =>
      guard(async () => {
        checkUsername(username)
        const start = Date.parse(from)
        const end = Date.parse(to)
        if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
          throw new CommitQuestError('CQ_USAGE', '`from` and `to` must be ISO dates with from before to.')
        }
        if ((end - start) / 86_400_000 > MAX_WINDOW_DAYS) {
          throw new CommitQuestError('CQ_USAGE', 'The contribution window can be at most one year.')
        }
        needToken('Contribution history')
        /** @type {any} */
        const data = await octokit.graphql(CONTRIBUTIONS_QUERY, {
          login: username,
          from: new Date(start).toISOString(),
          to: new Date(end).toISOString(),
          withPrivate: includePrivate,
        })
        if (!data?.user) throw new CommitQuestError('CQ_NOT_FOUND', `GitHub user "${username}" not found.`)
        const c = data.user.contributionsCollection
        if (!includePrivate) {
          const totals = {
            commits: publicCount(c.commitContributionsByRepository),
            pullRequests: publicCount(c.pullRequestContributionsByRepository),
            reviews: publicCount(c.pullRequestReviewContributionsByRepository),
            issues: publicCount(c.issueContributionsByRepository),
            restricted: 0,
          }
          return {
            from: new Date(start).toISOString(),
            to: new Date(end).toISOString(),
            includesPrivate: false,
            total: totals.commits + totals.pullRequests + totals.reviews + totals.issues,
            days: [],
            totals,
          }
        }
        return {
          from: new Date(start).toISOString(),
          to: new Date(end).toISOString(),
          includesPrivate: true,
          total: c.contributionCalendar.totalContributions,
          days: c.contributionCalendar.weeks.flatMap((/** @type {any} */ w) =>
            w.contributionDays.map((/** @type {any} */ d) => ({ date: d.date, count: d.contributionCount })),
          ),
          totals: {
            commits: c.totalCommitContributions,
            pullRequests: c.totalPullRequestContributions,
            reviews: c.totalPullRequestReviewContributions,
            issues: c.totalIssueContributions,
            restricted: c.restrictedContributionsCount,
          },
        }
      }),

    /** @returns {Promise<RateLimitInfo>} */
    rateLimit: () =>
      guard(async () => {
        const { data } = await octokit.request('GET /rate_limit')
        /** @param {any} r */
        const shape = (r) => ({
          limit: r.limit,
          remaining: r.remaining,
          resetAt: r.reset ? new Date(r.reset * 1000).toISOString() : null,
        })
        const core = data.resources.core
        const graphql = data.resources.graphql
        return { ...shape(core), resource: 'core', ...(graphql ? { graphql: shape(graphql) } : {}) }
      }),
  }
}

/** @typedef {ReturnType<typeof createGithubClient>} GithubClient */

/**
 * Keep the fields normalization needs (DATA_MODELS §3.3); drop URLs and
 * avatar data. Optional chaining throughout: GitHub trims some payloads.
 * @param {any} e
 * @returns {RawEvent}
 */
export function toRawEvent(e) {
  const p = e.payload ?? {}
  const pr = p.pull_request ?? {}
  /** @type {Record<string, unknown>} */
  let payload = {}
  switch (e.type) {
    case 'PushEvent':
      payload = {
        ref: p.ref ?? null,
        size: p.size ?? (Array.isArray(p.commits) ? p.commits.length : null),
        distinctSize: p.distinct_size ?? null,
        head: p.head ?? null,
        before: p.before ?? null,
      }
      break
    case 'PullRequestEvent':
      payload = {
        action: p.action ?? null,
        number: p.number ?? pr.number ?? null,
        nodeId: pr.node_id ?? null,
        title: pr.title ?? null,
        merged: Boolean(pr.merged),
        mergedAt: pr.merged_at ?? null,
        additions: pr.additions ?? null,
        deletions: pr.deletions ?? null,
        changedFiles: pr.changed_files ?? null,
      }
      break
    case 'PullRequestReviewEvent':
      payload = {
        action: p.action ?? null,
        state: p.review?.state ?? null,
        prNumber: pr.number ?? null,
        prNodeId: pr.node_id ?? null,
        submittedAt: p.review?.submitted_at ?? null,
      }
      break
    case 'IssuesEvent':
      payload = { action: p.action ?? null, number: p.issue?.number ?? null, title: p.issue?.title ?? null }
      break
    default:
      payload = {}
  }
  return {
    id: String(e.id),
    type: String(e.type),
    actor: e.actor?.login ?? null,
    repo: { name: e.repo?.name ?? null, id: e.repo?.id ?? null },
    createdAt: e.created_at,
    visibility: e.public === false ? 'private' : 'public',
    payload,
  }
}
