// @ts-check
/**
 * Single-writer file lock (`${dataDir}/.lock`, MODULE_CONTRACTS.md §3.6).
 *
 * - Created with O_EXCL, so two processes can't both win.
 * - A lock whose owner is a live process on this machine is never replaced,
 *   however old it is. A lock is stale when that process is gone, or, when the
 *   owner can't be checked (another machine, no pid) or the file is empty or
 *   malformed, once it is older than `staleMs` (default 10 minutes). The age
 *   also gives a half-written lock time to finish.
 * - If the lock can't be read for any reason but "it is gone", nothing is
 *   assumed: acquiring fails with CQ_LOCKED.
 * - Stale locks are removed under a second lock (`.lock.recover`), after
 *   looking at the lock again, so a slow contender can't delete the lock a
 *   faster one just took. The recovery lock records its owner like the main
 *   lock and is judged the same way: on this machine it is stale only when its
 *   process is gone, never by age, so a paused (but live) recoverer keeps it and
 *   can't wake up to delete a lock a later writer took. Only an owner that can't
 *   be checked (another machine, an unreadable record) falls back to age.
 * - Neither lock is ever removed by name after a check: a successor could have
 *   taken the name in between. A contender first moves the file to a name only
 *   it knows (rename is atomic, so one contender moves a given file), checks it
 *   is the very file it judged (same file identity and contents), and only then
 *   deletes it. A successor's file moved by mistake is put back with a link,
 *   which never replaces a file that has appeared since.
 * - Release removes the file only if it is still ours. `assertOwned()` lets the
 *   holder check, right before it writes, that it still owns the lock.
 */
import { randomUUID } from 'node:crypto'
import { closeSync, fstatSync, linkSync, openSync, readFileSync, renameSync, unlinkSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { CommitQuestError } from '../../shared/errors.js'
import { writeAll } from './fsx.js'

export const LOCK_FILE = '.lock'
export const RECOVER_FILE = '.lock.recover'
export const STALE_LOCK_MS = 10 * 60 * 1000
/** Recovery takes milliseconds; a recovery lock older than this belongs to a crashed process. */
const RECOVER_STALE_MS = 60 * 1000

/** @param {number} pid */
function processAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return /** @type {NodeJS.ErrnoException} */ (err).code === 'EPERM' // exists, owned by someone else
  }
}

/** @param {unknown} err @param {string} code */
const hasCode = (err, code) => /** @type {NodeJS.ErrnoException} */ (err)?.code === code

/** @param {Record<string, any>} [details] */
const locked = (details) =>
  new CommitQuestError('CQ_LOCKED', 'Another CommitQuest is running.', {
    hint: 'Wait for it to finish, then try again.',
    details,
  })

/**
 * Read a file and who it is, from one open handle so the two can't describe different files.
 * @param {string} path @returns {{ raw: string, id: string, mtimeMs: number }}
 */
function readWithId(path) {
  const fd = openSync(path, 'r')
  try {
    const st = fstatSync(fd)
    // A deleted file's inode number can be reused, so the times and size are part of the identity too.
    const id = [st.dev, st.ino, st.birthtimeMs, st.mtimeMs, st.size].join(':')
    return { raw: readFileSync(fd, 'utf8'), id, mtimeMs: st.mtimeMs }
  } finally {
    closeSync(fd)
  }
}

/**
 * @param {string} path @param {number} nowMs @param {number} staleMs
 * @returns {{ stale: boolean, info: Record<string, any>, raw: string, id: string } | null}  null: the lock is gone
 */
function inspect(path, nowMs, staleMs) {
  let read
  try {
    read = readWithId(path)
  } catch (err) {
    if (hasCode(err, 'ENOENT')) return null
    // EIO, EACCES ...: we can't tell whose lock this is, so it is not ours to remove
    throw new CommitQuestError('CQ_LOCKED', 'The CommitQuest lock file could not be read.', {
      hint: 'Check the data folder permissions, then try again.',
      cause: err,
    })
  }
  const { raw, id, mtimeMs } = read
  /** @type {Record<string, any>} */
  let info = {}
  try {
    const parsed = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) info = parsed
  } catch {
    /* empty or half-written: judged by file age below */
  }
  // Only a string is a timestamp: anything else is treated as missing, so the file's age decides.
  let created = typeof info.createdAt === 'string' ? Date.parse(info.createdAt) : Number.NaN
  if (Number.isNaN(created)) created = mtimeMs
  if (info.host === hostname() && Number.isInteger(info.pid)) {
    return { stale: !processAlive(info.pid), info, raw, id }
  }
  return { stale: nowMs - created > staleMs, info, raw, id }
}

