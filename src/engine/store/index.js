// @ts-check
/**
 * Crash-safe store: journal + snapshot + lock + migrations (DATA_MODELS.md §3.6).
 *
 *   const store = openStore({ dataDir })
 *   const { state } = store.load();                        // read, no lock
 *   await store.write([{ type: 'activity', id: 'act:…', payload }])
 *   // setId: made once per change and kept for its retries, never derived from the values
 *   await store.transaction(async (state) => ({ entries, set: { character }, setId }))
 *
 * Write protocol, all inside the lock:
 *   1. lock  2. load  3. fold the new entries (validates them)
 *   4. repair (truncate a dropped tail, back up before migrating), sync the journal, append (fsync)
 *   5. snapshot (atomic, keeps .bak)  6. unlock
 * A write refused in 3 leaves the data folder exactly as it found it.
 * A crash anywhere before step 5 is recovered on the next load by replaying
 * the journal tail; ids make re-running the same write a no-op.
 *
 * Recovery order for the snapshot: state.json → state.json.bak → full replay
 * of the journal. Damaged snapshots are moved aside (`.corrupt-<time>-<id>`) on
 * the next write, never deleted, and only once a write can go ahead: a store
 * that has nothing to rebuild from refuses the write and leaves them in place.
 *
 * Before the append, the writer checks that it still owns the lock, so a
 * transaction that outlived its lock writes nothing.
 */
