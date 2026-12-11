import test from 'node:test'
import assert from 'node:assert/strict'
import { REDACTED, redactString, redactValue } from '../../src/cli/redact.js'

test('redacts every GitHub token format', () => {
  const tokens = [
    'ghp_' + 'A1'.repeat(18),
    'gho_' + 'b'.repeat(36),
    'ghu_' + 'c'.repeat(36),
    'ghs_' + 'd'.repeat(36),
    'ghr_' + 'e'.repeat(36),
    'github_pat_' + '1'.repeat(22) + '_' + 'f'.repeat(59),
  ]
  for (const t of tokens) {
    const out = redactString(`token is ${t}.`)
    assert.ok(!out.includes(t), t.slice(0, 11))
    assert.ok(out.includes(REDACTED))
  }
})

test('redacts Authorization headers but keeps the prefix', () => {
  const out = redactString('Authorization: token abcdefghijklmnopqrstuvwxyz123')
  assert.equal(out, `Authorization: token ${REDACTED}`)
  assert.equal(redactString('Authorization: Bearer xyz.abc'), `Authorization: Bearer ${REDACTED}`)
})

test('redacts literal env secrets (GITHUB_TOKEN, GH_TOKEN)', () => {
  const env = { GITHUB_TOKEN: 'plainsecret99', GH_TOKEN: 'othersecret88', SHORT: 'abc' }
  const out = redactString('a plainsecret99 b othersecret88 c', env)
  assert.equal(out, `a ${REDACTED} b ${REDACTED} c`)
  assert.equal(redactString('abc', { GITHUB_TOKEN: 'abc' }), 'abc', 'short values are not treated as secrets')
})

test('leaves ordinary text untouched', () => {
  const s = 'Rate limit resets at 10:00. Run `commitquest sync`.'
  assert.equal(redactString(s), s)
})

test('redactValue: deep, secret-named keys, drops undefined/functions', () => {
  const out = redactValue({
    token: 'anything',
    password: 'p',
    list: ['ghp_' + 'x'.repeat(36), 1, true, null],
    nested: { authorization: 'Bearer z', ok: 'fine' },
    skip: undefined,
    fn: () => 1,
  })
  assert.deepEqual(out, {
    token: REDACTED,
    password: REDACTED,
    list: [REDACTED, 1, true, null],
    nested: { authorization: REDACTED, ok: 'fine' },
  })
})

test('CLI error output is redacted (human and --json)', async () => {
  const { run } = await import('../../src/cli/program.js')
  const { CoreError } = await import('../../src/core-contract.js')
  const secret = 'ghp_' + 'Z9'.repeat(18)
  const failing = {
    config: { get: async () => undefined, set: async () => {} },
    character: {
      get: async () => {
        throw new CoreError('NETWORK', `request failed: Authorization: token ${secret}`)
      },
    },
  }
  for (const args of [['profile'], ['profile', '--json']]) {
    let out = ''
    const sink = { write: (s) => ((out += s), true) }
    const code = await run(args, {
      stdout: sink,
      stderr: sink,
      isTTY: false,
      env: { NO_COLOR: '1' },
      core: /** @type {any} */ (failing),
      hooks: false,
    })
    assert.equal(code, 4)
    assert.ok(!out.includes(secret), `${args.join(' ')} leaked the token`)
    assert.match(out, /\[REDACTED\]/)
  }
})

test('toErrorDTO keeps the engine CQ_* code when the adapter supplies it', async () => {
  const { describeError, toErrorDTO } = await import('../../src/ui/errors.js')
  const { CoreError } = await import('../../src/core-contract.js')
  const id = (s) => s
  const precise = toErrorDTO(
    describeError(new CoreError('AUTH_REQUIRED', 'bad token', { engineCode: 'CQ_AUTH_INVALID' })),
    id,
    id,
  )
  assert.equal(precise.code, 'CQ_AUTH_INVALID')
  assert.equal(precise.exitCode, 2)
  assert.equal(toErrorDTO(describeError(new CoreError('AUTH_REQUIRED', 'x')), id, id).code, 'CQ_AUTH_MISSING')
  assert.equal(toErrorDTO(describeError(new Error('boom')), id, id).code, 'CQ_UNKNOWN')
})

test('toErrorDTO ignores an unknown engineCode and scrubs details', async () => {
  const { describeError, toErrorDTO } = await import('../../src/ui/errors.js')
  const { CoreError } = await import('../../src/core-contract.js')
  const id = (s) => s
  const typo = toErrorDTO(describeError(new CoreError('NETWORK', 'x', { engineCode: 'CQ_NETWROK' })), id, id)
  assert.equal(typo.code, 'CQ_NETWORK', 'garbage engineCode falls back to the mapping')
  const secret = 'ghp_' + 'Q7'.repeat(18)
  const err = new CoreError('RATE_LIMITED', 'x', {
    retryAfter: 60,
    details: { url: `https://api.github.com?access_token=${secret}`, token: secret },
  })
  const dto = toErrorDTO(describeError(err), id, (v) => /** @type {object} */ (redactValue(v)))
  assert.ok(!JSON.stringify(dto).includes(secret), 'details are scrubbed')
  assert.equal(dto.details.retryAfter, 60)
  assert.equal(dto.details.token, REDACTED)
})

test('toErrorDTO refuses to run without a details redactor', async () => {
  const { describeError, toErrorDTO } = await import('../../src/ui/errors.js')
  const d = describeError(new Error('x'))
  assert.throws(() => /** @type {any} */ (toErrorDTO)(d, (s) => s), TypeError)
})
