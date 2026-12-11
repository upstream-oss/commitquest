// @ts-check
/**
 * Sequential snapshot migrations (DATA_MODELS.md §8).
 *
 * Each migration is `{ from, to, migrate(state) }` with `to === from + 1`,
 * listed in ./migrations/index.js. They run in order before the state is
 * used; the caller backs up `state.json` to `state.json.bak.<from>` first.
 *
 * Migrations change the snapshot's shape only. Awards live in the journal,
 * which migrations never touch. A migration that changes the XP total, the
 * award count or the replay cursor (`meta.lastSeq` and its fingerprint) is
 * rejected: moving the cursor would replay awards the snapshot already holds.
 */
import { CommitQuestError } from '../../shared/errors.js'

/** @typedef {{ from: number, to: number, migrate: (state: any) => any }} Migration */

/**
 * `details.stepFailed` marks a failure of a migration step on this particular state (it threw, or returned a
 * state that breaks the rules below). Without it the failure is about the build: data newer than it understands,
 * or no migration for a version. Recovery may try other input for the first kind, never for the second.
 * @param {string} message @param {object} [details]
 */
const failed = (message, details) =>
  new CommitQuestError('CQ_SCHEMA_MIGRATION', message, {
    hint: 'Your data was not changed. Update CommitQuest or run `commitquest doctor`.',
    details,
  })

/**
 * @param {any} state
 * @param {readonly Migration[]} migrations
 * @param {number} target  schema version this build understands
 * @returns {{ state: any, applied: number[] }}  `applied` lists each `from` version that ran
 */
export function runMigrations(state, migrations, target) {
  const from = state.schemaVersion
  if (from > target)
    throw failed(`Saved data is schema ${from}; this CommitQuest understands up to ${target}.`, { from, target })
  /** @type {number[]} */
  const applied = []
  let current = structuredClone(state)
  while (current.schemaVersion < target) {
    const version = current.schemaVersion
    const step = migrations.find((m) => m.from === version)
    if (!step || step.to !== version + 1) throw failed(`No migration from schema ${version}.`, { from: version })
    const before = {
      xp: current.xp?.total,
      awards: current.counters?.xpAwards,
      lastSeq: current.meta?.lastSeq,
      fingerprint: current.derivedFingerprint,
    }
    let next
    try {
      next = step.migrate(structuredClone(current))
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      throw failed(`Migration ${version} → ${step.to} failed: ${reason}`, {
        from: version,
        stepFailed: true,
      })
    }
    if (!next || next.schemaVersion !== step.to)
      throw failed(`Migration ${version} → ${step.to} did not set schemaVersion.`, { from: version, stepFailed: true })
    if (next.xp?.total !== before.xp || next.counters?.xpAwards !== before.awards) {
      throw failed(`Migration ${version} → ${step.to} changed awarded XP.`, { from: version, stepFailed: true })
    }
    if (next.meta?.lastSeq !== before.lastSeq || next.derivedFingerprint !== before.fingerprint) {
      throw failed(`Migration ${version} → ${step.to} moved the journal cursor.`, { from: version, stepFailed: true })
    }
    applied.push(version)
    current = next
  }
  return { state: current, applied }
}
