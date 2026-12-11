import test from 'node:test'
import assert from 'node:assert/strict'
import { CommitQuestError, EXIT_CODES, ErrorCode, isCommitQuestError } from '../../src/shared/errors.js'

// Shared engine error contract (docs/PRD.md §13).
test('EXIT_CODES match PRD §13', () => {
  const expected = {
    CQ_USAGE: 2,
    CQ_NOT_INITIALIZED: 5,
    CQ_ALREADY_INITIALIZED: 5,
    CQ_AUTH_MISSING: 3,
    CQ_AUTH_INVALID: 3,
    CQ_SCOPE_MISSING: 3,
    CQ_RATE_LIMIT: 4,
    CQ_NETWORK: 4,
    CQ_GITHUB_ERROR: 4,
    CQ_DATA_CORRUPT: 6,
    CQ_SCHEMA_MIGRATION: 6,
    CQ_CONTENT_INVALID: 1,
    CQ_LOCKED: 1,
    CQ_STATE_CONFLICT: 1,
    CQ_NOT_FOUND: 1,
    CQ_CANCELLED: 130,
    CQ_UNKNOWN: 1,
  }
  assert.deepEqual({ ...EXIT_CODES }, expected)
  assert.deepEqual(Object.keys(ErrorCode).sort(), Object.keys(expected).sort())
})

test('CommitQuestError derives exitCode; unknown code falls back', () => {
  const e = new CommitQuestError('CQ_AUTH_MISSING', 'no token', { hint: 'h' })
  assert.equal(e.exitCode, 3)
  assert.equal(e.hint, 'h')
  assert.equal(new CommitQuestError(/** @type {any} */ ('NOPE'), 'x').code, 'CQ_UNKNOWN')
  assert.ok(isCommitQuestError({ code: 'CQ_LOCKED', message: 'x', exitCode: EXIT_CODES.CQ_LOCKED }), 'duck-typed')
  assert.ok(!isCommitQuestError({ code: 'CQ_LOCKED' }), 'a code alone is not an error callers can read')
  assert.ok(!isCommitQuestError({ code: 'CQ_LOCKED', message: 'x', exitCode: 99 }), 'exit code must match the code')
  assert.ok(!isCommitQuestError(new Error('x')))
})
