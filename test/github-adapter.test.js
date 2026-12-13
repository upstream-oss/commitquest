import test from 'node:test'
import assert from 'node:assert/strict'
import { inspect } from 'node:util'
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CommitQuestError } from '../src/shared/errors.js'
import {
  checkScopes,
  connectGithub,
  createFileEtagStore,
  createGithubClient,
  createSecret,
  mapGithubError,
  resolveAuth,
  scrub,
} from '../src/engine/ingest/github/index.js'
import { createFakeGithub } from '../src/engine/testing/fake-github.js'

const TOKEN = 'ghp_' + 'A1b2C3d4'.repeat(5)
const none = async () => null

/** Scripted fetch: `routes` maps "METHOD /path" (no query) to a handler returning a Response. */
function fakeFetch(routes) {
  const calls = []
  const fn = async (url, init = {}) => {
    const u = new URL(url)
    const key = `${init.method ?? 'GET'} ${u.pathname}`
    calls.push({ key, url: u, headers: init.headers ?? {}, body: init.body })
    const handler = routes[key]
    if (!handler) return json(404, { message: 'Not Found' })
    return handler({
      url: u,
      headers: init.headers ?? {},
      body: init.body,
      n: calls.filter((c) => c.key === key).length,
    })
  }
  fn.calls = calls
  return fn
}
const json = (status, body, headers = {}) =>
  new Response(status === 304 ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  })
const client = (routes, extra = {}) => {
  const fetch = fakeFetch(routes)
  return {
    fetch,
    gh: createGithubClient({ token: createSecret(TOKEN), fetch, retryAfterBaseValue: 1, ...extra }),
  }
}
const ev = (id, extra = {}) => ({
  id: String(id),
  type: 'PushEvent',
  actor: { login: 'octo' },
  repo: { id: 7, name: 'octo/app' },
  public: true,
  created_at: '2026-12-01T10:00:00Z',
  payload: { ref: 'refs/heads/main', size: 2 },
  ...extra,
})
/** Asserts the token appears nowhere in an error's message, details, cause, JSON or inspect output. */
const assertNoToken = (err) => {
  for (const view of [
    err.message,
    JSON.stringify(err),
    JSON.stringify(err.details ?? {}),
    inspect(err, { depth: 5 }),
  ]) {
    assert.ok(!view.includes(TOKEN), `token leaked in: ${view.slice(0, 200)}`)
  }
}

// ---------- auth resolution ----------

test('auth resolves in order: env → keychain → gh → prompt → demo', async () => {
  const k = async () => 'from-keychain-token'
  const g = async () => 'from-gh-token-value'
  const p = async () => 'from-prompt-token'
  assert.equal((await resolveAuth({ env: { GITHUB_TOKEN: TOKEN }, keychain: k, gh: g, prompt: p })).source, 'env')
  assert.equal((await resolveAuth({ env: {}, keychain: k, gh: g, prompt: p })).source, 'keychain')
  assert.equal((await resolveAuth({ env: {}, keychain: none, gh: g, prompt: p })).source, 'gh')
  assert.equal((await resolveAuth({ env: {}, keychain: none, gh: none, prompt: p })).source, 'prompt')
  const demo = await resolveAuth({ env: {}, keychain: none, gh: none })
  assert.deepEqual(demo, { source: 'demo', token: null })
})

test('a failing source is skipped, and blank values do not count', async () => {
  const boom = async () => {
    throw new Error(`keychain exploded with ${TOKEN}`)
  }
  const r = await resolveAuth({ env: { GITHUB_TOKEN: '   ' }, keychain: boom, gh: async () => `  ${TOKEN}\n` })
  assert.equal(r.source, 'gh')
  assert.equal(r.token?.reveal(), TOKEN, 'trimmed')
})

test('no token and demo disallowed → CQ_AUTH_MISSING with a hint', async () => {
  await assert.rejects(resolveAuth({ env: {}, keychain: none, gh: none, allowDemo: false }), (e) => {
    assert.equal(e.code, 'CQ_AUTH_MISSING')
    assert.match(e.hint, /GITHUB_TOKEN/)
    return true
  })
})

