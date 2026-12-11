// @ts-check
/**
 * The ONE error component (spec §3.10): red bold title · what happened ·
 * what to do next · (--debug: code + stack). Never prints raw stacks otherwise.
 */
import { isCoreError } from '../core-contract.js'
import { isErrorCode } from '../shared/errors.js'
import { wrap } from './width.js'

/** CoreError code → exit code (spec §3.10). Usage/unknown command → 1, cancel → 130. */
export const EXIT = Object.freeze({
  OK: 0,
  UNKNOWN: 1,
  USAGE: 1,
  AUTH_REQUIRED: 2,
  RATE_LIMITED: 3,
  NETWORK: 4,
  NOT_FOUND: 5,
  INVALID_STATE: 6,
  CANCELLED: 130,
})

/**
 * UI error code → shared CQ_* code (src/shared/errors.js) for the --json ErrorDTO.
 * Used when the error didn't come from the engine with its own CQ_* code.
 */
export const CQ_CODE = Object.freeze({
  AUTH_REQUIRED: 'CQ_AUTH_MISSING',
  RATE_LIMITED: 'CQ_RATE_LIMIT',
  NETWORK: 'CQ_NETWORK',
  NOT_FOUND: 'CQ_NOT_FOUND',
  INVALID_STATE: 'CQ_STATE_CONFLICT',
  UNKNOWN: 'CQ_UNKNOWN',
  USAGE: 'CQ_USAGE',
  CANCELLED: 'CQ_CANCELLED',
})

/** Seconds → "12 minutes". @param {number | undefined} s */
export function formatRetryAfter(s) {
  if (!Number.isFinite(s) || /** @type {number} */ (s) <= 0) return 'a few minutes'
  const n = /** @type {number} */ (s)
  if (n < 60) return `${Math.ceil(n)} second${Math.ceil(n) === 1 ? '' : 's'}`
  if (n < 3600) {
    const m = Math.ceil(n / 60)
    return `${m} minute${m === 1 ? '' : 's'}`
  }
  const h = Math.ceil(n / 3600)
  return `${h} hour${h === 1 ? '' : 's'}`
}

/** CLI-side errors (usage, cancel). */
export class CliError extends Error {
  /** @param {'USAGE'|'CANCELLED'} code @param {string} message @param {{ hint?: string, title?: string }} [o] */
  constructor(code, message, o = {}) {
    super(message)
    this.name = 'CliError'
    this.code = code
    this.hint = o.hint
    this.title = o.title
  }
}

/**
 * @typedef {{ code: string, title: string, what: string, next: string, message: string, exitCode: number, retryAfter?: number, engineCode?: string, details?: object }} ErrorModel
 */

/**
 * Map anything thrown to the presentation model.
 * @param {unknown} err
 * @returns {ErrorModel}
 */
export function describeError(err) {
  /** @param {string} code @param {string} title @param {string} what @param {string} next @param {object} [extra] */
  const m = (code, title, what, next, extra = {}) => ({
    code,
    title,
    what,
    next,
    message: next ? `${what} ${next}` : what,
    exitCode: EXIT[code] ?? 1,
    ...extra,
  })
  if (err instanceof CliError) {
    if (err.code === 'CANCELLED') return m('CANCELLED', 'Cancelled', 'Stopped by you.', '', {})
    return m(
      'USAGE',
      err.title ?? 'Invalid usage',
      err.message,
      err.hint ?? 'Run `commitquest help` to see all commands.',
    )
  }
  if (isCoreError(err)) {
    const d = describeCoreError(err, m)
    return {
      ...d,
      ...(err.engineCode ? { engineCode: err.engineCode } : {}),
      ...(err.details ? { details: err.details } : {}),
    }
  }
  return m('UNKNOWN', 'Something went wrong', 'An unexpected error occurred.', 'Re-run with --debug for details.')
}

/**
 * @param {import('../core-contract.js').CoreError} err
 * @param {(code: string, title: string, what: string, next: string, extra?: object) => ErrorModel} m
 * @returns {ErrorModel}
 */
