// @ts-check
/**
 * Append-only journal (DATA_MODELS.md §3): `journal-YYYY-MM.jsonl` files in the
 * data folder, one JSON entry per line, each with a global, increasing `seq`.
 *
 * - Entries are folded by `seq`, never by timestamp.
 * - Every entry has a stable namespaced `id`; appending an id that already
 *   exists is skipped, so retries and repeated syncs never duplicate data.
 *   Equip/unequip entries are state changes, not facts, but still need the
 *   caller's stable operation id (`equip:<op id>`), so a retried equip is
 *   skipped instead of replayed over a later change; the store never invents
 *   one. Every entry has a stable id; the store never derives one from `seq`.
 * - One write is one group. When it holds more than one entry, the first
 *   carries `batch: <n>` (this entry and the next n-1 belong together). A group
 *   cut short at the end of the journal (a crash or a short write) is dropped
 *   whole, so a battle is never replayed without its XP or item grant. The
 *   caller's stable ids make re-running the write safe. Entries without
 *   `batch` stand alone.
 * - A partial last line (a crash mid-write) is dropped too; with `repair` the
 *   dropped bytes are also truncated from the file, once the rest of the
 *   journal has been validated. A bad line anywhere else is corruption: the
 *   journal is never guessed at.
 * - `pr_identity` (`pr-id:<activity id>`) records a merged PR's node id that
 *   its activity was written without, and optionally (`details`) what a later
 *   copy added to it, such as lines changed, so its battle can still be
 *   planned and settled on a later sync. Details learned after that, or before
 *   the node id is known, are added by `pr-id:<activity id>:details:<field,...>`
 *   entries, named for the fields they fill: they must carry details, and a
 *   node id only if one is known. It changes no state.
 * - `private_mark` (`private:<activity id>`) records that a copy of an
 *   activity was private, so later runs keep treating it as private. It holds
 *   nothing else and changes no state. It may name an activity that was never
 *   recorded (a private copy a public-only run refused), so a later public copy
 *   of the same event is still treated as private.
 * - An `xp_award`, `battle` or `pr_identity` that names an `activityId` must come after
 *   that activity (§3.6 write order).
 */
import { closeSync, existsSync, fsyncSync, ftruncateSync, openSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CommitQuestError } from '../../shared/errors.js'
import { appendDurable, syncDir } from './fsx.js'

export const JOURNAL_SCHEMA_VERSION = 1
const FILE_PATTERN = /^journal-(\d{4})-(\d{2})\.jsonl$/

/** Required id prefix per entry type (§3.2). */
export const ENTRY_ID_PREFIX = Object.freeze({
  activity: 'act:',
  xp_award: 'award:',
  battle: 'battle:',
  achievement_unlock: 'ach:',
  item_grant: 'item:',
  item_equip: 'equip:',
  item_unequip: 'equip:',
  quest_claim: 'quest:',
  buff_grant: 'buff:',
  buff_expire: 'buff:',
  adjustment: 'adj:',
  snapshot: 'snap:',
  xp_correction: 'award-adj:',
  state_set: 'set:',
  pr_identity: 'pr-id:',
  private_mark: 'private:',
})

/** State changes, not facts: an older journal may hold one id more than once. */
const STATE_CHANGE_TYPES = new Set(['item_equip', 'item_unequip'])
/** Ids an older store assigned from `seq` (`equip:<digits>`); a caller may not reuse that shape. */
const SEQ_ID = /^equip:\d+$/
/** ISO 8601 with an explicit offset: a bare local time would mean different instants on different machines. */
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

/**
 * @typedef {{
 *   seq: number, id: string, type: keyof typeof ENTRY_ID_PREFIX, at: string,
 *   schemaVersion: number, payload: Record<string, any>, batch?: number
 * }} JournalEntry
 * @typedef {{ id?: string, type: JournalEntry['type'], payload: Record<string, any>, at?: string }} NewEntry
 */

/** @param {string} message @param {object} [details] */
const corrupt = (message, details) =>
  new CommitQuestError('CQ_DATA_CORRUPT', message, {
    hint: 'Run `commitquest doctor`. Your journal was left untouched.',
    details,
  })

/** @param {string} message @param {object} [details] */
const badWrite = (message, details) =>
  new CommitQuestError('CQ_STATE_CONFLICT', `Refusing an invalid write: ${message}`, {
    hint: 'Nothing was saved. This is a bug in the caller; please report it.',
    details,
  })