test('the token wrapper never prints its value', () => {
  const s = createSecret(TOKEN)
  for (const view of [String(s), `${s}`, JSON.stringify({ s }), inspect(s), inspect({ s })]) {
    assert.ok(!view.includes(TOKEN), view)
  }
  assert.equal(s.reveal(), TOKEN)
})

test('scrub removes the exact secret, token-shaped strings and auth headers', () => {
  const out = scrub(`x ${TOKEN} y github_pat_${'Z'.repeat(30)} Authorization: Bearer abc.def`, ['secret-value-1'])
  assert.ok(!out.includes(TOKEN))
  assert.ok(!out.includes('github_pat_Z'))
  assert.match(out, /Authorization: Bearer \[REDACTED\]/)
  assert.equal(scrub('my secret-value-1 here', ['secret-value-1']), 'my [REDACTED] here')
})

// ---------- viewer and scopes ----------

test('getViewer returns login, id, name and classic-token scopes', async () => {
  const { gh, fetch } = client({
    'GET /user': () => json(200, { login: 'octo', id: 9, name: 'Octo' }, { 'x-oauth-scopes': 'repo, read:user' }),
  })
  assert.deepEqual(await gh.getViewer(), { login: 'octo', id: 9, name: 'Octo', scopes: ['repo', 'read:user'] })
  const auth = fetch.calls[0].headers.authorization
  assert.ok(auth.endsWith(TOKEN), 'token is sent to GitHub')
  assert.equal(fetch.calls[0].headers['x-github-api-version'], '2022-11-28')
})

test('fine-grained tokens report no scopes; checkScopes cannot verify them', async () => {
  const { gh } = client({ 'GET /user': () => json(200, { login: 'octo', id: 9, name: null }) })
  const viewer = await gh.getViewer()
  assert.equal(viewer.scopes, undefined)
  assert.deepEqual(checkScopes(viewer, { includePrivate: true }), { verified: false, required: ['repo'] })
})

test('private activity is opt-in and needs the repo scope', () => {
  assert.deepEqual(checkScopes({ scopes: [] }), { verified: true, required: [] })
  assert.throws(
    () => checkScopes({ scopes: ['read:user'] }, { includePrivate: true }),
    (e) => e.code === 'CQ_SCOPE_MISSING' && /gh auth refresh -s repo/.test(e.hint),
  )
  assert.deepEqual(checkScopes({ scopes: ['repo'] }, { includePrivate: true }), { verified: true, required: ['repo'] })
})

// ---------- events: pagination, ETag, private ----------

test('listEvents pages up to maxPages × 100 and maps events', async () => {
  const page = (n) => Array.from({ length: 100 }, (_, i) => ev(n * 1000 + i))
  const { gh, fetch } = client({
    'GET /users/octo/events/public': ({ url }) =>
      json(200, page(Number(url.searchParams.get('page'))), { etag: 'W/"e1"' }),
  })
  const r = await gh.listEvents({ username: 'octo', maxPages: 3 })
  assert.equal(fetch.calls.length, 3)
  assert.equal(r.events.length, 300)
  assert.equal(r.notModified, false)
  assert.equal(r.includesPrivate, false)
  assert.deepEqual(r.events[0], {
    id: '1000',
    type: 'PushEvent',
    actor: 'octo',
    repo: { name: 'octo/app', id: 7 },
    createdAt: '2026-12-01T10:00:00Z',
    visibility: 'public',
    payload: { ref: 'refs/heads/main', size: 2, distinctSize: null, head: null, before: null },
  })
})

