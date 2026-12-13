import test from 'node:test'
import assert from 'node:assert/strict'
import { runTTY } from '../support/tty.js'

test('dashboard: j/j moves the selection, q quits with 0 and restores the terminal', async () => {
  const r = await runTTY([], { keys: ['j', 'j', 'q'] })
  assert.equal(r.code, 0, r.err)
  assert.match(r.last, /▸ 3 Battle/)
  assert.ok(r.out.endsWith('\x1b[?25h\x1b[?1049l\x1b[0m'), 'cursor shown, alt screen left')
})

test('dashboard: ? opens the help overlay, any key closes it', async () => {
  const r = await runTTY([], { keys: ['?', 'x', 'q'] })
  assert.ok(r.frames.some((f) => /Keyboard/.test(f) && /Ctrl\+C/.test(f)))
  assert.match(r.last, /┌─ Menu/)
})

test('dashboard: 1 opens Character, q returns, q quits', async () => {
  const r = await runTTY([], { keys: ['1', 'q', 'q'], cols: 110 })
  assert.equal(r.code, 0, r.err)
  assert.ok(
    r.frames.some((f) => /Equipped Items:/.test(f)),
    'sheet shown',
  )
  assert.match(r.last, /Recent activity/)
})

test('dashboard piped: static panels, no menu, no ANSI', async () => {
  const { runBin } = await import('../support/run-bin.js')
  const r = runBin([])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /Recent activity/)
  assert.doesNotMatch(r.stdout, /Menu|\x1b\[/)
})

test('dashboard --json returns all panels', async () => {
  const { runBin } = await import('../support/run-bin.js')
  const j = JSON.parse(runBin(['--json']).stdout)
  assert.deepEqual(Object.keys(j.data), ['character', 'activity', 'pendingBosses', 'activeQuests'])
})

test('watch: s skips to the final frame, q exits 0', async () => {
  const r = await runTTY(['watch'], { keys: ['s', 'q'] })
  assert.equal(r.code, 0, r.err)
  assert.match(r.last, /XP 1882 \/ 4157/)
  assert.match(r.last, /XP MULTIPLIER ACTIVATED/)
})

test('battle: any key skips to the final transcript', async () => {
  const r = await runTTY(['battle'], { keys: ['x'] })
  assert.equal(r.code, 0, r.err)
  assert.match(
    r.last,
    /FINAL BLOW[\s\S]*VICTORY[\s\S]*LEVEL UP! {2}12 ──▶ 13[\s\S]*Rubber Duck of Clarity \(Legendary\)/,
  )
})

test('inventory: j j e equips Refactor Blade into the weapon slot', async () => {
  const r = await runTTY(['inventory'], { keys: ['j', 'j', 'e', 'q'], cols: 110 })
  assert.equal(r.code, 0, r.err)
  assert.ok(r.frames.some((f) => /✔ Equipped Refactor Blade/.test(f)))
  assert.match(r.last, /Weapon {3}Refactor Blade/)
})

test('quests: → switches to Done', async () => {
  const r = await runTTY(['quests'], { keys: ['right', 'q'] })
  assert.match(r.last, /Issue Slayer[\s\S]*QUEST COMPLETED/)
})

test('onboarding: first run walks logo → rules → login → sync → reveal, then the dashboard', async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const home = mkdtempSync(join(tmpdir(), 'cq-onb-'))
  const r = await runTTY([], {
    onboarded: false,
    home,
    env: { CQ_MOCK_AUTH: '0' },
    keys: ['enter', 'enter', 'enter', 'q'],
  })
  assert.equal(r.code, 0, r.err)
  assert.match(r.out, /Your GitHub Journey, Your RPG Adventure!/)
  assert.match(r.out, /How you level up/)
  assert.match(r.out, /WDJB-MJHT/)
  assert.match(r.out, /Calculating XP and character stats/)
  assert.match(r.out, /You’re all set!/)
  assert.match(r.last, /┌─ Menu/)
  const again = await runTTY([], { onboarded: null, home, keys: ['q'] })
  assert.doesNotMatch(again.out, /How you level up/, 'never shown again')
})