/** @param {unknown} e @returns {string|null} problem, or null when valid */
export function envelopeProblem(e) {
  if (typeof e !== 'object' || e === null || Array.isArray(e)) return 'not an object'
  const x = /** @type {Record<string, any>} */ (e)
  if (!Number.isSafeInteger(x.seq) || x.seq < 1) return 'bad seq'
  if (!Object.prototype.hasOwnProperty.call(ENTRY_ID_PREFIX, x.type)) return `unknown type ${String(x.type)}`
  if (
    typeof x.id !== 'string' ||
    !x.id.startsWith(ENTRY_ID_PREFIX[/** @type {keyof typeof ENTRY_ID_PREFIX} */ (x.type)])
  )
    return 'bad id'
  if (typeof x.at !== 'string' || !ISO_WITH_OFFSET.test(x.at) || Number.isNaN(Date.parse(x.at))) return 'bad at'
  if (!Number.isInteger(x.schemaVersion) || x.schemaVersion < 1) return 'bad schemaVersion'
  if (typeof x.payload !== 'object' || x.payload === null || Array.isArray(x.payload)) return 'bad payload'
  if (x.batch !== undefined && (!Number.isInteger(x.batch) || x.batch < 2)) return 'bad batch'
  return null
}

/**
 * Cut a file to `size` bytes and fsync it, so the repair is on disk before anything is appended elsewhere
 * (a later write may go to a new month's file, whose fsync would not cover this one).
 * @param {string} file @param {number} size
 */
