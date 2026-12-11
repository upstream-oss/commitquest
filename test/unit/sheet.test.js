import test from 'node:test'
import assert from 'node:assert/strict'
import { createUI } from '../../src/ui/kit.js'
import { createTheme } from '../../src/ui/theme.js'
import { createGlyphs } from '../../src/ui/glyphs.js'
import { createMockCore } from '../../src/core-mock.js'
import { instantClock } from '../../src/ui/clock.js'
import { renderSheet } from '../../src/screens/sheet.js'
import { visibleWidth } from '../../src/ui/width.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ui = (cols, ascii = false) =>
  createUI({ theme: createTheme({ level: 0 }), glyphs: createGlyphs(ascii), ascii, cols, rows: 40 })
const character = () =>
  createMockCore({ env: { CQ_MOCK_HOME: mkdtempSync(join(tmpdir(), 'cq-')) }, clock: instantClock() }).character.get()

const SPEC = `╔══════════════════════════════════════╗
║             COMMITQUEST              ║
╠══════════════════════════════════════╣
║ Name:   developer123                 ║
║ Class:  Full Stack Ranger            ║
║ Level:  12                           ║
║ XP:     1847 / 4157                  ║
║                                      ║
║ STR  24  Commit Volume               ║
║ INT  18  PR Reviews                  ║
║ DEX  31  Commit Streak               ║
║ CON  15  Repo Diversity              ║
║                                      ║
║ Streak: 9 Days                       ║
║ Buff: Focused (+50% XP)              ║
║                                      ║
║ Equipped Items:                      ║
║ - Coffee of Infinite Focus           ║
║ - Debugger’s Lens                    ║
╚══════════════════════════════════════╝
 XP [██████████░░░░░░░░░░░░░░] 44%`

test('sheet matches the spec byte-for-byte without color (80 cols)', async () => {
  assert.equal(renderSheet(ui(80), await character()).join('\n'), SPEC)
})

test('sheet box is exactly 40 columns at every width; portrait only ≥100', async () => {
  const c = await character()
  for (const cols of [120, 80, 60, 40]) {
    const lines = renderSheet(ui(cols), c)
    for (const l of lines.slice(0, 20)) assert.equal(visibleWidth(l.slice(0, 40)), 40)
    assert.equal(
      lines.some((l) => l.includes('┌')),
      cols >= 100,
      `portrait at ${cols}`,
    )
    for (const l of lines) assert.ok(visibleWidth(l) <= Math.max(cols, 40), `fits ${cols}`)
  }
})

test('ASCII sheet has no box-drawing or block chars', async () => {
  const out = renderSheet(ui(120, true), await character()).join('\n')
  assert.doesNotMatch(out, /[╔═║╚┌─│█░▀▄]/)
  assert.match(out, /Full Stack Ranger/)
})

test('long names truncate inside the box', async () => {
  const c = {
    ...(await character()),
    name: 'a-very-long-github-username-that-overflows',
    class: 'Distributed Systems Archmage of Kubernetes',
  }
  for (const l of renderSheet(ui(80), c).slice(0, 20)) assert.equal(visibleWidth(l), 40)
})
