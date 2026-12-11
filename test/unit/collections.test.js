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
import { renderInventory } from '../../src/screens/inventory.js'
import { renderQuests, questBlock } from '../../src/screens/quests.js'
import { renderAchievements } from '../../src/screens/achievements.js'

const ui = (cols, ascii = false, rows = 40) =>
  createUI({ theme: createTheme({ level: 0 }), glyphs: createGlyphs(ascii), ascii, cols, rows })
const core = (env = {}) =>
  createMockCore({ env: { CQ_MOCK_HOME: mkdtempSync(join(tmpdir(), 'cq-')), ...env }, clock: instantClock() })
const fits = (lines, cols) =>
  lines.forEach((l) => assert.ok(visibleWidth(l) <= cols, `${cols}: "${l}" (${visibleWidth(l)})`))

test('inventory: slots, bag, detail pane ≥100, inline detail when narrow', async () => {
  const inv = await core().inventory.list()
  const wide = renderInventory(ui(120), inv, { sel: 2 }).join('\n')
  assert.match(wide, /Offhand {2}Debugger’s Lens \[Epic\]/)
  assert.match(wide, /▸ Refactor Blade \[Rare\]/)
  assert.match(wide, /┌[─]+┐/, 'detail pane')
  assert.match(wide, /Enter\/e to equip/)
  const narrow = renderInventory(ui(60), inv, { sel: 0 }).join('\n')
  assert.doesNotMatch(narrow, /┌/)
  assert.match(narrow, /Reveals hidden bugs in plain sight/)
  for (const c of [120, 80, 60, 40]) fits(renderInventory(ui(c), inv, { sel: 3 }), c)
})

test('inventory empty bag message', async () => {
  const out = renderInventory(ui(80), await core({ CQ_MOCK_SCENARIO: 'new' }).inventory.list()).join('\n')
  assert.match(out, /Your bag is empty\. Merge PRs and close issues to earn items\./)
})

test('quests: tabs, progress bar, reward, completed badge', async () => {
  const qs = await core().quests.list()
  const active = renderQuests(ui(80), qs, { tab: 'active' }).join('\n')
  assert.match(active, /Active \(3\)/)
  assert.match(active, /\[█████░░░\] 2\/3/)
  assert.match(active, /\+60 XP \+ Lint Potion/)
  assert.match(renderQuests(ui(80), qs, { tab: 'done' }).join('\n'), /✔ QUEST COMPLETED/)
  assert.equal(questBlock(ui(80), qs[1]).at(-1), '   [████░░░░] 3/5')
  for (const c of [120, 80, 60, 40]) fits(renderQuests(ui(c), qs), c)
  assert.match(renderQuests(ui(80), [], {}).join('\n'), /No active quests\. Open an issue or pick one up on GitHub\./)
})

test('achievements: summary, three states, ASCII, empty', async () => {
  const list = await core().achievements.list()
  const out = renderAchievements(ui(100, false, 60), list).join('\n')
  assert.match(out, /7\/24 unlocked/)
  assert.match(out, /★ First Blood +Merge your first pull request +2026-10-02/)
  assert.match(out, /☆ Commit Warrior +\[██████░░░░\] 128\/200/)
  assert.match(out, /☆ \?\?\? +Find a legendary item/)
  assert.doesNotMatch(renderAchievements(ui(100, true, 60), list).join('\n'), /[★☆█░]/)
  for (const c of [120, 80, 60, 40]) fits(renderAchievements(ui(c), list), c)
  assert.match(
    renderAchievements(ui(80), []).join('\n'),
    /No achievements yet — your first commit starts the journey\./,
  )
})