test('a push event without commit counts is sized from the compare API; a failed lookup keeps it uncounted', async () => {
  const push = (id, repo, before) =>
    ev(id, { repo: { id: 7, name: repo }, payload: { ref: 'refs/heads/main', before, head: 'h' + id } })
  const { gh, fetch } = client({
    'GET /users/octo/events/public': () =>
      json(200, [push(1, 'octo/app', 'b1'), push(2, 'octo/gone', 'b2'), push(3, 'octo/app', '0'.repeat(40))]),
    'GET /repos/octo/app/compare/b1...h1': () =>
      json(200, {
        ahead_by: 2,
        commits: [{ commit: { message: 'feat: x\n\nbody' } }, { commit: { message: 'Merge branch main' } }],
      }),
  })
  const r = await gh.listEvents({ username: 'octo' })
  const byId = Object.fromEntries(r.events.map((e) => [e.id, e.payload]))
  assert.equal(byId['1'].distinctSize, 2)
  assert.deepEqual(
    byId['1'].commits.map((c) => c.message),
    ['feat: x', 'Merge branch main'],
  )
  assert.equal(byId['2'].distinctSize, null, 'lookup failed (404): left for normalize to count as one')
  assert.equal(byId['3'].distinctSize, null, 'a new branch has no base to compare against')
  assert.equal(fetch.calls.filter((c) => c.url.pathname.includes('/compare/')).length, 2)
})

test('listEvents stops early on a short page and de-duplicates ids', async () => {
  const { gh, fetch } = client({ 'GET /users/octo/events/public': () => json(200, [ev(1), ev(1), ev(2)]) })
  const r = await gh.listEvents({ username: 'octo' })
  assert.equal(fetch.calls.length, 1)
  assert.deepEqual(
    r.events.map((e) => e.id),
    ['1', '2'],
  )
})

test('ETag: stored after success, sent next time, 304 → notModified with no events', async () => {
  const { gh, fetch } = client({
    'GET /users/octo/events/public': ({ headers, n }) =>
      n === 1 || headers['if-none-match'] !== 'W/"abc"'
        ? json(200, [ev(1)], { etag: 'W/"abc"', 'x-poll-interval': '60' })
        : json(304, null, { etag: 'W/"abc"', 'x-poll-interval': '60' }),
  })
  const first = await gh.listEvents({ username: 'octo' })
  assert.equal(first.etag, 'W/"abc"')
  assert.equal(first.pollInterval, 60)
  const second = await gh.listEvents({ username: 'octo' })
  assert.equal(fetch.calls[1].headers['if-none-match'], 'W/"abc"')
  assert.deepEqual(second, {
    events: [],
    etag: 'W/"abc"',
    pollInterval: 60,
    notModified: true,
    includesPrivate: false,
  })
})

test('private events use the authenticated endpoint and are labelled', async () => {
  const { gh, fetch } = client({
    'GET /users/octo/events': () => json(200, [ev(1), ev(2, { public: false, repo: { id: 8, name: 'octo/secret' } })]),
  })
  const r = await gh.listEvents({ username: 'octo', includePrivate: true })
  assert.equal(fetch.calls[0].key, 'GET /users/octo/events')
  assert.equal(r.includesPrivate, true)
  assert.deepEqual(
    r.events.map((e) => e.visibility),
    ['public', 'private'],
  )
})

test('private events without a token → CQ_AUTH_MISSING; bad username → CQ_USAGE', async () => {
  const anon = createGithubClient({ fetch: fakeFetch({}) })
  await assert.rejects(anon.listEvents({ username: 'octo', includePrivate: true }), { code: 'CQ_AUTH_MISSING' })
  await assert.rejects(anon.listEvents({ username: '../etc' }), { code: 'CQ_USAGE' })
})

test('public events work without a token (no Authorization header)', async () => {
  const fetch = fakeFetch({ 'GET /users/octo/events/public': () => json(200, [ev(1)]) })
  const r = await createGithubClient({ fetch }).listEvents({ username: 'octo' })
  assert.equal(r.events.length, 1)
  assert.equal(fetch.calls[0].headers.authorization, undefined)
})

