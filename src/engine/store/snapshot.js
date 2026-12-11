// @ts-check
/**
 * `state.json` snapshot (DATA_MODELS.md §4): written atomically, with the
 * previous good copy kept as `state.json.bak`. Reading picks the first valid
 * candidate; a damaged file is reported, and moved aside only on repair.
 *
 * A file that cannot be read (as opposed to one that was read and is invalid)
 * stops the load: it may be perfectly good, so it is never treated as damaged.
 */
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CommitQuestError } from '../../shared/errors.js'
import { STATE_SCHEMA_VERSION } from './fold.js'
import { copyFileAtomic, renameWithRetry, writeFileAtomic } from './fsx.js'

export const STATE_FILE = 'state.json'
export const BACKUP_FILE = 'state.json.bak'

/** @typedef {import('./fold.js').StoreState} StoreState */

/** @param {unknown} v */
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * The fields the journal fold reads and writes. A snapshot that lacks them would
 * make replay throw, so it must not win over a good backup.
 * @param {any} s @returns {string|null}
 */
export function replayProblem(s) {
  if (!isObject(s.inventory) || !Array.isArray(s.inventory.items) || !isObject(s.inventory.equipped))
    return 'bad inventory'
  if (!isObject(s.achievements) || !Array.isArray(s.achievements.unlocked)) return 'bad achievements'
  if (!isObject(s.quests) || !Array.isArray(s.quests.claims)) return 'bad quests'
  if (!Array.isArray(s.buffs)) return 'bad buffs'
  if (
    !isObject(s.battles) ||
    !Array.isArray(s.battles.recent) ||
    !isObject(s.battles.counters) ||
    !Number.isInteger(s.battles.counters.won) ||
    !Number.isInteger(s.battles.counters.lost)
  )
    return 'bad battles'
  if (!isObject(s.counters) || !Number.isInteger(s.counters.activityEvents) || !Number.isInteger(s.counters.xpAwards))
    return 'bad counters'
  // Members too: recovery compares them with the journal, and replay extends them.
  const str = (/** @type {unknown} */ v) => typeof v === 'string'
  if (
    !s.inventory.items.every((i) => isObject(i) && str(i.itemId) && Number.isSafeInteger(i.quantity) && i.quantity > 0)
  )
    return 'bad inventory items'
  if (!Object.values(s.inventory.equipped).every((v) => v === null || str(v))) return 'bad equipped items'
  if (!s.achievements.unlocked.every((a) => isObject(a) && str(a.id))) return 'bad achievements'
  if (!s.quests.claims.every((q) => isObject(q) && str(q.questId) && str(q.periodKey))) return 'bad quest claims'
  if (!s.buffs.every((b) => isObject(b) && str(b.id))) return 'bad buffs'
  if (!s.battles.recent.every(isObject)) return 'bad battles'
  return null
}

/** Minimal structural check until ADR-007's schema lands. @param {any} s */
export function snapshotProblem(s) {
  if (!isObject(s)) return 'not an object'
  if (!Number.isInteger(s.schemaVersion) || s.schemaVersion < 1) return 'bad schemaVersion'
  if (!isObject(s.meta) || !Number.isInteger(s.meta.lastSeq) || s.meta.lastSeq < 0) return 'bad meta.lastSeq'
  if (s.derivedFingerprint !== `journal:${s.meta.lastSeq}`) return 'fingerprint does not match lastSeq'
  if (!isObject(s.xp) || !Number.isSafeInteger(s.xp.total) || s.xp.total < 0) return 'bad xp'
  for (const key of ['inventory', 'achievements', 'quests', 'battles', 'counters']) {
    if (typeof s[key] !== 'object' || s[key] === null) return `missing ${key}`
  }
  // Older schemas are shaped by their migrations; the migrated state is checked again after they run.
  return s.schemaVersion === STATE_SCHEMA_VERSION ? replayProblem(s) : null
}

/**
 * Read a snapshot file. `null` means it does not exist; anything else that stops
 * the read is thrown, since the file may be fine.
 * @param {string} path
 * @returns {string|null}
 */
function readText(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return null
    throw new CommitQuestError('CQ_UNKNOWN', `Could not read ${path}. Nothing was changed.`, {
      hint: 'Check the file permissions and the disk, then try again.',
      cause: err,
    })
  }
}

/**
 * @param {string} dir
 * @returns {{ candidates: { file: string, state: StoreState }[], damaged: { file: string, problem: string }[] }}
 */
export function readSnapshots(dir) {
  const candidates = []
  const damaged = []
  for (const file of [STATE_FILE, BACKUP_FILE]) {
    const text = readText(join(dir, file))
    if (text === null) continue
    let state
    try {
      state = JSON.parse(text)
    } catch {
      damaged.push({ file, problem: 'not valid JSON' })
      continue
    }
    const problem = snapshotProblem(state)
    if (problem) damaged.push({ file, problem })
    else candidates.push({ file, state })
  }
  return { candidates, damaged }
}

/**
 * Keep the current snapshot as `.bak` (when it is valid), then replace it atomically.
 * The backup is staged and renamed, so a failed copy leaves the old backup alone,
 * and a failure to write it stops the save instead of being ignored.
 * @param {string} dir @param {StoreState} state
 * @param {{ beforeRename?: () => void }} [options]
 */
export function writeSnapshot(dir, state, options) {
  const path = join(dir, STATE_FILE)
  const current = readText(path)
  if (current !== null) {
    let valid = false
    try {
      valid = !snapshotProblem(JSON.parse(current))
    } catch {
      /* a damaged current snapshot is not worth keeping as the backup */
    }
    if (valid) copyFileAtomic(path, join(dir, BACKUP_FILE))
  }
  writeFileAtomic(path, JSON.stringify(state, null, 2) + '\n', options)
}

/**
 * Move a damaged snapshot aside so it can be inspected, never deleted. The name
 * carries a random suffix, so two repairs in the same instant keep both files.
 * @param {string} dir @param {string} file @param {Date} now
 */
export function quarantine(dir, file, now) {
  const stamp = now.toISOString().replace(/[:.]/g, '-')
  const target = `${file}.corrupt-${stamp}-${randomBytes(3).toString('hex')}`
  renameWithRetry(join(dir, file), join(dir, target))
  return target
}