/**
 * Remove `path` only if it is still the file `seen` describes (see the header). Never throws: a file that can't be
 * claimed or checked is left alone.
 * @param {string} path @param {{ raw: string, id: string }} seen @returns {boolean} true when that file was removed
 */
function removeIfSame(path, seen) {
  const claimed = `${path}.claim-${randomUUID()}`
  try {
    renameSync(path, claimed)
  } catch {
    return false // gone already, or another contender moved it first
  }
  let same = false
  try {
    const now = readWithId(claimed)
    same = now.id === seen.id && now.raw === seen.raw
  } catch {
    /* unreadable: treat it as someone else's */
  }
  if (!same) {
    try {
      linkSync(claimed, path)
    } catch {
      /* a newer file took the name: the displaced owner's own ownership check catches this */
    }
  }
  try {
    unlinkSync(claimed)
  } catch {
    /* already gone */
  }
  return same
}

/**
 * Remove the stale lock `seen`, if it is still the same stale lock. Runs under
 * the recovery lock, so only one contender does this at a time.
 * @returns {boolean} false when another contender is already recovering
 */
function removeStale(dir, path, seen, clock, staleMs, pid) {
  const mutex = join(dir, RECOVER_FILE)
  let fd
  try {
    fd = openSync(mutex, 'wx', 0o600)
  } catch (err) {
    if (!hasCode(err, 'EEXIST')) throw err
    try {
      const holder = inspect(mutex, clock.now().getTime(), RECOVER_STALE_MS)
      if (holder?.stale) removeIfSame(mutex, holder)
    } catch {
      /* it just finished, or can't be judged: leave it */
    }
    return false
  }
  // The token makes each recovery lock's record unique, so a successor's never matches one judged dead.
  const record = JSON.stringify({ pid, host: hostname(), createdAt: clock.now().toISOString(), token: randomUUID() })
  try {
    writeAll(fd, record)
  } catch {
    /* an empty record is judged by its age, like a half-written main lock */
  }
  try {
    const again = inspect(path, clock.now().getTime(), staleMs)
    if (again && again.stale && again.raw === seen.raw && again.id === seen.id) removeIfSame(path, again)
    return true
  } finally {
    let mine = null
    try {
      mine = readWithId(mutex)
    } catch {
      /* already gone */
    }
    closeSync(fd)
    if (mine && mine.raw === record) removeIfSame(mutex, mine)
  }
}

/**
 * @param {string} dir
 * @param {{ clock?: { now(): Date }, staleMs?: number, pid?: number }} [options]
 * @returns {(() => void) & { assertOwned: () => void }} release, with a check that the lock is still ours
 */
export function acquireLock(
  dir,
  { clock = { now: () => new Date() }, staleMs = STALE_LOCK_MS, pid = process.pid } = {},
) {
  const path = join(dir, LOCK_FILE)
  const token = randomUUID()
  const body = JSON.stringify({ pid, host: hostname(), createdAt: clock.now().toISOString(), token })
  const owned = () => {
    try {
      return JSON.parse(readFileSync(path, 'utf8')).token === token
    } catch {
      return false
    }
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    let fd
    try {
      fd = openSync(path, 'wx', 0o600)
    } catch (err) {
      if (!hasCode(err, 'EEXIST')) throw err
      const state = inspect(path, clock.now().getTime(), staleMs)
      if (!state) continue // removed between our open and read: try again
      if (state.stale && attempt < 2) {
        removeStale(dir, path, state, clock, staleMs, pid)
        continue
      }
      throw locked({ pid: state.info.pid ?? null, since: state.info.createdAt ?? null })
    }
    try {
      // writeSync may write part of the body; a partial owner record would make the lock unusable to everyone.
      writeAll(fd, body)
    } catch (err) {
      closeSync(fd)
      fd = undefined
      try {
        unlinkSync(path) // ours: we created it with 'wx' a moment ago
      } catch {
        /* already gone */
      }
      throw err
    } finally {
      if (fd !== undefined) closeSync(fd)
    }
    const release = () => {
      if (!owned()) return
      try {
        unlinkSync(path)
      } catch {
        /* already gone */
      }
    }
    return Object.assign(release, {
      assertOwned() {
        if (!owned()) {
          throw new CommitQuestError('CQ_LOCKED', 'The CommitQuest lock was taken over while this write was running.', {
            hint: 'Nothing was saved. Try again.',
          })
        }
      },
    })
  }
  throw locked()
}