test('PR, review and issue payloads keep the fields normalization needs', async () => {
  const { gh } = client({
    'GET /users/octo/events/public': () =>
      json(200, [
        ev(1, {
          type: 'PullRequestEvent',
          payload: {
            action: 'closed',
            number: 5,
            pull_request: {
              number: 5,
              node_id: 'PR_x',
              title: 'Fix',
              merged: true,
              merged_at: '2026-12-02T00:00:00Z',
              additions: 3,
              deletions: 1,
              changed_files: 2,
              html_url: 'drop-me',
            },
          },
        }),
        ev(2, {
          type: 'PullRequestReviewEvent',
          payload: {
            action: 'created',
            review: { state: 'approved', submitted_at: 'T' },
            pull_request: { number: 6, node_id: 'PR_y' },
          },
        }),
        ev(3, { type: 'IssuesEvent', payload: { action: 'opened', issue: { number: 9, title: 'Bug' } } }),
      ]),
  })
  const [pr, review, issue] = (await gh.listEvents({ username: 'octo' })).events
  assert.deepEqual(pr.payload, {
    action: 'closed',
    number: 5,
    nodeId: 'PR_x',
    title: 'Fix',
    merged: true,
    mergedAt: '2026-12-02T00:00:00Z',
    additions: 3,
    deletions: 1,
    changedFiles: 2,
  })
  assert.deepEqual(review.payload, {
    action: 'created',
    state: 'approved',
    prNumber: 6,
    prNodeId: 'PR_y',
    submittedAt: 'T',
  })
  assert.deepEqual(issue.payload, { action: 'opened', number: 9, title: 'Bug' })
})

// ---------- repos, contributions, rate limit ----------

test('listUserRepos: public by default, all accessible repos when private is opted in', async () => {
  const repo = (name, priv) => ({
    full_name: name,
    private: priv,
    language: 'JavaScript',
    fork: false,
    archived: false,
    pushed_at: 'T',
  })
  const { gh, fetch } = client({
    'GET /users/octo/repos': () => json(200, [repo('octo/a', false)]),
    'GET /user/repos': () => json(200, [repo('octo/a', false), repo('octo/b', true)]),
  })
  assert.deepEqual(
    (await gh.listUserRepos({ username: 'octo' })).map((r) => r.nameWithOwner),
    ['octo/a'],
  )
  const all = await gh.listUserRepos({ username: 'octo', includePrivate: true })
  assert.deepEqual(
    all.map((r) => [r.nameWithOwner, r.visibility]),
    [
      ['octo/a', 'public'],
      ['octo/b', 'private'],
    ],
  )
  assert.equal(fetch.calls[1].url.searchParams.get('visibility'), 'all')
})

test('fetchContributions maps the GraphQL calendar and totals', async () => {
  const { gh, fetch } = client({
    'POST /graphql': () =>
      json(200, {
        data: {
          user: {
            contributionsCollection: {
              totalCommitContributions: 10,
              totalPullRequestContributions: 2,
              totalPullRequestReviewContributions: 3,
              totalIssueContributions: 1,
              restrictedContributionsCount: 4,
              contributionCalendar: {
                totalContributions: 20,
                weeks: [
                  {
                    contributionDays: [
                      { date: '2026-01-01', contributionCount: 5 },
                      { date: '2026-01-02', contributionCount: 0 },
                    ],
                  },
                ],
              },
            },
          },
        },
      }),
  })
  const r = await gh.fetchContributions({
    username: 'octo',
    from: '2026-01-01',
    to: '2026-06-30',
    includePrivate: true,
  })
  assert.equal(r.includesPrivate, true, 'opted-in results are labelled')
  assert.equal(r.total, 20)
  assert.deepEqual(r.days, [
    { date: '2026-01-01', count: 5 },
    { date: '2026-01-02', count: 0 },
  ])
  assert.deepEqual(r.totals, { commits: 10, pullRequests: 2, reviews: 3, issues: 1, restricted: 4 })
  const sent = JSON.parse(fetch.calls[0].body)
  assert.equal(sent.variables.login, 'octo')
  assert.equal(sent.variables.withPrivate, true)
})