import { existsSync, mkdirSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { dirname, join, resolve, sep } from 'node:path'
import { CommitQuestError } from '../../shared/errors.js'
import { SETTABLE, STATE_SCHEMA_VERSION, emptyState, foldEntries } from './fold.js'
import { copyFileAtomic, syncDir } from './fsx.js'
import { createJournal } from './journal.js'
import { acquireLock } from './lock.js'
import { MIGRATIONS } from './migrations/index.js'
import { runMigrations } from './migrations.js'
import { STATE_FILE, quarantine, readSnapshots, replayProblem, writeSnapshot } from './snapshot.js'

export { emptyState, foldEntries, derivedView } from './fold.js'
export { STALE_LOCK_MS } from './lock.js'

/**
 * @typedef {import('./fold.js').StoreState} StoreState
 * @typedef {import('./journal.js').NewEntry} NewEntry
 * @typedef {import('./journal.js').JournalEntry} JournalEntry
 * @typedef {{
 *   source: 'snapshot'|'backup'|'journal'|'empty',
 *   replayed: number,
 *   truncatedBytes: number,
 *   damaged: { file: string, problem: string }[],
 *   quarantined: string[],
 *   migratedFrom: number[],
 * }} Recovery
 * `setId` is the caller's stable operation id for a `set`: made once per change, reused only to retry it.
 * @typedef {{ entries?: NewEntry[], set?: { character?: object, streak?: object, coverage?: object },
 *   setId?: string }} WritePlan
 */

/**
 * @param {{
 *   dataDir: string,
 *   clock?: { now(): Date },
 *   staleLockMs?: number,
 *   migrations?: readonly import('./migrations.js').Migration[],
 *   schemaVersion?: number,
 *   hooks?: { afterAppend?: () => void, beforeSnapshot?: () => void, beforeSnapshotRename?: () => void },
 * }} options
 */
export function openStore({
  dataDir: dataDirOption,
  clock = { now: () => new Date() },
  staleLockMs,
  migrations = MIGRATIONS,
  schemaVersion = STATE_SCHEMA_VERSION,
  hooks = {},
}) {
  // One absolute, normalized path for every operation. Passed raw, `a/link/../b` is resolved by the OS through the
  // symlink for mkdir and readdir, but lexically by join for the lock and the files, so the two could differ.
  const dataDir = resolve(dataDirOption)
  const journal = createJournal({ dir: dataDir, clock })

  /** A new state at the schema this store runs: the empty one, taken through the configured migrations. */
  const freshState = () => runMigrations(emptyState(), migrations, schemaVersion).state

  /** Schema marks (`set:migration:<v>`) are the store's own; nothing else may write that id. */
  const SCHEMA_MARK = /^set:migration:(\d+)$/
  /**
   * Replay the whole journal the way it was written. Entries before a schema mark are shaped for the older schema,
   * so they fold onto the base empty state, and each mark first runs the migrations up to its version; the result
   * is then migrated to the schema this store runs. Folding old entries onto an already-migrated state would keep
   * old-shaped values under the new label.
   * @param {JournalEntry[]} list @returns {StoreState}
   */
  const replayJournal = (list) => {
    let state = emptyState()
    let from = 0
    list.forEach((entry, i) => {
      const mark = entry.type === 'state_set' ? SCHEMA_MARK.exec(entry.id) : null
      if (mark && Number(mark[1]) > state.schemaVersion) {
        state = runMigrations(foldEntries(list.slice(from, i), state), migrations, Number(mark[1])).state
        from = i
      }
    })
    return runMigrations(foldEntries(list.slice(from), state), migrations, schemaVersion).state
  }

  /**
   * Read the current state. With `repair` (only inside the transaction, lock held), also truncate a partial
   * journal line and back up before migrating. Damaged snapshots are only listed: the transaction moves them
   * aside once its write has committed, so a refused write leaves the data folder as it found it.
   * @param {{ repair?: boolean }} [options]
   * @returns {{ state: StoreState|null, recovery: Recovery, migratedSet: Record<string, unknown>, journalSchema: number }}
   */
  function readState({ repair = false } = {}) {
    // Snapshot first: a writer that finishes between the two reads can only leave the snapshot behind the
    // journal (replayed below), never ahead of it.
    const { candidates, damaged } = readSnapshots(dataDir)
    const { entries, truncatedBytes } = journal.read({ repair })
    // The journal records the newest schema that has written to it (see transaction). A store that understands
    // less must refuse it even with no snapshot to say so: replaying it would take newer-shaped values in under
    // the older label.
    const journalSchema = entries.reduce((max, e) => {
      const m = e.type === 'state_set' ? SCHEMA_MARK.exec(e.id) : null
      return m ? Math.max(max, Number(m[1])) : max
    }, 1)
    if (journalSchema > schemaVersion) {
      throw new CommitQuestError(
        'CQ_SCHEMA_MIGRATION',
        `Saved data is schema ${journalSchema}; this CommitQuest understands up to ${schemaVersion}.`,
        {
          hint: 'Your data was not changed. Update CommitQuest or run `commitquest doctor`.',
          details: { from: journalSchema, target: schemaVersion },
        },
      )
    }
    /** Settable fields the journal has written: only those can be checked against it. */
    const setKeys = [
      ...new Set(entries.flatMap((e) => (e.type === 'state_set' ? Object.keys(e.payload.values ?? {}) : []))),
    ]
    /** @param {string[]} list */
    const sorted = (list) => [...list].sort()
    /**
     * Every fact the journal records, by identity and count, and nothing a migration may add (a field on items,
     * a new slot): XP, counters, items and their quantities, equipped items, achievements, quest claims, buffs and
     * battles. Settable values are compared only when no migration ran, since a migration may reshape them.
     * @param {StoreState} s @param {boolean} withSet
     */
    const journalFacts = (s, withSet) => ({
      xp: s.xp.total,
      counters: s.counters,
      battles: { counters: s.battles.counters, recent: s.battles.recent.map((b) => b.id ?? null) },
      items: sorted(s.inventory.items.map((i) => JSON.stringify([i.itemId, i.quantity]))),
      equipped: sorted(
        Object.entries(s.inventory.equipped).flatMap(([slot, item]) => (item ? [`${slot}=${item}`] : [])),
      ),
      achievements: sorted(s.achievements.unlocked.map((a) => a.id)),
      quests: sorted(s.quests.claims.map((q) => JSON.stringify([q.questId, q.periodKey]))),
      buffs: sorted(s.buffs.map((b) => b.id)),
      set: withSet ? Object.fromEntries(setKeys.map((k) => [k, /** @type {any} */ (s)[k] ?? null])) : null,
    })
    /** @type {StoreState | null | undefined} */
    let rebuilt
    /** The journal replayed from the start, or null when it can't be. */
    const rebuild = () => {
      if (rebuilt !== undefined) return rebuilt
      try {
        rebuilt = replayJournal(entries)
      } catch (err) {
        if (/** @type {any} */ (err)?.code !== 'CQ_DATA_CORRUPT') throw err
        rebuilt = null
      }
      return rebuilt
    }
    /** @type {Recovery} */
    const recovery = { source: 'empty', replayed: 0, truncatedBytes, damaged, quarantined: [], migratedFrom: [] }

    for (const candidate of candidates) {
      if (candidate.state.meta.lastSeq > journal.lastSeq) {
        damaged.push({
          file: candidate.file,
          problem: `ahead of the journal (${candidate.state.meta.lastSeq} > ${journal.lastSeq})`,
        })
        continue
      }
      // A step that fails on this snapshot's data is this snapshot's problem: the next candidate or a full replay
      // goes through the same migration with other input. Data newer than this build, or a missing migration,
      // fails the same way for every candidate, so it stops the load.
      let migratedCandidate
      try {
        migratedCandidate = runMigrations(candidate.state, migrations, schemaVersion)
      } catch (err) {
        if (!(/** @type {any} */ (err)?.details?.stepFailed)) throw err
        damaged.push({ file: candidate.file, problem: /** @type {Error} */ (err).message })
        continue
      }
      const { state, applied } = migratedCandidate
      const unusable = replayProblem(state)
      if (unusable) {
        damaged.push({ file: candidate.file, problem: unusable })
        continue
      }
      // A snapshot that passes the shape checks can still be wrong (an XP total no award history adds up to):
      // it is used only if the journal tail replays onto it, otherwise the next candidate or a full replay is.
      const tail = entries.filter((e) => e.seq > state.meta.lastSeq)
      // The journal is the truth for every fact it records (PRD: rebuild from journal equals snapshot). A snapshot
      // that disagrees on one is wrong even at the journal's tip, so it is not used. A journal that can't replay
      // from the start leaves nothing to compare. The snapshot is untrusted input: anything that goes wrong while
      // replaying onto it or comparing it marks it damaged, so recovery moves on instead of failing the load.
      const truth = rebuild()
      const migrated = applied.length > 0
      let folded
      try {
        folded = foldEntries(tail, state)
        if (truth && !isDeepStrictEqual(journalFacts(folded, !migrated), journalFacts(truth, !migrated))) {
          damaged.push({ file: candidate.file, problem: 'it does not match the journal' })
          continue
        }
      } catch (err) {
        damaged.push({
          file: candidate.file,
          problem: `the journal does not replay onto it: ${/** @type {Error} */ (err).message}`,
        })
        continue
      }
      // A migration may reshape settable values the journal holds in their old shape. The next write journals the
      // migrated values, so a later replay of the journal gives the same state.
      /** @type {Record<string, unknown>} */
      const migratedSet = {}
      if (migrated && truth) {
        for (const key of SETTABLE) {
          const value = /** @type {any} */ (folded)[key] ?? null
          if (!isDeepStrictEqual(value, /** @type {any} */ (truth)[key] ?? null)) migratedSet[key] = value
        }
      }
      if (applied.length && repair) {
        // The rollback copy must be durable before the migrated state is committed: staged, synced and renamed.
        // This runs before the journal append, so a failure here leaves everything as it was.
        const backup = `${STATE_FILE}.bak.${applied[0]}`
        try {
          copyFileAtomic(join(dataDir, candidate.file), join(dataDir, backup))
        } catch (err) {
          throw new CommitQuestError(
            'CQ_SCHEMA_MIGRATION',
            `The backup taken before upgrading the save data (${backup}) could not be written, so nothing was saved.`,
            { hint: 'Check the disk and the data folder permissions, then try again.', cause: err },
          )
        }
      }
      recovery.migratedFrom = applied
      recovery.source = candidate.file === STATE_FILE ? 'snapshot' : 'backup'
      recovery.replayed = tail.length
      return { state: folded, recovery, migratedSet, journalSchema }
    }

    if (entries.length === 0) {
      if (damaged.length) {
        throw new CommitQuestError(
          'CQ_DATA_CORRUPT',
          'Saved game data is damaged and there is no journal to rebuild it from.',
          {
            hint: 'Run `commitquest init --overwrite` to start over.',
            details: { damaged },
          },
        )
      }
      return { state: null, recovery, migratedSet: {}, journalSchema }
    }
    recovery.source = 'journal'
    recovery.replayed = entries.length
    return { state: replayJournal(entries), recovery, migratedSet: {}, journalSchema }
  }

  /**
   * Load the current state. Read-only: it takes no lock and never changes the data folder. Because it takes no
   * lock, it can see a write whose fsync has not finished; if that fsync then fails, the write is cut back off
   * and the next load no longer shows it. Use it to display state, and decide what to write inside a transaction.
   */
  const load = () => {
    const { state, recovery } = readState()
    return { state, recovery }
  }

  /**
   * Make the data folder's path durable: fsync every ancestor directory, so a power loss can't unlink a folder
   * holding an acknowledged save. Done once per store, whether or not this run created the folders, so a retry
   * (even in a new process) after a failed sync still completes it. A directory that holds a link this save
   * created must sync, or the save fails. Above those, an ancestor we can't open (EACCES, EPERM) is not one we
   * created, so its durability is not ours to establish. Known limit: a retry in a new process can't tell which
   * folders the failed first save created, so it excuses an unreadable parent too.
   * @param {string | undefined} createdDir  the first directory this save created, from mkdirSync
   */
  let pathDurable = false
  function syncPath(createdDir) {
    if (pathDurable) return
    const createdUnder = createdDir ? dirname(resolve(createdDir)) : null
    try {
      for (let dir = dirname(resolve(dataDir)); ; dir = dirname(dir)) {
        const holdsCreatedLink = createdUnder !== null && (dir === createdUnder || dir.startsWith(createdUnder + sep))
        try {
          syncDir(dir)
        } catch (err) {
          const code = /** @type {any} */ (err)?.code
          if (holdsCreatedLink || (code !== 'EACCES' && code !== 'EPERM')) throw err
        }
        if (dirname(dir) === dir) break
      }
    } catch (err) {
      throw new CommitQuestError('CQ_UNKNOWN', 'The data folder could not be synced to disk, so nothing was saved.', {
        hint: 'Check that the disk is healthy and the folder is writable, then run the command again.',
        cause: err,
      })
    }
    pathDurable = true
  }

  /**
   * Run `fn` under the lock and persist what it returns.
   * @param {(state: StoreState|null) => WritePlan | void | Promise<WritePlan | void>} fn
   */
  async function transaction(fn) {
    // Owner-only: the folder holds activity history and privacy marks, not for other local accounts to read.
    syncPath(mkdirSync(dataDir, { recursive: true, mode: 0o700 }))
    const release = acquireLock(dataDir, { clock, staleMs: staleLockMs })
    try {
      const { state, recovery, migratedSet, journalSchema } = readState()
      const plan = (await fn(state ? structuredClone(state) : null)) ?? {}
      const set = plan.set ?? {}
      const refuse = (/** @type {string} */ message) =>
        new CommitQuestError('CQ_STATE_CONFLICT', `Refusing an invalid write: ${message}`, {
          hint: 'Nothing was saved. This is a bug in the caller; please report it.',
        })
      if (typeof set !== 'object' || set === null || Array.isArray(set)) throw refuse('set must be an object.')
      for (const entry of plan.entries ?? []) {
        if (typeof entry?.id === 'string' && entry.id.startsWith('set:migration:')) {
          throw refuse(`${entry.id} is reserved for the store's schema migrations.`)
        }
      }
      for (const key of Object.keys(set)) if (!SETTABLE.includes(key)) throw refuse(`cannot set "${key}".`)
      // `set` is journaled and snapshotted as JSON, so it must survive JSON unchanged, checked before any write.
      let json
      try {
        json = JSON.parse(JSON.stringify(set))
      } catch (err) {
        throw refuse(`set cannot be written as JSON: ${/** @type {Error} */ (err).message}`)
      }
      if (!isDeepStrictEqual(json, set)) throw refuse('set does not survive JSON unchanged.')

      // A `set` is journaled with the facts it goes with, in the same group, so a crash after the append
      // replays it too instead of keeping the old character, streak or coverage.
      // Settable values a migration reshaped are journaled once per schema version (see readState), before the
      // caller's entries, so a change the caller makes in this same write is applied after them and wins. The
      // entry is written by the first write at a schema newer than the journal's, even with nothing reshaped, so
      // the journal itself says which schema its later entries are shaped for, and an older store refuses it.
      /** @type {NewEntry[]} */
      const planned = []
      if (Object.keys(migratedSet).length || schemaVersion > journalSchema) {
        planned.push({ type: 'state_set', id: `set:migration:${schemaVersion}`, payload: { values: migratedSet } })
      }
      planned.push(...(plan.entries ?? []))
      if (Object.keys(set).length) {
        // A stable id, never a counter, and never derived from the values: the caller's operation id, made once
        // per change and reused only to retry it. Values can't identify a change (A, then B, then A again must
        // all apply), and a retry of an older change is skipped instead of replayed over a newer one.
        if (typeof plan.setId !== 'string' || !plan.setId) {
          throw refuse('a set needs a setId, the stable id of the operation, reused only when retrying it.')
        }
        const id = `set:op:${plan.setId}`
        planned.push({ type: 'state_set', id, payload: { values: json } })
      }
      const { entries: appended, skipped } = journal.prepare(planned)
      let next
      try {
        next = foldEntries(appended, state ?? freshState()) // validate before anything reaches disk
      } catch (err) {
        if (/** @type {any} */ (err)?.code !== 'CQ_DATA_CORRUPT') throw err
        throw new CommitQuestError(
          'CQ_STATE_CONFLICT',
          `Refusing an invalid write: ${/** @type {Error} */ (err).message}`,
          {
            hint: 'Nothing was saved. This is a bug in the caller; please report it.',
            details: /** @type {any} */ (err).details,
          },
        )
      }
      release.assertOwned() // the callback may have outlived the lock
      // The write goes ahead, so only now does recovery change files: a refused write leaves them as they were.
      if (recovery.truncatedBytes > 0 || recovery.migratedFrom.length) readState({ repair: true })
      // A crashed writer can leave a complete group that never reached fsync. This write may skip its ids and
      // report success, so it is made durable before anything is acknowledged.
      journal.syncNewest()
      journal.commit(appended)
      hooks.afterAppend?.()

      // Past the commit point: a damaged snapshot is about to be replaced, so only now is it moved aside.
      for (const { file } of recovery.damaged) {
        if (existsSync(join(dataDir, file))) recovery.quarantined.push(quarantine(dataDir, file, clock.now()))
      }

      const now = clock.now().toISOString()
      next.meta.createdAt ??= now
      next.meta.updatedAt = now

      hooks.beforeSnapshot?.()
      writeSnapshot(dataDir, next, { beforeRename: hooks.beforeSnapshotRename })
      return { state: next, appended, skipped, recovery }
    } finally {
      release()
    }
  }

  return {
    load,
    transaction,
    /** @param {NewEntry[]} entries @param {WritePlan['set']} [set] @param {string} [setId] */
    write: (entries, set, setId) => transaction(() => ({ entries, set, setId })),
    /** Read every journal entry (no repair). */
    entries: () => journal.read().entries,
  }
}
