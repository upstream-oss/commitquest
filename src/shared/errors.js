// @ts-check
/**
 * Shared error taxonomy and exit codes (docs/PRD.md §13).
 * Owned by both developers: changes need cross-review and contract sign-off.
 */

/**
 * @typedef {'CQ_USAGE'|'CQ_NOT_INITIALIZED'|'CQ_ALREADY_INITIALIZED'
 *   |'CQ_AUTH_MISSING'|'CQ_AUTH_INVALID'|'CQ_SCOPE_MISSING'
 *   |'CQ_RATE_LIMIT'|'CQ_NETWORK'|'CQ_GITHUB_ERROR'
 *   |'CQ_DATA_CORRUPT'|'CQ_SCHEMA_MIGRATION'|'CQ_CONTENT_INVALID'
 *   |'CQ_LOCKED'|'CQ_STATE_CONFLICT'|'CQ_NOT_FOUND'
 *   |'CQ_CANCELLED'|'CQ_UNKNOWN'} ErrorCode
 */

/** Stable process exit codes per error code. @type {Readonly<Record<ErrorCode, number>>} */
export const EXIT_CODES = Object.freeze({
  CQ_USAGE: 2,
  CQ_NOT_INITIALIZED: 5,
  CQ_ALREADY_INITIALIZED: 5,
  CQ_AUTH_MISSING: 3,
  CQ_AUTH_INVALID: 3,
  CQ_SCOPE_MISSING: 3,
  CQ_RATE_LIMIT: 4,
  CQ_NETWORK: 4,
  CQ_GITHUB_ERROR: 4,
  CQ_DATA_CORRUPT: 6,
  CQ_SCHEMA_MIGRATION: 6,
  CQ_CONTENT_INVALID: 1,
  CQ_LOCKED: 1,
  CQ_STATE_CONFLICT: 1,
  CQ_NOT_FOUND: 1,
  CQ_CANCELLED: 130,
  CQ_UNKNOWN: 1,
})

/** @type {Readonly<{ [K in ErrorCode]: K }>} */
export const ErrorCode = Object.freeze(
  /** @type {{ [K in ErrorCode]: K }} */ (Object.fromEntries(Object.keys(EXIT_CODES).map((k) => [k, k]))),
)

/**
 * @param {unknown} code
 * @returns {code is ErrorCode}
 */
export function isErrorCode(code) {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(EXIT_CODES, code)
}

export class CommitQuestError extends Error {
  /**
   * @param {ErrorCode} code
   * @param {string} message
   * @param {{ hint?: string, details?: object, cause?: unknown }} [options]
   */
  constructor(code, message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'CommitQuestError'
    /** @type {ErrorCode} */
    this.code = isErrorCode(code) ? code : 'CQ_UNKNOWN'
    /** @type {number} */
    this.exitCode = EXIT_CODES[this.code]
    /** @type {string | undefined} */
    this.hint = options.hint
    /** @type {object | undefined} */
    this.details = options.details
  }
}

/**
 * Duck-typed so errors survive module duplication / realm boundaries. A copy from another module must still
 * carry what callers read: a known code, its exit code and a message.
 * @param {unknown} value
 * @returns {value is CommitQuestError}
 */
export function isCommitQuestError(value) {
  if (value instanceof CommitQuestError) return true
  if (typeof value !== 'object' || value === null) return false
  const v = /** @type {{ code?: unknown, exitCode?: unknown, message?: unknown }} */ (value)
  return isErrorCode(v.code) && v.exitCode === EXIT_CODES[v.code] && typeof v.message === 'string'
}