test('fetchContributions leaves private work out unless opted in', async () => {
  const rows = (...counts) =>
    counts.map(([isPrivate, totalCount]) => ({ repository: { isPrivate }, contributions: { totalCount } }))
  const { gh, fetch } = client({
    'POST /graphql': () =>
      json(200, {
        data: {
          user: {
            contributionsCollection: {
              commitContributionsByRepository: rows([false, 6], [true, 40]),
              pullRequestContributionsByRepository: rows([false, 2], [true, 5]),
              pullRequestReviewContributionsByRepository: rows([true, 9]),
              issueContributionsByRepository: rows([false, 1]),
            },
          },
        },
      }),
  })
  const r = await gh.fetchContributions({ username: 'octo', from: '2026-01-01', to: '2026-06-30' })
  assert.equal(r.includesPrivate, false)
  assert.deepEqual(r.totals, { commits: 6, pullRequests: 2, reviews: 0, issues: 1, restricted: 0 })
  assert.equal(r.total, 9)
  assert.deepEqual(r.days, [], 'the calendar cannot be made public-only, so it is not returned')
  assert.equal(JSON.parse(fetch.calls[0].body).variables.withPrivate, false)
})

test('a connection opened without private opt-in keeps the client public by default', async () => {
  const fetch = fakeFetch({
    'GET /user': () => json(200, { login: 'octo', id: 1, name: null }, { 'x-oauth-scopes': 'repo' }),
    'POST /graphql': () => json(200, { data: { user: { contributionsCollection: {} } } }),
  })
  const conn = await connectGithub({ env: { GITHUB_TOKEN: TOKEN }, keychain: none, gh: none, client: { fetch } })
  await conn.client.fetchContributions({ username: 'octo', from: '2026-01-01', to: '2026-02-01' })
  assert.equal(JSON.parse(fetch.calls.at(-1).body).variables.withPrivate, false)
})

test('the token is only ever sent to an https API', () => {
  for (const baseUrl of ['http://example.test/api/v3', 'ftp://example.test', 'not a url', '']) {
    assert.throws(
      () => createGithubClient({ token: createSecret(TOKEN), fetch: fakeFetch({}), baseUrl }),
      (e) => e.code === 'CQ_USAGE' && !e.message.includes(TOKEN),
      baseUrl,
    )
  }
  createGithubClient({ token: createSecret(TOKEN), fetch: fakeFetch({}), baseUrl: 'https://ghe.example.test/api/v3' })
})

test('a stored ETag is not reused for a request that wants more pages than it covered', async () => {
  const page = (n) => Array.from({ length: 100 }, (_, i) => ev(n * 1000 + i))
  const { gh, fetch } = client({
    'GET /users/octo/events/public': ({ url, headers }) =>
      headers['if-none-match'] === 'W/"e1"' && url.searchParams.get('page') === '1'
        ? json(304, null)
        : json(200, page(Number(url.searchParams.get('page'))), { etag: 'W/"e1"' }),
  })
  assert.equal((await gh.listEvents({ username: 'octo', maxPages: 1 })).events.length, 100)
  const wider = await gh.listEvents({ username: 'octo', maxPages: 3 })
  assert.equal(wider.notModified, false, 'page 1 alone does not prove pages 2 and 3')
  assert.equal(wider.events.length, 300)
  const same = await gh.listEvents({ username: 'octo', maxPages: 3 })
  assert.equal(same.notModified, true, 'the same coverage still gets a 304')
  const narrower = await gh.listEvents({ username: 'octo', maxPages: 2 })
  assert.equal(narrower.notModified, true)
  assert.equal(fetch.calls.filter((c) => c.headers['if-none-match']).length, 2)
})

test('once the last page was short, any wider request can reuse the ETag', async () => {
  const { gh } = client({
    'GET /users/octo/events/public': ({ headers }) =>
      headers['if-none-match'] === 'W/"s"' ? json(304, null) : json(200, [ev(1)], { etag: 'W/"s"' }),
  })
  await gh.listEvents({ username: 'octo', maxPages: 1 })
  assert.equal((await gh.listEvents({ username: 'octo', maxPages: 3 })).notModified, true)
})

