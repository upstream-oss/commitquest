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
import { renderDashboard } from '../../src/screens/dashboard.js'

const ui = (cols, rows = 60, ascii = false) =>
  createUI({ theme: createTheme({ level: 0 }), glyphs: createGlyphs(ascii), ascii, cols, rows })
async function data(env = {}) {
  const core = createMockCore({
    env: { CQ_MOCK_HOME: mkdtempSync(join(tmpdir(), 'cq-')), ...env },
    clock: instantClock(),
  })
  return {
    character: await core.character.get(),
    activity: await core.activity.recent({ limit: 5 }),
    bosses: await core.battles.pending(),
    quests: await core.quests.list({ status: 'active' }),
  }
}

test('dashboard fits every width (120/80/60/40) and picks the right layout', async () => {
  const d = await data()
  for (const cols of [120, 100, 80, 60, 40]) {
    const lines = renderDashboard(ui(cols), d, { selected: 2 })
    for (const l of lines) assert.ok(visibleWidth(l) <= cols, `${cols}: "${l}" is ${visibleWidth(l)} wide`)
    const out = lines.join('\n')
    assert.match(out, /Null Pointer Phantom/)
    assert.match(out, /▸ 3 Battle/)
    if (cols >= 100)
      assert.match(out, /┐ {2}┌/, 'two columns') // panels side by side
    else if (cols >= 60) assert.match(out, /┌─ Menu/)
    else assert.doesNotMatch(out, /┌/, 'compact has no borders')
  }
})

test('dashboard never exceeds terminal height', async () => {
  const d = await data()
  for (const [cols, rows] of [
    [120, 24],
    [80, 24],
    [80, 16],
    [50, 20],
  ]) {
    const lines = renderDashboard(ui(cols, rows), d)
    assert.ok(lines.length <= rows - 1, `${cols}x${rows}: ${lines.length} lines`)
    assert.match(lines.join('\n'), /Quit|q back/)
  }
})

test('ASCII dashboard has no Unicode box or block glyphs', async () => {
  const out = renderDashboard(ui(120, 60, true), await data()).join('\n')
  assert.doesNotMatch(out, /[┌─│╔║█░▸⚔⚡●✔]/)
})

test('empty states on a brand-new account', async () => {
  const out = renderDashboard(ui(80), await data({ CQ_MOCK_SCENARIO: 'new' })).join('\n')
  assert.match(out, /No boss lurking/)
  assert.match(out, /No active quests/)
  assert.match(out, /No activity yet/)
})
