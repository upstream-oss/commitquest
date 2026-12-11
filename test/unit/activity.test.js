import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUI } from '../../src/ui/kit.js'
import { createTheme } from '../../src/ui/theme.js'
import { createGlyphs } from '../../src/ui/glyphs.js'
import { createMockCore } from '../../src/core-mock.js'
import { instantClock } from '../../src/ui/clock.js'
import { visibleWidth } from '../../src/ui/width.js'
import { renderWatch } from '../../src/screens/activity.js'

const ui = (cols, ascii = false) =>
  createUI({ theme: createTheme({ level: 0 }), glyphs: createGlyphs(ascii), ascii, cols, rows: 40 })
async function view(env = {}) {
  const core = createMockCore({
    env: { CQ_MOCK_HOME: mkdtempSync(join(tmpdir(), 'cq-')), ...env },
    clock: instantClock(),
  })
  const character = await core.character.get()
  const events = await core.activity.recent({ limit: 20 })
  return { character, events, shown: events.length, rewardShown: true, hudXp: 1847 }
}

test('watch feed matches the spec columns (time 7 · ● · label 15 · ref 20 · → · reward)', async () => {
  const lines = renderWatch(ui(100), await view())
  assert.deepEqual(lines.slice(0, 7), [
    'developer123 · Lv 12 · XP 1847 / 4157   Buff: Focused ×1.5',
    '',
    '14:02  ● Commit pushed   acme/web-app         → +10 XP',
    '14:19  ● PR merged       acme/web-app#128     → ⚔ BOSS BATTLE TRIGGERED',
    '14:41  ● PR review       acme/api#54          → +25 XP',
    '15:07  ● Issue closed    acme/web-app#42      → ✔ QUEST COMPLETED',
    '9 days ● 7-day streak    commit calendar      → ⚡ XP MULTIPLIER ACTIVATED (+50%)',
  ])
  assert.match(lines.join('\n'), /Press B to fight now/)
})

test('first beat hides the reward; blink-off blanks the boss reward', async () => {
  const v = await view()
  const beat1 = renderWatch(ui(100), { ...v, shown: 2, rewardShown: false })
  assert.equal(beat1[3], '14:19  ● PR merged       acme/web-app#128     →')
  assert.doesNotMatch(beat1.join('\n'), /Press B/)
  const off = renderWatch(ui(100), { ...v, shown: 2, rewardShown: true, blinkOff: true })
  assert.doesNotMatch(off[3], /BOSS/)
})

test('watch fits 120/80/60/40 and ASCII has no Unicode glyphs', async () => {
  const v = await view()
  for (const cols of [120, 80, 60, 40])
    for (const l of renderWatch(ui(cols), v)) assert.ok(visibleWidth(l) <= cols, `${cols}: ${l}`)
  assert.doesNotMatch(renderWatch(ui(80, true), v).join('\n'), /[●⚔✔⚡→×·]/)
})

test('empty feed has a next-step hint', async () => {
  assert.match(
    renderWatch(ui(80), await view({ CQ_MOCK_SCENARIO: 'new' })).join('\n'),
    /No activity yet\. Push a commit/,
  )
})