test('fetchContributions validates the window, needs a token, and maps a missing user', async () => {
  const { gh } = client({ 'POST /graphql': () => json(200, { data: { user: null } }) })
  await assert.rejects(gh.fetchContributions({ username: 'octo', from: '2024-01-01', to: '2026-01-01' }), {
    code: 'CQ_USAGE',
  })
  await assert.rejects(gh.fetchContributions({ username: 'octo', from: '2026-02-01', to: '2026-01-01' }), {
    code: 'CQ_USAGE',
  })
  await assert.rejects(gh.fetchContributions({ username: 'octo', from: '2026-01-01', to: '2026-02-01' }), {
    code: 'CQ_NOT_FOUND',
  })
  const anon = createGithubClient({ fetch: fakeFetch({}) })
  await assert.rejects(anon.fetchContributions({ username: 'octo', from: '2026-01-01', to: '2026-02-01' }), {
    code: 'CQ_AUTH_MISSING',
  })
})

test('rateLimit reports core and graphql budgets', async () => {
  const { gh } = client({
    'GET /rate_limit': () =>
      json(200, {
        resources: {
          core: { limit: 5000, remaining: 4999, reset: 1_800_000_000 },
          graphql: { limit: 5000, remaining: 5000, reset: 1_800_000_000 },
        },
      }),
  })
  assert.deepEqual(await gh.rateLimit(), {
    limit: 5000,
    remaining: 4999,
    resetAt: '2027-01-15T08:00:00.000Z',
    resource: 'core',
    graphql: { limit: 5000, remaining: 5000, resetAt: '2027-01-15T08:00:00.000Z' },
  })
})

// ---------- error mapping and token safety ----------

test('401 → CQ_AUTH_INVALID, and the token never leaks even if GitHub echoes it', async () => {
  const { gh } = client({ 'GET /user': () => json(401, { message: `Bad credentials for ${TOKEN}` }) })
  await assert.rejects(gh.getViewer(), (e) => {
    assert.equal(e.code, 'CQ_AUTH_INVALID')
    assertNoToken(e)
    return true
  })
})

test('403 with remaining 0 → CQ_RATE_LIMIT with resetAt and retryAfter (no long wait)', async () => {
  const reset = Math.floor(Date.now() / 1000) + 3600
  const { gh, fetch } = client({
    'GET /users/octo/events/public': () =>
      json(
        403,
        { message: 'API rate limit exceeded' },
        { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset), 'x-ratelimit-limit': '60' },
      ),
  })
  await assert.rejects(gh.listEvents({ username: 'octo' }), (e) => {
    assert.equal(e.code, 'CQ_RATE_LIMIT')
    assert.equal(e.details.resetAt, new Date(reset * 1000).toISOString())
    assert.ok(e.details.retryAfter > 3500 && e.details.retryAfter <= 3600)
    return true
  })
  assert.equal(fetch.calls.length, 1, 'an hour-long limit is not waited out')
})

test('429 secondary limit → CQ_RATE_LIMIT using Retry-After', () => {
  const e = mapGithubError({
    status: 429,
    response: { headers: { 'retry-after': '120' }, data: { message: 'secondary rate limit' } },
  })
  assert.equal(e.code, 'CQ_RATE_LIMIT')
  assert.equal(e.details.retryAfter, 120)
})

test('403 missing scope → CQ_SCOPE_MISSING naming the scope', async () => {
  const { gh } = client({
    'GET /user/repos': () =>
      json(403, { message: 'Resource not accessible by integration' }, { 'x-accepted-oauth-scopes': 'repo' }),
  })
  await assert.rejects(gh.listUserRepos({ username: 'octo', includePrivate: true }), (e) => {
    assert.equal(e.code, 'CQ_SCOPE_MISSING')
    assert.match(e.hint, /gh auth refresh -s repo/)
    return true
  })
})

