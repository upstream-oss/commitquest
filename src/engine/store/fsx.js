// @ts-check
/**
 * Small durable-file helpers for the store. Synchronous on purpose: the store
 * runs one short critical section at a time under the lock.
 */
import {
  closeSync,
  copyFileSync,
  existsSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  openSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs'
import { basename, dirname } from 'node:path'
import { CommitQuestError } from '../../shared/errors.js'

const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])

/**
 * Rename, retrying briefly on Windows sharing violations (antivirus, indexer).
 * @param {string} from @param {string} to
 */
export function renameWithRetry(from, to) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(from, to)
      return
    } catch (err) {
      if (attempt >= 5 || !RETRY_CODES.has(/** @type {NodeJS.ErrnoException} */ (err).code ?? '')) throw err
      const until = Date.now() + 20 * (attempt + 1)
      while (Date.now() < until) {
        /* short busy wait; this path only runs on transient Windows locks */
      }
    }
  }
}

/**
 * Write every byte. `writeSync` may write less than asked (a full disk, a size
 * limit), so keep going from the offset it reports and fail if it stops moving.
 * @param {number} fd @param {string|Uint8Array} data
 */
export function writeAll(fd, data) {
  const buffer = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
  let offset = 0
  while (offset < buffer.length) {
    const written = writeSync(fd, buffer, offset, buffer.length - offset)
    if (!(written > 0)) throw new Error(`short write: ${offset} of ${buffer.length} bytes written`)
    offset += written
  }
}

/**
 * fsync a directory so a file created or renamed inside it survives power loss.
 * Windows cannot open a directory for this, and NTFS journals the metadata, so
 * there it is skipped.
 * @param {string} dir
 */
export function syncDir(dir) {
  if (process.platform === 'win32') return
  const fd = openSync(dir, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/**
 * Write a whole file atomically: temp file, fsync, rename over the target, then
 * fsync the directory so the rename itself is durable.
 * @param {string} file @param {string|Uint8Array} data
 * @param {{ beforeRename?: () => void }} [options]  test seam: runs after the temp file is written
 */
export function writeFileAtomic(file, data, { beforeRename } = {}) {
  const temp = `${file}.tmp-${process.pid}`
  try {
    const fd = openSync(temp, 'w', 0o600) // owner-only, like every file the store creates
    try {
      writeAll(fd, data)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    beforeRename?.()
    renameWithRetry(temp, file)
  } catch (err) {
    try {
      unlinkSync(temp)
    } catch {
      /* already gone */
    }
    throw err
  }
  syncDir(dirname(file))
}

/**
 * Append and fsync, so the bytes are on disk before the snapshot moves on. A
 * file that this call creates also gets its directory entry synced.
 * @param {string} file @param {string} data
 */
export function appendDurable(file, data) {
  const created = !existsSync(file)
  const fd = openSync(file, 'a', 0o600)
  const before = fstatSync(fd).size
  try {
    writeAll(fd, data)
    fsyncSync(fd)
  } catch (err) {
    // Not durable, so not committed: cut the bytes back off (still under the lock), so a later read can't
    // replay a write the caller was told failed.
    try {
      // A handle opened for append may not truncate (Windows refuses it), so cut through a read-write one.
      const rw = openSync(file, 'r+')
      try {
        ftruncateSync(rw, before)
        fsyncSync(rw)
      } finally {
        closeSync(rw)
      }
    } catch (rollbackError) {
      throw new CommitQuestError(
        'CQ_UNKNOWN',
        'A save failed and could not be undone, so it may or may not have been kept.',
        {
          hint: 'Run the command again: the next run reads the journal and recovers whatever was kept.',
          cause: rollbackError,
          details: { file: basename(file) },
        },
      )
    }
    throw err
  } finally {
    closeSync(fd)
  }
  // The bytes are durable, but a new file is only reachable once its directory entry is: if that sync fails,
  // whether the write was kept is unknown (the next write syncs the directory again before relying on it).
  if (created) {
    try {
      syncDir(dirname(file))
    } catch (err) {
      throw new CommitQuestError(
        'CQ_UNKNOWN',
        'A save was written but its folder could not be synced, so it may or may not have been kept.',
        {
          hint: 'Run the command again: the next run checks the journal and keeps whatever was saved.',
          cause: err,
          details: { file: basename(file) },
        },
      )
    }
  }
}

/**
 * Copy over `to` without ever leaving it half written: stage next to it, then
 * rename. A failed copy leaves the old `to` in place and throws.
 * @param {string} from @param {string} to
 */
export function copyFileAtomic(from, to) {
  const temp = `${to}.tmp-${process.pid}`
  try {
    copyFileSync(from, temp)
    const fd = openSync(temp, 'r+')
    try {
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameWithRetry(temp, to)
  } catch (err) {
    try {
      unlinkSync(temp)
    } catch {
      /* nothing was staged */
    }
    throw err
  }
  syncDir(dirname(to))
}
