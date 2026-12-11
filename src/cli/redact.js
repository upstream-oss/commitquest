// @ts-check
/**
 * Secret redaction for every CLI output path (SYSTEM_ARCHITECTURE.md §7,
 * TESTING_STRATEGY.md §11). Applied to error messages, hints, details and
 * verbose diagnostics before anything reaches stdout/stderr.
 */

export const REDACTED = '[REDACTED]'

/** GitHub token formats (classic, OAuth, user-to-server, server-to-server, refresh, fine-grained). */
const TOKEN_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\b(authorization\s*:\s*(?:token|bearer)\s+)[^\s"']+/gi,
  /\b((?:token|bearer)\s+)[A-Za-z0-9_\-.]{20,}/gi,
]

/** Env vars whose literal values must never be printed. */
const SECRET_ENV_VARS = ['GITHUB_TOKEN', 'GH_TOKEN', 'COMMITQUEST_TOKEN']

/**
 * @param {Record<string, string | undefined>} env
 * @returns {string[]}
 */
function secretValues(env) {
  return SECRET_ENV_VARS.map((k) => env[k]).filter(
    /** @returns {v is string} */ (v) => typeof v === 'string' && v.length >= 8,
  )
}

/**
 * Redact secrets from a string.
 * @param {string} text
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function redactString(text, env = {}) {
  let out = String(text)
  for (const value of secretValues(env)) out = out.split(value).join(REDACTED)
  for (const re of TOKEN_PATTERNS) {
    out = out.replace(re, (match, prefix) =>
      typeof prefix === 'string' && match.startsWith(prefix) ? prefix + REDACTED : REDACTED,
    )
  }
  return out
}

const SECRET_KEY = /token|secret|password|authorization|cookie|credential/i

/**
 * Deep-redact a JSON-safe value. Keys that look secret are replaced wholesale.
 * Non-JSON values (functions, symbols, bigint) are dropped/stringified.
 * @param {unknown} value
 * @param {Record<string, string | undefined>} [env]
 * @param {number} [depth]
 * @returns {unknown}
 */
export function redactValue(value, env = {}, depth = 0) {
  if (depth > 20) return '[Truncated]'
  if (typeof value === 'string') return redactString(value, env)
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'bigint') return value.toString()
  if (Array.isArray(value)) return value.map((v) => redactValue(v, env, depth + 1))
  if (typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue
      out[k] = SECRET_KEY.test(k) && typeof v === 'string' ? REDACTED : redactValue(v, env, depth + 1)
    }
    return out
  }
  return undefined
}
