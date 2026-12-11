// @ts-check
/**
 * A token wrapper that can't leak by accident: printing, string-concatenating,
 * JSON-serializing or util.inspect-ing it yields "[REDACTED]". Only `reveal()`
 * returns the value, and only the HTTP layer calls it.
 */

const REDACTED = '[REDACTED]'

/** @typedef {{ reveal: () => string, toString: () => string, toJSON: () => string }} Secret */

/**
 * @param {string} value
 * @returns {Secret}
 */
export function createSecret(value) {
  return Object.freeze({
    reveal: () => value,
    toString: () => REDACTED,
    toJSON: () => REDACTED,
    [Symbol.for('nodejs.util.inspect.custom')]: () => REDACTED,
  })
}

const TOKEN_RE = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g
const AUTH_HEADER_RE = /(authorization:?\s*(?:token|bearer)\s+)[^\s"',]+/gi

/**
 * Remove known secrets and anything shaped like a GitHub token from text.
 * @param {unknown} text
 * @param {string[]} [secrets]  exact values to remove (the resolved token)
 * @returns {string}
 */
export function scrub(text, secrets = []) {
  let out = String(text ?? '')
  for (const s of secrets) if (typeof s === 'string' && s.length >= 8) out = out.split(s).join(REDACTED)
  return out.replace(TOKEN_RE, REDACTED).replace(AUTH_HEADER_RE, `$1${REDACTED}`)
}
