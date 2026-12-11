// @ts-check
/**
 * Map anything the GitHub layer throws (Octokit RequestError, GraphQL errors,
 * fetch/abort failures) to a stable CommitQuestError (MODULE_CONTRACTS §4, §6.1).
 * Messages are scrubbed, and the original error is never attached as `cause`
 * (it can carry request options); a small sanitized object is attached instead.
 */
import { CommitQuestError, isCommitQuestError } from '../../../shared/errors.js'
import { scrub } from './secret.js'

const NETWORK_CODES = new Set([
  'ENOTFOUND',
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'EPIPE',
  'ENETUNREACH',
])
const NETWORK_TEXT =
  /fetch failed|network|socket|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|timed? ?out|aborted/i

/** @param {any} headers @param {string} name */
const header = (headers, name) => {
  if (!headers) return undefined
  const v = typeof headers.get === 'function' ? headers.get(name) : headers[name]
  return v === null || v === undefined ? undefined : String(v)
}

/**
 * Scrub every string inside a value (objects and arrays are copied).
 * @param {unknown} value @param {string[]} secrets @returns {any}
 */
function scrubDeep(value, secrets) {
  if (typeof value === 'string') return scrub(value, secrets)
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, secrets))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubDeep(v, secrets)]))
  }
  return value
}

/**
 * An error the adapter raised itself can still hold the token: a bad username
 * is echoed in its message. Return a copy with message, hint, details and cause
 * scrubbed, keeping the code (and so the exit status).
 * @param {CommitQuestError} err @param {string[]} secrets
 */
function scrubbed(err, secrets) {
  const clean = new CommitQuestError(err.code, scrub(err.message, secrets), {
    ...(err.hint === undefined ? {} : { hint: scrub(err.hint, secrets) }),
    ...(err.details === undefined ? {} : { details: scrubDeep(err.details, secrets) }),
    ...(err.cause === undefined ? {} : { cause: scrubDeep(err.cause, secrets) }),
  })
  clean.stack = scrub(err.stack ?? '', secrets)
  return clean
}

/**
 * @param {unknown} err
 * @param {{ secrets?: string[], now?: () => number }} [o]
 * @returns {CommitQuestError}
 */
export function mapGithubError(err, { secrets = [], now = Date.now } = {}) {
  if (isCommitQuestError(err)) return scrubbed(/** @type {CommitQuestError} */ (err), secrets)
  const e = /** @type {any} */ (err ?? {})
  const status = typeof e.status === 'number' ? e.status : undefined
  const headers = e.response?.headers
  const raw = e.response?.data?.message ?? e.message ?? 'GitHub request failed'
  const message = scrub(raw, secrets)
  const cause = { name: String(e.name ?? 'Error'), status }

  // GraphQL errors arrive with a 200 status and an `errors` array.
  const gqlType = Array.isArray(e.errors) ? e.errors[0]?.type : undefined
  if (gqlType === 'RATE_LIMITED') return rateLimited(message, headers, now, cause)
  if (gqlType === 'NOT_FOUND') return new CommitQuestError('CQ_NOT_FOUND', message, { cause })
  if (gqlType === 'FORBIDDEN' || gqlType === 'INSUFFICIENT_SCOPES') return scopeMissing(message, headers, cause)

  const netCode = e.code ?? e.cause?.code
  const aborted = e.name === 'AbortError' || e.name === 'TimeoutError' || e.cause?.name === 'TimeoutError'
  // Octokit wraps fetch failures as a status-500 RequestError with no response.
  if (aborted || NETWORK_CODES.has(netCode) || (!e.response && NETWORK_TEXT.test(String(e.message ?? '')))) {
    return new CommitQuestError(
      'CQ_NETWORK',
      aborted ? 'The request to GitHub timed out.' : `Can't reach GitHub: ${message}`,
      {
        hint: 'Check your connection and try again.',
        cause,
      },
    )
  }

  const remaining = header(headers, 'x-ratelimit-remaining')
  if (
    status === 429 ||
    (status === 403 && (remaining === '0' || header(headers, 'retry-after') !== undefined || /rate limit/i.test(raw)))
  ) {
    return rateLimited(message, headers, now, cause)
  }
  if (status === 401) {
    return new CommitQuestError('CQ_AUTH_INVALID', 'GitHub rejected the token.', {
      hint: 'Check GITHUB_TOKEN, or run `gh auth login`, then try again.',
      cause,
    })
  }
  if (status === 403 && (header(headers, 'x-accepted-oauth-scopes') || /not accessible|scope/i.test(raw))) {
    return scopeMissing(message, headers, cause)
  }
  if (status === 404) return new CommitQuestError('CQ_NOT_FOUND', message || 'Not found on GitHub.', { cause })
  return new CommitQuestError('CQ_GITHUB_ERROR', `GitHub error${status ? ` (${status})` : ''}: ${message}`, {
    hint: 'Try again in a moment. If it keeps failing, check https://www.githubstatus.com.',
    cause,
  })
}

/** @param {string} message @param {any} headers @param {() => number} now @param {object} cause */
function rateLimited(message, headers, now, cause) {
  const reset = Number(header(headers, 'x-ratelimit-reset'))
  const retryAfterHeader = Number(header(headers, 'retry-after'))
  const resetAt = Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000).toISOString() : null
  const retryAfter =
    Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
      ? retryAfterHeader
      : resetAt
        ? Math.max(0, Math.ceil(reset - now() / 1000))
        : null
  return new CommitQuestError('CQ_RATE_LIMIT', 'GitHub rate limit reached.', {
    hint:
      retryAfter !== null
        ? `Try again in about ${Math.max(1, Math.ceil(retryAfter / 60))} minute(s).`
        : 'Try again later.',
    details: { resetAt, retryAfter, reason: message },
    cause,
  })
}

/** @param {string} message @param {any} headers @param {object} cause */
function scopeMissing(message, headers, cause) {
  const needed = header(headers, 'x-accepted-oauth-scopes')
  return new CommitQuestError(
    'CQ_SCOPE_MISSING',
    `The token is missing a required scope${needed ? ` (${needed})` : ''}.`,
    {
      hint: needed
        ? `Grant ${needed} (for example \`gh auth refresh -s ${needed.split(',')[0].trim()}\`).`
        : 'Grant the scope the request needs, or turn off private activity.',
      details: { reason: message, ...(needed ? { neededScopes: needed } : {}) },
      cause,
    },
  )
}
