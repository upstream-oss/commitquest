import test from 'node:test'
import assert from 'node:assert/strict'
import { runBin } from '../support/run-bin.js'

test('--version prints the version, exit 0', () => {
  const r = runBin(['--version'])
  assert.equal(r.code, 0)
  assert.match(r.stdout, /^\d+\.\d+\.\d+/)
})

test('help lists every command with examples', () => {
  const r = runBin(['--help'])
  assert.equal(r.code, 0)
  for (const c of [
    'init',
    'login',
    'logout',
    'sync',
    'profile',
    'watch',
    'battle',
    'inventory',
    'quests',
    'achievements',
    'config',
    'demo',
  ]) {
    assert.match(r.stdout, new RegExp(`\\b${c}\\b`))
  }
  assert.match(r.stdout, /Examples:/)
})

test('profile renders the sheet when piped (static, no ANSI)', () => {
  const r = runBin(['profile'])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /Full Stack Ranger/)
  assert.doesNotMatch(r.stdout, /\x1b\[/)
})

test('profile --json returns the envelope', () => {
  const r = runBin(['profile', '--json'])
  const j = JSON.parse(r.stdout)
  assert.equal(j.ok, true)
  assert.equal(j.data.level, 12)
  assert.equal(j.error, null)
})

test('unknown command suggests the nearest, exit 1', () => {
  const r = runBin(['profle'])
  assert.equal(r.code, 1)
  assert.match(r.stderr, /Unknown command 'profle'\. Did you mean 'profile'\?/)
})

test('core errors map to spec exit codes, human and JSON', () => {
  for (const [code, exit, text] of [
    ['AUTH_REQUIRED', 2, /commitquest login/],
    ['RATE_LIMITED', 3, /12 minutes/],
    ['NETWORK', 4, /reach GitHub/],
    ['NOT_FOUND', 5, /./],
    ['INVALID_STATE', 6, /sync/],
    ['UNKNOWN', 1, /--debug/],
  ]) {
    const r = runBin(['profile'], { env: { CQ_MOCK_ERROR: code } })
    assert.equal(r.code, exit, code)
    assert.match(r.stderr, text)
    assert.doesNotMatch(r.stderr, /at .*\.js:\d+/, 'no stack without --debug')
    const j = JSON.parse(runBin(['profile', '--json'], { env: { CQ_MOCK_ERROR: code } }).stdout)
    assert.equal(j.ok, false)
    assert.equal(j.error.exitCode, exit, code)
  }
})

test('--debug shows code and stack', () => {
  const r = runBin(['profile', '--debug'], { env: { CQ_MOCK_ERROR: 'NETWORK' } })
  assert.match(r.stderr, /code: NETWORK {2}exit: 4/)
})

test('sync (piped): one plain line per step, summary, exit 0', () => {
  const r = runBin(['sync'], { env: { CQ_MOCK_STEP_MS: '5' } })
  assert.equal(r.code, 0, r.stderr)
  const steps = r.stdout.split('\n').filter((l) => l.startsWith('✔ '))
  assert.equal(steps.length, 6)
  assert.equal(steps[1], '✔ Fetching commits...                       128 commits')
  assert.match(r.stdout, /Sync complete/)
})

test('sync failure shows ✖ on the failing step and the error block', () => {
  const r = runBin(['sync'], { env: { CQ_MOCK_STEP_MS: '5', CQ_MOCK_ERROR: 'RATE_LIMITED' } })
  assert.equal(r.code, 3)
  assert.match(r.stdout, /✖ Fetching pull requests\.\.\./)
  assert.match(r.stderr, /Rate limit reached[\s\S]*Try again in 12 minutes/)
})

test('watch piped prints every event once, no prompts', () => {
  const r = runBin(['watch'])
  assert.equal(r.code, 0, r.stderr)
  assert.equal((r.stdout.match(/ ● /g) ?? []).length, 5)
  assert.match(r.stdout, /Run `commitquest battle` to fight it/)
})

