import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// The shared fixture is the single copy of the level values (ADR-0001 D1). This test keeps it, and the PRD
// table that shows the same numbers, in line with the formula.
const fixture = JSON.parse(readFileSync(new URL('../fixtures/levels.fixture.json', import.meta.url), 'utf8'))
const totalXpForLevel = (level) => Math.round(100 * (level - 1) ** 1.5)

describe('level fixture', () => {
  it('lists the formula value for every level up to the cap', () => {
    assert.equal(fixture.maxLevel, 99)
    assert.equal(fixture.totalXpByLevel.length, 99)
    fixture.totalXpByLevel.forEach((xp, i) => assert.equal(xp, totalXpForLevel(i + 1), `level ${i + 1}`))
  })

  it('has boundary cases that agree with the thresholds', () => {
    for (const { xp, level } of fixture.levelFromXp) {
      const reached = fixture.totalXpByLevel.filter((threshold) => threshold <= xp).length
      assert.equal(Math.min(reached, fixture.maxLevel), level, `${xp} XP`)
    }
    assert.ok(fixture.levelFromXp.some((c) => c.xp === 3648 && c.level === 12))
  })

  it('matches the level table in docs/PRD.md', () => {
    const prd = readFileSync(new URL('../../docs/PRD.md', import.meta.url), 'utf8')
    const rows = [...prd.matchAll(/^\| (\d+) \| ([\d,]+) \| (\d+) \|/gm)]
    assert.ok(rows.length >= 20)
    for (const [, level, total, step] of rows) {
      const L = Number(level)
      assert.equal(Number(total.replace(/,/g, '')), fixture.totalXpByLevel[L - 1], `PRD total for L${L}`)
      assert.equal(Number(step), fixture.totalXpByLevel[L] - fixture.totalXpByLevel[L - 1], `PRD step for L${L}`)
    }
  })
})