test('onboarding: s skips the intro; quitting mid-way resumes at the saved step', async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const home = mkdtempSync(join(tmpdir(), 'cq-onb-'))
  const skipped = await runTTY([], {
    onboarded: false,
    home: mkdtempSync(join(tmpdir(), 'cq-onb-')),
    keys: ['s', 'enter', 'q'],
  })
  assert.doesNotMatch(skipped.out, /How you level up/)
  assert.match(skipped.out, /Fetching commits/)
  const quit = await runTTY([], { onboarded: false, home, keys: ['enter', 'q'] })
  assert.equal(quit.code, 0)
  assert.match(quit.out, /How you level up/)
  const resumed = await runTTY([], { onboarded: null, home, keys: ['enter', 'enter', 'q'] })
  assert.match(resumed.out, /picking up where you left off/)
  assert.match(resumed.out, /How you level up/, 'resumes at the rules step')
  assert.doesNotMatch(resumed.out, /███ {2}██ {2}█ {3}█/, 'logo not replayed')
})

test('settings from the dashboard toggle and persist', async () => {
  const r = await runTTY([], { keys: ['8', 'enter', 'q', 'q'] })
  assert.equal(r.code, 0, r.err)
  assert.ok(r.frames.some((f) => /✔ Animations off/.test(f)))
})

test('dashboard when signed out offers sign-in, then loads', async () => {
  const r = await runTTY([], { env: { CQ_MOCK_AUTH: '0' }, keys: ['enter', 'q'] })
  assert.equal(r.code, 0, r.err)
  assert.match(r.out, /You’re signed out/)
  assert.match(r.out, /Signed in as developer123/)
  assert.match(r.last, /┌─ Menu/)
})

test('demo plays every scene end to end (instant clock)', async () => {
  const r = await runTTY(['demo'], { cols: 100 })
  assert.equal(r.code, 0, r.err)
  for (const re of [
    /developer123@dev ~\/projects ❯ commitquest/,
    /Your GitHub Journey, Your RPG Adventure!/,
    /Calculating XP and character stats/,
    /Equipped Items:/,
    /XP MULTIPLIER ACTIVATED/,
    /-160 {2}FINAL BLOW/,
    /LEVEL UP! {2}12 ──▶ 13/,
    /Rubber Duck of Clarity \(Legendary\)/,
    /C O D E \. {3}C O M M I T \. {3}L E V E L {3}U P \./,
    /Illustrative demo · mock GitHub data/,
  ])
    assert.match(r.out, re)
})

test('Ctrl+C (raw-mode keypress) exits 130 and restores the terminal', async () => {
  for (const args of [[], ['inventory'], ['quests']]) {
    const r = await runTTY(args, { keys: ['\x03'] })
    assert.equal(r.code, 130, args.join(' ') || 'dashboard')
    assert.match(r.out, /\x1b\[\?25h(\x1b\[\?1049l)?\x1b\[0m$/, 'cursor restored last')
  }
})

test('duel: the animated arena plays, any key skips to the final transcript', async () => {
  const r = await runTTY(['duel', 'rival'], { keys: ['x'] })
  assert.equal(r.code, 0, r.err)
  assert.ok(
    r.frames.some((f) => /DUEL/.test(f) && /▄████▄/.test(f)),
    'arena with two fighters drawn',
  )
  assert.match(r.last, /developer123 wins/)
})

test('duel piped: plain transcript, no ANSI, and --json is the result', async () => {
  const { runBin } = await import('../support/run-bin.js')
  const plain = runBin(['duel', 'rival'])
  assert.equal(plain.code, 0, plain.stderr)
  assert.match(plain.stdout, /DUEL.*developer123.*rival/s)
  assert.doesNotMatch(plain.stdout, /\x1b\[/)
  const j = JSON.parse(runBin(['duel', 'rival', '--json']).stdout)
  assert.equal(j.data.winner, 'developer123')
})