test('battle piped prints log + result; unknown id exits 5; --json has the result', () => {
  const r = runBin(['battle'])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /▸ git merge main {3}-160 {2}FINAL BLOW/)
  assert.match(r.stdout, /★ VICTORY ★/)
  assert.equal(runBin(['battle', 'nope']).code, 5)
  const j = JSON.parse(runBin(['battle', '--json']).stdout)
  assert.equal(j.data.result.victory, true)
  assert.equal(j.data.boss.name, 'Null Pointer Phantom')
})

test('inventory / quests / achievements piped + json', () => {
  assert.match(runBin(['inventory']).stdout, /Bag \(5\)/)
  assert.match(runBin(['quests']).stdout, /Active \(3\)[\s\S]*Done \(2\)/)
  assert.match(runBin(['achievements']).stdout, /7\/24 unlocked/)
  assert.equal(JSON.parse(runBin(['inventory', '--json']).stdout).data.bag.length, 5)
  assert.equal(JSON.parse(runBin(['quests', '--json', '--status', 'done']).stdout).data.length, 2)
  assert.equal(JSON.parse(runBin(['achievements', '--json']).stdout).data.length, 24)
  const bad = runBin(['quests', '--status', 'later'])
  assert.equal(bad.code, 1)
  assert.match(bad.stderr, /Unknown status 'later'/)
})

test('config get/set/validate; logout → AUTH_REQUIRED; login', async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const env = { CQ_MOCK_HOME: mkdtempSync(join(tmpdir(), 'cq-cfg-')), CQ_MOCK_STEP_MS: '1' }
  assert.match(runBin(['config'], { env }).stdout, /Animations +on/)
  assert.equal(runBin(['config', 'ascii', 'on'], { env }).code, 0)
  assert.equal(runBin(['config', 'ascii'], { env }).stdout.trim(), 'true')
  assert.doesNotMatch(runBin(['profile'], { env }).stdout, /[╔█]/, 'ascii setting applies')
  assert.match(runBin(['config', 'anim', 'on'], { env }).stderr, /Did you mean 'animation'/)
  assert.equal(runBin(['config', 'ascii', 'maybe'], { env }).code, 1)
  assert.deepEqual(JSON.parse(runBin(['config', '--json'], { env }).stdout).data, {
    animation: true,
    color: true,
    sound: true,
    ascii: true,
    onboarded: false,
  })
  assert.match(runBin(['logout'], { env }).stdout, /Signed out/)
  assert.equal(runBin(['profile'], { env }).code, 2)
  const login = runBin(['login', '--json'], { env })
  assert.equal(JSON.parse(login.stdout).data.login, 'developer123')
  assert.match(login.stderr, /WDJB-MJHT/, 'device code goes to stderr in --json mode')
  assert.match(runBin(['login'], { env }).stdout, /Already signed in as developer123/)
})

test('help command, per-command help, unknown option', () => {
  const h = runBin(['help', 'sync'])
  assert.equal(h.code, 0)
  assert.match(h.stdout, /--user <login>[\s\S]*Examples:[\s\S]*commitquest sync --user developer123/)
  assert.match(h.stdout, /--no-animation/, 'global options listed')
  assert.equal(runBin(['help', 'nope']).code, 1)
  const u = runBin(['profile', '--bogus'])
  assert.equal(u.code, 1)
  assert.match(u.stderr, /Unknown option '--bogus'\.[\s\S]*commitquest profile --help/)
})

