// @ts-check
/**
 * ETag cache for conditional requests (MODULE_CONTRACTS §6.1:
 * `cache/github-etags.json`). Keys name the endpoint and user only; no token
 * or credential is ever stored. The file store writes atomically, one write at
 * a time, and only shows a new ETag once it is on disk: if the write fails, the
 * previous ETag stays, so a retry fetches again instead of getting a 304 for
 * events that were never delivered.
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/**
 * `pages` and `complete` say how much the ETag covers: it validates page 1 only, so it may be reused
 * for a request that wants no more pages than were fetched, or any request once the last page was short.
 * @typedef {{ etag: string, pollInterval?: number, pages?: number, complete?: boolean, savedAt: string }} EtagEntry
 */
/** @typedef {{ get: (key: string) => Promise<EtagEntry | undefined>, set: (key: string, entry: Omit<EtagEntry, 'savedAt'>) => Promise<void> }} EtagStore */

/** @returns {EtagStore} */
export function createMemoryEtagStore() {
  /** @type {Map<string, EtagEntry>} */
  const map = new Map()
  return {
    get: async (key) => map.get(key),
    set: async (key, entry) => {
      map.set(key, { ...entry, savedAt: new Date().toISOString() })
    },
  }
}

/**
 * @param {string} file  e.g. `<dataDir>/cache/github-etags.json`
 * @returns {EtagStore}
 */
export function createFileEtagStore(file) {
  /** @type {Record<string, EtagEntry> | null} */
  let cache = null
  const load = async () => {
    if (cache) return cache
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8'))
      cache = parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      cache = {}
    }
    return /** @type {Record<string, EtagEntry>} */ (cache)
  }
  /** Writes run one after another, so an older snapshot can never rename over a newer one. */
  let queue = Promise.resolve()
  let writes = 0
  /** @param {string} key @param {Omit<EtagEntry, 'savedAt'>} entry */
  const write = async (key, entry) => {
    const all = await load()
    // Stage the new content; `cache` only changes once the file has been replaced.
    const next = { ...all, [key]: { ...entry, savedAt: new Date().toISOString() } }
    await mkdir(dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.${writes++}.tmp`
    try {
      await writeFile(
        tmp,
        `${JSON.stringify(next, null, 2)}
`,
        'utf8',
      )
      await rename(tmp, file)
    } catch (err) {
      await rm(tmp, { force: true })
      throw err
    }
    cache = next
  }
  return {
    get: async (key) => (await load())[key],
    set: (key, entry) => {
      const run = queue.then(() => write(key, entry))
      queue = run.catch(() => {}) // a failed write must not block the ones after it
      return run
    },
  }
}
