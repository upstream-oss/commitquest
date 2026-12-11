// @ts-check
/**
 * Token resolution (ADR-006, issue #41): GITHUB_TOKEN → OS keychain →
 * `gh auth token` → interactive prompt (if the CLI supplies one) → offline demo.
 * A failing source is skipped silently; its error never surfaces, because it
 * could contain the secret.
 */
import { execFile } from 'node:child_process'
import { CommitQuestError } from '../../../shared/errors.js'
import { createSecret } from './secret.js'

export const KEYCHAIN_SERVICE = 'commitquest'
export const KEYCHAIN_ACCOUNT = 'github-token'

/** @typedef {'env'|'keychain'|'gh'|'prompt'|'demo'} AuthSource */
/** @typedef {{ source: AuthSource, token: import('./secret.js').Secret | null }} AuthResult */

/**
 * The OS keychain via `@napi-rs/keyring`, which is optional: ADR-006 leaves
 * the library to a spike, so it is loaded only if installed. Missing → null.
 * @returns {Promise<string | null>}
 */
export async function readKeychain() {
  try {
    const specifier = '@napi-rs/keyring'
    const mod = /** @type {any} */ (await import(specifier))
    return new mod.Entry(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT).getPassword() ?? null
  } catch {
    return null
  }
}

/**
 * `gh auth token`, if the GitHub CLI is installed and signed in.
 * @param {{ exec?: typeof execFile, timeoutMs?: number }} [o]
 * @returns {Promise<string | null>}
 */
export function readGhToken({ exec = execFile, timeoutMs = 5000 } = {}) {
  return new Promise((resolve) => {
    try {
      exec('gh', ['auth', 'token'], { timeout: timeoutMs, windowsHide: true }, (error, stdout) => {
        resolve(error ? null : String(stdout ?? '').trim() || null)
      })
    } catch {
      resolve(null)
    }
  })
}

/** @param {unknown} v */
const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null)

/**
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   keychain?: () => Promise<string | null>,
 *   gh?: () => Promise<string | null>,
 *   prompt?: () => Promise<string | null | undefined>,
 *   allowDemo?: boolean,
 * }} [o]
 * @returns {Promise<AuthResult>}
 */
export async function resolveAuth({
  env = process.env,
  keychain = readKeychain,
  gh = readGhToken,
  prompt,
  allowDemo = true,
} = {}) {
  /** @type {[AuthSource, () => Promise<unknown> | unknown][]} */
  const sources = [
    ['env', () => env.GITHUB_TOKEN],
    ['keychain', keychain],
    ['gh', gh],
  ]
  if (prompt) sources.push(['prompt', prompt])
  for (const [source, read] of sources) {
    let value = null
    try {
      value = clean(await read())
    } catch {
      value = null
    }
    if (value) return { source, token: createSecret(value) }
  }
  if (allowDemo) return { source: 'demo', token: null }
  throw new CommitQuestError('CQ_AUTH_MISSING', 'No GitHub token found.', {
    hint: 'Set GITHUB_TOKEN, or run `gh auth login`, or use demo mode.',
  })
}

/**
 * Check the viewer's scopes against what the requested features need.
 * Public activity needs no scope; private activity needs `repo`. Fine-grained
 * tokens don't report scopes (x-oauth-scopes is absent), so they can't be
 * verified up front; GitHub then answers 403/404 per request, which maps to
 * CQ_SCOPE_MISSING / CQ_NOT_FOUND.
 * @param {{ scopes?: string[] }} viewer
 * @param {{ includePrivate?: boolean }} [o]
 * @returns {{ verified: boolean, required: string[] }}
 */
export function checkScopes(viewer, { includePrivate = false } = {}) {
  const required = includePrivate ? ['repo'] : []
  if (!Array.isArray(viewer.scopes)) return { verified: false, required }
  const missing = required.filter((s) => !viewer.scopes?.includes(s))
  if (missing.length) {
    throw new CommitQuestError('CQ_SCOPE_MISSING', `Private activity needs the ${missing.join(', ')} scope.`, {
      hint: 'Run `gh auth refresh -s repo`, use a token with the repo scope, or turn off private activity.',
      details: { neededScopes: missing.join(',') },
    })
  }
  return { verified: true, required }
}
