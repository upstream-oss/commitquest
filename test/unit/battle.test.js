import test from 'node:test'
import assert from 'node:assert/strict'
import { createUI } from '../../src/ui/kit.js'
import { createTheme } from '../../src/ui/theme.js'
import { createGlyphs } from '../../src/ui/glyphs.js'
import { visibleWidth } from '../../src/ui/width.js'
import { renderBattle, resultLines, logLine, prLabel } from '../../src/screens/battle.js'

const ui = (cols, ascii = false, rows = 40) =>
  createUI({ theme: createTheme({ level: 0 }), glyphs: createGlyphs(ascii), ascii, cols, rows })
const boss = { id: 'boss-pr-128', name: 'Null Pointer Phantom', hp: 420, maxHp: 420, triggerRef: 'acme/web-app#128' }
const result = {
  rounds: [
    { actor: 'hero', action: 'git commit -m "fix: guard null deref"', damage: 120, bossHpAfter: 300 },
    { actor: 'hero', action: 'npm test  all checks passed', damage: 140, crit: true, bossHpAfter: 160 },
    { actor: 'hero', action: 'git merge main', damage: 160, bossHpAfter: 0 },
  ],
  victory: true,
  xpGained: 500,
  leveledUp: { from: 12, to: 13, statGains: { str: 2, int: 1, dex: 2, con: 1 } },
  itemUnlocked: { id: 'duck', name: 'Rubber Duck of Clarity', rarity: 'legendary', slot: 'trinket', description: '' },
}

test('header, HP line, log and result text match the spec', () => {
  const u = ui(80)
  const lines = renderBattle(u, { boss, hp: 420, log: [], arena: false })
  assert.equal(lines[0], '⚔  BOSS BATTLE  Null Pointer Phantom  (spawned from PR #128)')
  assert.equal(lines[1], `BOSS HP [${'█'.repeat(30)}] 100%`)
  assert.equal(logLine(u, { ...result.rounds[0] }), '▸ git commit -m "fix: guard null deref"   -120')
  assert.equal(logLine(u, { ...result.rounds[1] }), '▸ npm test  all checks passed   -140  critical!')
  assert.equal(logLine(u, { ...result.rounds[2], final: true }), '▸ git merge main   -160  FINAL BLOW')
  assert.deepEqual(resultLines(u, boss, result), [
    '★ VICTORY ★  Null Pointer Phantom defeated  +500 XP',
    'LEVEL UP!  12 ──▶ 13  STR +2  INT +1  DEX +2  CON +1',
    '✦ ITEM UNLOCKED: Rubber Duck of Clarity (Legendary)',
  ])
  assert.equal(prLabel('acme/web-app#128'), 'PR #128')
})

test('arena: 14 rows, boss label, both sprites, fits every width', () => {
  for (const cols of [120, 80, 60, 40]) {
    const lines = renderBattle(ui(cols), { boss, hp: 300, log: [], t: 0 })
    for (const l of lines) assert.ok(visibleWidth(l) <= cols, `${cols}: ${l}`)
    const arena = lines.slice(3, 17)
    assert.equal(arena.length, 14)
    assert.match(arena.join('\n'), /Null Pointer Phantom {2}0x0000|Null Pointer Phantom/)
    assert.match(arena.join('\n'), /▄████▄/, 'hero head')
  }
})

test('arena shrinks on short terminals', () => {
  const lines = renderBattle(ui(80, false, 22), { boss, hp: 420, log: [], t: 0 })
  assert.ok(lines.length <= 21, `${lines.length}`)
})

test('ASCII arena and dissolved boss', () => {
  const out = renderBattle(ui(80, true), { boss, hp: 0, log: [], bossGone: true, projectile: 0.5, t: 0 }).join('\n')
  assert.doesNotMatch(out, /[█▀▄▔╱·✦⚔●━]/)
  assert.doesNotMatch(out, /0x0000/, 'boss gone')
  assert.match(out, /---o/, 'projectile')
})

test('defeat state', () => {
  const out = resultLines(ui(80), boss, { ...result, victory: false }).join('\n')
  assert.match(out, /✖ DEFEATED/)
  assert.match(out, /commitquest battle/)
})