function truncateDurable(file, size) {
  const fd = openSync(file, 'r+')
  try {
    ftruncateSync(fd, size)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/**
 * @param {{ dir: string, clock?: { now(): Date } }} options
 */
export function createJournal({ dir, clock = { now: () => new Date() } }) {
  /** @type {Set<string>} */
  let ids = new Set()
  /** Ids of activity entries only: awards and battles may refer to nothing else. @type {Set<string>} */
  let activityIds = new Set()
  let lastSeq = 0
  /** @type {string|null} */
  let lastFile = null

  function files() {
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((name) => FILE_PATTERN.test(name))
      .sort()
  }

  /**
   * Read every entry, sorted by seq.
   * @param {{ repair?: boolean }} [options]  repair: truncate a partial last line (caller holds the lock)
   * @returns {{ entries: JournalEntry[], truncatedBytes: number }}
   */
  function read({ repair = false } = {}) {
    /** @type {JournalEntry[]} */
    let entries = []
    /** Where each entry's line starts, for cutting an incomplete group off. @type {Map<JournalEntry, { name: string, offset: number }>} */
    const starts = new Map()
    /** Bytes to keep in the newest file, when its end must be dropped. @type {number|null} */
    let keep = null
    let newestSize = 0
    const names = files()
    names.forEach((name, fileIndex) => {
      const file = join(dir, name)
      // Lines are found in bytes: a write cut inside a multibyte character must not change the byte counts.
      const bytes = readFileSync(file)
      const isLastFile = fileIndex === names.length - 1
      const complete = bytes.lastIndexOf(0x0a) + 1 // bytes up to and including the last newline
      if (isLastFile) newestSize = bytes.length
      if (complete < bytes.length) {
        if (!isLastFile)
          throw corrupt(`${name} ends with a partial line but is not the newest journal file.`, { file: name })
        keep = complete
      }
      /** @type {{ line: string, start: number }[]} */
      const lines = []
      for (let start = 0; start < complete;) {
        const end = bytes.indexOf(0x0a, start)
        lines.push({ line: bytes.subarray(start, end).toString('utf8'), start })
        start = end + 1
      }
      lines.forEach(({ line, start: lineStart }, i) => {
        if (line.trim() === '') return
        let entry
        try {
          entry = JSON.parse(line)
        } catch {
          throw corrupt(`${name} line ${i + 1} is not valid JSON.`, { file: name, line: i + 1 })
        }
        // The version comes first: a newer writer's records may not pass today's type and payload rules.
        if (typeof entry === 'object' && entry !== null && Number.isInteger(entry.schemaVersion)) {
          if (entry.schemaVersion > JOURNAL_SCHEMA_VERSION) {
            throw new CommitQuestError('CQ_SCHEMA_MIGRATION', 'This journal was written by a newer CommitQuest.', {
              hint: 'Update CommitQuest to keep using this data.',
              details: { file: name, line: i + 1, schemaVersion: entry.schemaVersion },
            })
          }
        }
        const problem = envelopeProblem(entry)
        if (problem) throw corrupt(`${name} line ${i + 1}: ${problem}.`, { file: name, line: i + 1 })
        starts.set(entry, { name, offset: lineStart })
        entries.push(entry)
      })
    })
    entries.sort((a, b) => a.seq - b.seq)

    // Whole groups only. One cut short at the very end is dropped; a broken one anywhere else is corruption.
    for (let i = 0; i < entries.length; i += 1) {
      const size = entries[i].batch
      if (!size) continue
      const present = Math.min(size, entries.length - i)
      for (let k = 1; k < present; k += 1) {
        if (entries[i + k].seq !== entries[i].seq + k)
          throw corrupt(`The write group at seq ${entries[i].seq} is missing entries.`)
        // Only a group's first entry carries `batch`; another header inside means a damaged size.
        if (entries[i + k].batch !== undefined)
          throw corrupt(`The write group at seq ${entries[i].seq} overlaps the one at seq ${entries[i + k].seq}.`)
      }
      if (i + size > entries.length) {
        const at = /** @type {{ name: string, offset: number }} */ (starts.get(entries[i]))
        if (at.name !== names[names.length - 1])
          throw corrupt(`A write group at seq ${entries[i].seq} is incomplete but is not in the newest journal file.`)
        keep = Math.min(keep ?? Infinity, at.offset)
        entries = entries.slice(0, i)
        break
      }
      i += size - 1
    }

    const seen = new Set()
    for (let i = 0; i < entries.length; i += 1) {
      if (i > 0 && entries[i].seq === entries[i - 1].seq)
        throw corrupt(`Duplicate seq ${entries[i].seq} in the journal.`)
      // Writes keep seq contiguous and repair only cuts the tail, so a gap means a record was lost.
      if (entries[i].seq !== i + 1)
        throw corrupt(`Journal seq ${i + 1} is missing; the next record kept is seq ${entries[i].seq}.`)
      if (seen.has(entries[i].id) && !STATE_CHANGE_TYPES.has(entries[i].type)) {
        throw corrupt(`Duplicate id ${entries[i].id} in the journal.`, { id: entries[i].id })
      }
      seen.add(entries[i].id)
    }

    // Everything kept has passed validation, so it is now safe to cut the dropped end off.
    const truncatedBytes = keep === null ? 0 : newestSize - keep
    if (repair && keep !== null && truncatedBytes > 0) truncateDurable(join(dir, names[names.length - 1]), keep)

    ids = seen
    activityIds = new Set(entries.filter((e) => e.type === 'activity').map((e) => e.id))
    lastSeq = entries.length ? entries[entries.length - 1].seq : 0
    lastFile = names.length ? names[names.length - 1] : null
    return { entries, truncatedBytes }
  }

  /** Target file: this month's, but never older than the newest existing file. */
  function targetFile() {
    const now = clock.now()
    const current = `journal-${now.toISOString().slice(0, 7)}.jsonl`
    return lastFile && lastFile > current ? lastFile : current
  }

  /**
   * Turn new entries into journal entries (seq, id, timestamp) and drop ids
   * that already exist. Writes nothing. Call `read()` first, under the lock.
   * @param {NewEntry[]} batch
   * @returns {{ entries: JournalEntry[], skipped: string[] }}
   */
  function prepare(batch) {
    const at = clock.now().toISOString()
    /** @type {JournalEntry[]} */
    const appended = []
    /** @type {string[]} */
    const skipped = []
    const batchIds = new Set()
    const batchActivities = new Set()
    let seq = lastSeq
    for (const item of batch) {
      const type = item?.type
      if (!Object.prototype.hasOwnProperty.call(ENTRY_ID_PREFIX, type)) {
        throw badWrite(`unknown entry type ${String(type)}.`, { type: String(type) })
      }
      if (typeof item.payload !== 'object' || item.payload === null)
        throw badWrite(`${type} needs a payload.`, { type })
      // Every entry brings a stable id, state changes included, so a retried write is skipped, never replayed.
      if (typeof item.id !== 'string' || !item.id.startsWith(ENTRY_ID_PREFIX[type]) || SEQ_ID.test(item.id)) {
        throw badWrite(`${type} id must start with "${ENTRY_ID_PREFIX[type]}".`, { type, id: item.id })
      }
      if (ids.has(item.id) || batchIds.has(item.id)) {
        skipped.push(item.id)
        continue
      }
      if (seq >= Number.MAX_SAFE_INTEGER) throw badWrite('the journal sequence is exhausted.')
      seq += 1
      const entry = {
        seq,
        id: item.id,
        type,
        at: item.at ?? at,
        schemaVersion: JOURNAL_SCHEMA_VERSION,
        payload: item.payload,
      }
      // Check the record exactly as it will be written, so what the reader rejects never reaches the disk.
      /** @type {JournalEntry} */
      let wire
      try {
        wire = JSON.parse(JSON.stringify(entry))
      } catch (err) {
        throw badWrite(`${entry.id} cannot be written as JSON: ${/** @type {Error} */ (err).message}`, { id: entry.id })
      }
      const problem = envelopeProblem(wire)
      if (problem) throw badWrite(`${entry.id}: ${problem}.`, { id: entry.id })
      if (wire.id !== entry.id || wire.type !== type) throw badWrite(`${entry.id} changed when written as JSON.`)
      // The reference is checked on the record as written: a payload's toJSON could otherwise point it elsewhere.
      const activityId = wire.payload.activityId
      if (type === 'pr_identity') {
        const nodeId = wire.payload.prNodeId
        const base = `pr-id:${activityId}`
        const update = typeof entry.id === 'string' && entry.id.startsWith(`${base}:details:`)
        const nodeIdOk = typeof nodeId === 'string' && nodeId !== ''
        if (
          activityId === undefined ||
          (entry.id !== base && !update) ||
          !(nodeIdOk || (update && nodeId === undefined))
        ) {
          throw badWrite(`${entry.id} needs an activityId matching its id and a prNodeId.`, { id: entry.id })
        }
        const details = wire.payload.details
        if (details !== undefined && (typeof details !== 'object' || details === null || Array.isArray(details))) {
          throw badWrite(`${entry.id}: details must be an object.`, { id: entry.id })
        }
        if (update && (!details || Object.keys(details).length === 0)) {
          throw badWrite(`${entry.id} adds details, so it needs some.`, { id: entry.id })
        }
      }
      // An award for an activity must name it, so it can never be credited without one.
      if (type === 'xp_award' && wire.payload.entryType === 'activity' && activityId === undefined) {
        throw badWrite(`${entry.id} is an activity award but names no activityId.`, { id: entry.id })
      }
      if (
        type === 'private_mark' &&
        (typeof activityId !== 'string' || !activityId || entry.id !== `private:${activityId}`)
      ) {
        throw badWrite(`${entry.id} needs an activityId matching its id.`, { id: entry.id })
      }
      const refersToActivity = ['xp_award', 'xp_correction', 'battle', 'pr_identity'].includes(type)
      if (refersToActivity && activityId !== undefined) {
        // Only an activity counts: an item or a battle with that id is not what an award is for.
        if (typeof activityId !== 'string' || (!activityIds.has(activityId) && !batchActivities.has(activityId))) {
          throw badWrite(`${entry.id} refers to ${String(activityId)}, which is not an activity in the journal yet.`, {
            id: entry.id,
            activityId,
          })
        }
      }
      batchIds.add(entry.id)
      if (type === 'activity') batchActivities.add(entry.id)
      appended.push(wire)
    }
    if (appended.length > 1) appended[0].batch = appended.length
    return { entries: appended, skipped }
  }

  /**
   * Write prepared entries in one durable append.
   * @param {JournalEntry[]} entries  from `prepare()`, with nothing appended in between
   */
  function commit(entries) {
    if (!entries.length) return
    if (entries[0].seq !== lastSeq + 1)
      throw new Error('journal.commit: entries were not prepared against the current journal')
    const file = targetFile()
    appendDurable(join(dir, file), entries.map((e) => JSON.stringify(e)).join('\n') + '\n')
    lastFile = file
    lastSeq = entries[entries.length - 1].seq
    for (const e of entries) {
      ids.add(e.id)
      if (e.type === 'activity') activityIds.add(e.id)
    }
  }

  /** prepare + commit in one step. @param {NewEntry[]} batch */
  function append(batch) {
    const { entries, skipped } = prepare(batch)
    commit(entries)
    return { appended: entries, skipped }
  }

  /** fsync the newest journal file, so what a read found there is durable before a write relies on it. */
  function syncNewest() {
    if (!lastFile || !existsSync(join(dir, lastFile))) return
    try {
      const fd = openSync(join(dir, lastFile), 'r+')
      try {
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      // The file's link too: an earlier write may have failed after its bytes but before its directory synced.
      syncDir(dir)
    } catch (err) {
      throw new CommitQuestError('CQ_UNKNOWN', 'The journal could not be synced to disk, so nothing was saved.', {
        hint: 'Check that the disk is healthy and has space, then run the command again.',
        cause: err,
        details: { file: lastFile },
      })
    }
  }

  return {
    read,
    prepare,
    syncNewest,
    commit,
    append,
    /** @param {string} id */
    has: (id) => ids.has(id),
    get lastSeq() {
      return lastSeq
    },
  }
}
