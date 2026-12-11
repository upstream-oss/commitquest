// @ts-check
/**
 * GitHub ingestion boundary (issue #41). `connectGithub` resolves auth,
 * validates the viewer and scopes, and only then hands back a client, so
 * invalid auth never reaches code that writes local data.
 */
import { checkScopes, resolveAuth } from './auth.js'
import { createGithubClient } from './client.js'

export { checkScopes, readGhToken, readKeychain, resolveAuth } from './auth.js'
export { createGithubClient, toRawEvent } from './client.js'
export { createFileEtagStore, createMemoryEtagStore } from './etag-store.js'
export { mapGithubError } from './errors.js'
export { createSecret, scrub } from './secret.js'

/**
 * @param {Parameters<typeof resolveAuth>[0] & {
 *   includePrivate?: boolean,
 *   client?: Omit<NonNullable<Parameters<typeof createGithubClient>[0]>, 'token'>,
 * }} [o]
 * @returns {Promise<
 *   | { mode: 'demo', source: 'demo', client: null, viewer: null, includesPrivate: false }
 *   | { mode: 'live', source: import('./auth.js').AuthSource, client: import('./client.js').GithubClient,
 *       viewer: { login: string, id: number, name: string | null, scopes?: string[] }, scopesVerified: boolean, includesPrivate: boolean }
 * >}
 */
export async function connectGithub({ includePrivate = false, client: clientOptions = {}, ...authOptions } = {}) {
  const auth = await resolveAuth(authOptions)
  if (auth.source === 'demo' || !auth.token) {
    return { mode: 'demo', source: 'demo', client: null, viewer: null, includesPrivate: false }
  }
  // The connection's privacy choice is the client's default, so a call can't pull in private data by omission.
  const client = createGithubClient({ ...clientOptions, includePrivate, token: auth.token })
  const viewer = await client.getViewer()
  const { verified } = checkScopes(viewer, { includePrivate })
  return {
    mode: 'live',
    source: auth.source,
    client,
    viewer,
    scopesVerified: verified,
    includesPrivate: includePrivate,
  }
}