test('non-TTY output never contains ANSI or cursor codes', () => {
  for (const args of [
    ['profile'],
    ['sync'],
    ['watch'],
    ['battle'],
    ['inventory'],
    ['quests'],
    ['achievements'],
    ['config'],
    [],
  ]) {
    const r = runBin(args, { env: { CQ_MOCK_STEP_MS: '1', NO_COLOR: '' } })
    assert.doesNotMatch(r.stdout + r.stderr, /\x1b\[/, args.join(' ') || '(dashboard)')
  }
})

test('demo piped prints the storyline quickly; ignores CQ_MOCK_ERROR; --json lists scenes', () => {
  const t = Date.now()
  const r = runBin(['demo'], { env: { CQ_MOCK_ERROR: 'NETWORK' } })
  assert.equal(r.code, 0, r.stderr)
  assert.ok(Date.now() - t < 8000, 'no real-time pacing when piped')
  assert.match(r.stdout, /VICTORY[\s\S]*CODE|C O D E/)
  assert.deepEqual(JSON.parse(runBin(['demo', '--json']).stdout).data.scenes, [
    'launch',
    'sync',
    'profile',
    'watch',
    'battle',
    'outro',
  ])
})

test('TERM=dumb and CI get plain output', () => {
  for (const env of [{ TERM: 'dumb' }, { CI: 'true' }]) {
    const r = runBin(['sync'], { env: { ...env, NO_COLOR: '', CQ_MOCK_STEP_MS: '1' } })
    assert.equal(r.code, 0)
    assert.doesNotMatch(r.stdout, /\x1b\[/)
  }
})

test(
  'SIGINT during sync exits 130',
  { skip: process.platform === 'win32' && 'Windows cannot deliver SIGINT to a child process' },
  async () => {
    const { spawn } = await import('node:child_process')
    const { fileURLToPath } = await import('node:url')
    const bin = fileURLToPath(new URL('../../bin/commitquest.js', import.meta.url))
    const child = spawn(process.execPath, [bin, 'sync'], { env: { ...process.env, CQ_MOCK_STEP_MS: '3000' } })
    await new Promise((r) => setTimeout(r, 700))
    child.kill('SIGINT')
    const code = await new Promise((r) => child.on('exit', (c) => r(c)))
    assert.equal(code, 130)
  },
)

test('--json envelope meta as in MODULE_CONTRACTS §5: schemaVersion on success, appVersion on error', () => {
  const ok = JSON.parse(runBin(['profile', '--json']).stdout)
  assert.deepEqual(Object.keys(ok.meta), ['appVersion', 'schemaVersion', 'generatedAt'])
  assert.equal(ok.meta.schemaVersion, 1)
  const bad = JSON.parse(runBin(['profile', '--json'], { env: { CQ_MOCK_ERROR: 'NETWORK' } }).stdout)
  assert.deepEqual(bad.meta, { appVersion: ok.meta.appVersion })
})

test('--json errors are ErrorDTOs with shared CQ_* codes, for every error code', () => {
  for (const [mock, code, exitCode] of [
    ['AUTH_REQUIRED', 'CQ_AUTH_MISSING', 2],
    ['RATE_LIMITED', 'CQ_RATE_LIMIT', 3],
    ['NETWORK', 'CQ_NETWORK', 4],
    ['NOT_FOUND', 'CQ_NOT_FOUND', 5],
    ['INVALID_STATE', 'CQ_STATE_CONFLICT', 6],
    ['UNKNOWN', 'CQ_UNKNOWN', 1],
  ]) {
    const r = runBin(['profile', '--json'], { env: { CQ_MOCK_ERROR: mock } })
    assert.equal(r.code, exitCode, mock)
    const { error } = JSON.parse(r.stdout)
    assert.equal(error.code, code, mock)
    assert.equal(error.exitCode, exitCode, mock)
    assert.equal(typeof error.message, 'string')
    assert.equal(typeof error.hint, 'string')
    const keys =
      mock === 'RATE_LIMITED'
        ? ['code', 'message', 'hint', 'details', 'exitCode']
        : ['code', 'message', 'hint', 'exitCode']
    assert.deepEqual(Object.keys(error), keys, mock)
  }
  const rate = JSON.parse(runBin(['profile', '--json'], { env: { CQ_MOCK_ERROR: 'RATE_LIMITED' } }).stdout).error
  assert.deepEqual(rate.details, { retryAfter: 720 })
  assert.equal(rate.hint, 'Try again in 12 minutes.')
})

test('--json usage errors use CQ_USAGE', () => {
  const r = runBin(['profle', '--json'])
  assert.equal(r.code, 1)
  const { ok, error } = JSON.parse(r.stdout)
  assert.equal(ok, false)
  assert.equal(error.code, 'CQ_USAGE')
  assert.match(error.message, /Did you mean 'profile'/)
})