test('404 → CQ_NOT_FOUND; 5xx is retried, then CQ_GITHUB_ERROR', async () => {
  const { gh: g404 } = client({})
  await assert.rejects(g404.listEvents({ username: 'nobody' }), { code: 'CQ_NOT_FOUND' })
  const { gh, fetch } = client({ 'GET /rate_limit': () => json(502, { message: 'Bad gateway' }) }, { retries: 2 })
  await assert.rejects(gh.rateLimit(), { code: 'CQ_GITHUB_ERROR' })
  assert.equal(fetch.calls.length, 3, 'one try + two retries')
})

test('a transient 5xx followed by success is retried transparently', async () => {
  const { gh } = client({
    'GET /rate_limit': ({ n }) =>
      n === 1
        ? json(503, { message: 'unavailable' })
        : json(200, { resources: { core: { limit: 60, remaining: 59, reset: 0 } } }),
  })
  assert.equal((await gh.rateLimit()).remaining, 59)
})

test('network failure and timeout → CQ_NETWORK', async () => {
  const down = createGithubClient({
    token: createSecret(TOKEN),
    retries: 0,
    fetch: async () => {
      throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } })
    },
  })
  await assert.rejects(down.getViewer(), (e) => (assert.equal(e.code, 'CQ_NETWORK'), assertNoToken(e), true))
  const slow = createGithubClient({
    token: createSecret(TOKEN),
    retries: 0,
    timeoutMs: 20,
    fetch: (_url, init) =>
      new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))),
  })
  await assert.rejects(slow.getViewer(), { code: 'CQ_NETWORK' })
})

test('GraphQL errors map to stable codes', () => {
  assert.equal(mapGithubError({ errors: [{ type: 'RATE_LIMITED', message: 'x' }] }).code, 'CQ_RATE_LIMIT')
  assert.equal(mapGithubError({ errors: [{ type: 'NOT_FOUND', message: 'x' }] }).code, 'CQ_NOT_FOUND')
  assert.equal(mapGithubError({ errors: [{ type: 'INSUFFICIENT_SCOPES', message: 'x' }] }).code, 'CQ_SCOPE_MISSING')
})

// ---------- connect: invalid auth writes nothing ----------