function describeCoreError(err, m) {
  switch (err.code) {
    case 'AUTH_REQUIRED':
      return m('AUTH_REQUIRED', 'Not signed in', 'You’re not signed in.', 'Run `commitquest login`.')
    case 'RATE_LIMITED':
      return m(
        'RATE_LIMITED',
        'Rate limit reached',
        'GitHub rate limit reached.',
        `Try again in ${formatRetryAfter(err.retryAfter)}.`,
        { retryAfter: err.retryAfter },
      )
    case 'NETWORK':
      return m(
        'NETWORK',
        'Can’t reach GitHub',
        `The connection to GitHub failed${err.message ? ` (${err.message})` : ''}.`,
        'Check your connection and retry.',
      )
    case 'NOT_FOUND':
      return m('NOT_FOUND', 'Not found', err.message || 'That couldn’t be found.', 'Check the id and try again.')
    case 'INVALID_STATE':
      return m(
        'INVALID_STATE',
        'Out of sync',
        err.message || 'Your local game state is inconsistent.',
        'Run `commitquest sync` to refresh your character.',
      )
    default:
      return m(
        'UNKNOWN',
        'Something went wrong',
        err.message || 'An unexpected error occurred.',
        'Re-run with --debug for details.',
      )
  }
}

/**
 * The --json error object: ErrorDTO from MODULE_CONTRACTS §4 / src/shared/contracts.js,
 * `{ code, message, hint?, details?, exitCode }`. exitCode follows the UX spec (decision D1),
 * so until D1 is settled it can differ from the shared EXIT_CODES for the same code.
 * An engineCode that isn't a known CQ_* code is ignored.
 * @param {ErrorModel} d
 * @param {(s: string) => string} redact  for message and hint
 * @param {(v: object) => object} redactDetails  for details (MODULE_CONTRACTS §4: details must be scrubbed).
 *   Required, so no caller can emit unscrubbed details by forgetting it.
 */
export function toErrorDTO(d, redact, redactDetails) {
  if (typeof redact !== 'function' || typeof redactDetails !== 'function') {
    throw new TypeError('toErrorDTO needs redact functions for text and details')
  }
  const known = d.engineCode !== undefined && isErrorCode(d.engineCode) ? d.engineCode : undefined
  const details =
    d.details || d.retryAfter !== undefined
      ? { ...d.details, ...(d.retryAfter !== undefined ? { retryAfter: d.retryAfter } : {}) }
      : undefined
  return {
    code: known ?? CQ_CODE[/** @type {keyof typeof CQ_CODE} */ (d.code)] ?? 'CQ_UNKNOWN',
    message: redact(d.what),
    ...(d.next ? { hint: redact(d.next) } : {}),
    ...(details ? { details: redactDetails(details) } : {}),
    exitCode: d.exitCode,
  }
}

/**
 * @param {import('./kit.js').UI} ui
 * @param {unknown} err
 * @param {{ debug?: boolean, redact?: (s: string) => string }} [o]
 * @returns {string[]}
 */
export function renderError(ui, err, { debug = false, redact = (s) => s } = {}) {
  const d = describeError(err)
  const { theme: t, glyphs: g } = ui
  const width = Math.max(20, Math.min(ui.cols, 80) - 4)
  const lines = ['', `${t.danger(t.bold(`${g.fail} ${d.title}`))}`]
  for (const l of wrap(redact(d.what), width)) lines.push(`  ${t.text(l)}`)
  if (d.next) for (const l of wrap(redact(d.next), width - 2)) lines.push(`  ${t.info(`${g.arrow} `)}${t.text(l)}`)
  if (debug) {
    lines.push(`  ${t.muted(`code: ${d.code}  exit: ${d.exitCode}`)}`)
    const stack = err instanceof Error ? (err.stack ?? err.message) : String(err)
    for (const l of redact(stack).split('\n').slice(0, 12)) lines.push(`  ${t.muted(l)}`)
    let cause = err instanceof Error ? err.cause : undefined
    while (cause) {
      lines.push(`  ${t.muted(`caused by: ${redact(cause instanceof Error ? cause.message : String(cause))}`)}`)
      cause = cause instanceof Error ? cause.cause : undefined
    }
  }
  lines.push('')
  return lines
}