test('connectGithub: invalid token fails before anything is written', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cq-gh-'))
  try {
    const etags = createFileEtagStore(join(dir, 'cache', 'github-etags.json'))
    const fetch = fakeFetch({ 'GET /user': () => json(401, { message: 'Bad credentials' }) })
    await assert.rejects(
      connectGithub({ env: { GITHUB_TOKEN: TOKEN }, keychain: none, gh: none, client: { fetch, etags } }),
      { code: 'CQ_AUTH_INVALID' },
    )
    assert.deepEqual(await readdir(dir), [], 'no local data written')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('connectGithub: valid token → live client; no token → demo mode', async () => {
  const fetch = fakeFetch({
    'GET /user': () => json(200, { login: 'octo', id: 1, name: null }, { 'x-oauth-scopes': 'repo' }),
  })
  const live = await connectGithub({
    env: { GITHUB_TOKEN: TOKEN },
    keychain: none,
    gh: none,
    includePrivate: true,
    client: { fetch },
  })
  assert.equal(live.mode, 'live')
  assert.equal(live.source, 'env')
  assert.equal(live.viewer?.login, 'octo')
  assert.equal(live.scopesVerified, true)
  assert.equal(live.includesPrivate, true)
  const demo = await connectGithub({ env: {}, keychain: none, gh: none })
  assert.deepEqual(demo, { mode: 'demo', source: 'demo', client: null, viewer: null, includesPrivate: false })
})

test('the ETag file holds only endpoint keys and etags, never the token', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cq-gh-'))
  try {
    const file = join(dir, 'cache', 'github-etags.json')
    const { gh } = client(
      { 'GET /users/octo/events/public': () => json(200, [ev(1)], { etag: 'W/"zz"' }) },
      { etags: createFileEtagStore(file) },
    )
    await gh.listEvents({ username: 'octo' })
    const text = await readFile(file, 'utf8')
    assert.ok(!text.includes(TOKEN))
    assert.deepEqual(Object.keys(JSON.parse(text)), ['events:octo:public'])
    assert.equal((await createFileEtagStore(file).get('events:octo:public'))?.etag, 'W/"zz"', 'round-trips')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a failed ETag write keeps the previous ETag, and later writes still work', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cq-gh-'))
  try {
    const file = join(dir, 'cache', 'github-etags.json')
    const store = createFileEtagStore(file)
    await store.set('events:octo:public', { etag: 'W/"old"' })
    await rm(file)
    await mkdir(file) // renaming a file over a directory fails
    await assert.rejects(store.set('events:octo:public', { etag: 'W/"new"' }))
    assert.equal((await store.get('events:octo:public'))?.etag, 'W/"old"', 'nothing was published')
    await rm(file, { recursive: true })
    await store.set('events:octo:public', { etag: 'W/"newer"' })
    assert.equal((await store.get('events:octo:public'))?.etag, 'W/"newer"')
    assert.deepEqual((await readdir(join(dir, 'cache'))).sort(), ['github-etags.json'], 'no temp files left')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('concurrent ETag writes all land, in order, without tripping over a shared temp file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cq-gh-'))
  try {
    const file = join(dir, 'cache', 'github-etags.json')
    const store = createFileEtagStore(file)
    await Promise.all([
      store.set('a', { etag: '1' }),
      store.set('b', { etag: '2' }),
      store.set('a', { etag: '3' }),
      store.set('c', { etag: '4' }),
    ])
    const onDisk = JSON.parse(await readFile(file, 'utf8'))
    assert.deepEqual(Object.fromEntries(Object.entries(onDisk).map(([k, v]) => [k, v.etag])), {
      a: '3',
      b: '2',
      c: '4',
    })
    assert.deepEqual(await readdir(join(dir, 'cache')), ['github-etags.json'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('errors the adapter raises itself are scrubbed too', async () => {
  const { gh } = client({})
  await assert.rejects(gh.listEvents({ username: TOKEN }), (e) => {
    assert.equal(e.code, 'CQ_USAGE')
    assert.equal(e.exitCode, 2)
    assertNoToken(e)
    return true
  })
  const own = new CommitQuestError('CQ_USAGE', `bad ${TOKEN}`, { hint: TOKEN, details: { a: [TOKEN] } })
  const out = mapGithubError(own, { secrets: [TOKEN] })
  assert.equal(out.code, 'CQ_USAGE')
  assertNoToken(out)
  assert.ok(!String(out.stack).includes(TOKEN))
})

// ---------- fake client ----------

test('fake GitHub client serves fixtures, hides private events unless opted in, and simulates ETags', async () => {
  const gh = createFakeGithub({
    events: [
      {
        id: '1',
        type: 'PushEvent',
        actor: 'octo',
        repo: { name: 'octo/a', id: 1 },
        createdAt: 'T',
        visibility: 'public',
        payload: {},
      },
      {
        id: '2',
        type: 'PushEvent',
        actor: 'octo',
        repo: { name: 'octo/b', id: 2 },
        createdAt: 'T',
        visibility: 'private',
        payload: {},
      },
    ],
  })
  const pub = await gh.listEvents({ username: 'octo' })
  assert.equal(pub.events.length, 1)
  assert.equal((await gh.listEvents({ username: 'octo', includePrivate: true })).events.length, 2)
  assert.equal((await gh.listEvents({ username: 'octo', etag: pub.etag })).notModified, true)
  const all = await gh.listEvents({ username: 'octo', includePrivate: true })
  assert.notEqual(all.etag, pub.etag, 'public and private responses have different ETags')
  const reused = await gh.listEvents({ username: 'octo', includePrivate: true, etag: pub.etag })
  assert.equal(reused.notModified, false, 'a public ETag does not mark a private-inclusive response unchanged')
  assert.equal(reused.events.length, 2)
  assert.equal((await gh.listEvents({ username: 'octo', includePrivate: true, etag: all.etag })).notModified, true)
  assert.equal((await gh.getViewer()).login, 'octo')
})
