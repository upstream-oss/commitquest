// Screen snapshots at 120/80/60/40 columns (no color) + ASCII at 80.
// Missing snapshots are written on first run; regenerate deliberately with
// UPDATE_SNAPSHOTS=1 and say in the commit why the output legitimately changed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createUI } from '../../src/ui/kit.js'
import { createTheme } from '../../src/ui/theme.js'
import { createGlyphs } from '../../src/ui/glyphs.js'
import { createMockCore } from '../../src/core-mock.js'
import { instantClock } from '../../src/ui/clock.js'
import { visibleWidth } from '../../src/ui/width.js'
import { renderLogo } from '../../src/ui/logo.js'
import { renderError } from '../../src/ui/errors.js'
import { CoreError } from '../../src/core-contract.js'
import { renderSheet } from '../../src/screens/sheet.js'
import { renderSync } from '../../src/screens/sync.js'
import { renderDashboard, renderHelp } from '../../src/screens/dashboard.js'
import { renderWatch } from '../../src/screens/activity.js'
import { renderBattle, resultLines } from '../../src/screens/battle.js'
import { renderInventory } from '../../src/screens/inventory.js'
import { renderQuests } from '../../src/screens/quests.js'
import { renderAchievements } from '../../src/screens/achievements.js'
import { renderRules } from '../../src/screens/onboarding.js'
import { renderDeviceCode } from '../../src/screens/login.js'
import { renderOutro } from '../../src/screens/demo.js'
import { renderSettings } from '../../src/commands/config.js'

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '__snapshots__')
const UPDATE = process.env.UPDATE_SNAPSHOTS === '1'
const ui = (cols, ascii = false) =>
  createUI({ theme: createTheme({ level: 0 }), glyphs: createGlyphs(ascii), ascii, cols, rows: 50 })

async function story() {
  const core = createMockCore({
    env: { CQ_MOCK_HOME: mkdtempSync(join(tmpdir(), 'cq-snap-')) },
    clock: instantClock(),
  })
  const character = await core.character.get()
  const activity = await core.activity.recent({ limit: 5 })
  const bosses = await core.battles.pending()
  const quests = await core.quests.list()
  const inventory = await core.inventory.list()
  const achievements = await core.achievements.list()
  const result = await core.battles.fight(bosses[0].id)
  return { character, activity, bosses, quests, inventory, achievements, result }
}

const SCREENS = {
  logo: (u) => renderLogo(u),
  sheet: (u, d) => renderSheet(u, d.character),
  sync: (u) =>
    renderSync(u, {
      pct: 46,
      t: 160,
      steps: [
        {
          id: 'auth',
          label: 'Authenticating with GitHub...',
          state: 'done',
          detail: 'OAuth ok · scopes: repo, read:user',
        },
        { id: 'commits', label: 'Fetching commits...', state: 'done', detail: '128 commits' },
        { id: 'prs', label: 'Fetching pull requests...', state: 'start' },
      ],
    }),
  dashboard: (u, d) =>
    renderDashboard(
      u,
      {
        character: d.character,
        activity: d.activity,
        bosses: d.bosses,
        quests: d.quests.filter((q) => q.status === 'active'),
      },
      { selected: 0 },
    ),
  help: (u) => renderHelp(u, Math.min(u.cols, 64)),
  watch: (u, d) =>
    renderWatch(u, { character: d.character, events: d.activity, shown: 5, rewardShown: true, hudXp: 1882 }),
  'battle-arena': (u, d) => renderBattle(u, { boss: d.bosses[0], hp: 300, t: 0, log: [{ ...d.result.rounds[0] }] }),
  'battle-result': (u, d) =>
    renderBattle(u, {
      boss: d.bosses[0],
      hp: 0,
      arena: false,
      log: d.result.rounds.map((r, i) => ({ ...r, final: i === 2 })),
      result: resultLines(u, d.bosses[0], d.result),
    }),
  inventory: (u, d) => renderInventory(u, d.inventory, { sel: 2 }),
  'quests-active': (u, d) => renderQuests(u, d.quests, { tab: 'active' }),
  'quests-done': (u, d) => renderQuests(u, d.quests, { tab: 'done' }),
  achievements: (u, d) => renderAchievements(u, d.achievements, { interactive: false }),
  rules: (u) => renderRules(u),
  'device-code': (u) => renderDeviceCode(u, { code: 'WDJB-MJHT', url: 'https://github.com/login/device' }),
  settings: (u) =>
    renderSettings(u, { animation: true, color: true, ascii: false, onboarded: true }, { sel: 0, interactive: true }),
  error: (u) => renderError(u, new CoreError('RATE_LIMITED', 'API rate limit exceeded.', { retryAfter: 720 })),
  outro: (u) => renderOutro(u),
}

const data = await story()

for (const [name, render] of Object.entries(SCREENS)) {
  test(`snapshot: ${name}`, () => {
    for (const [cols, ascii] of [
      [120, false],
      [80, false],
      [60, false],
      [40, false],
      [80, true],
    ]) {
      const u = ui(cols, ascii)
      const lines = render(u, data)
      for (const l of lines)
        assert.ok(visibleWidth(l) <= Math.max(cols, 40), `${name}@${cols}: "${l}" is ${visibleWidth(l)} wide`)
      if (ascii) assert.doesNotMatch(lines.join('\n'), /[─-▟●⚔★☆⚡✦▸❯→✔✖]/, `${name} ASCII`)
      const text = `${lines.join('\n').replace(/[ \t]+$/gm, '')}\n`
      const file = join(DIR, `${name}.${cols}${ascii ? '.ascii' : ''}.txt`)
      if (UPDATE || !existsSync(file)) {
        mkdirSync(DIR, { recursive: true })
        writeFileSync(file, text)
        continue
      }
      assert.equal(
        text,
        readFileSync(file, 'utf8'),
        `${name}@${cols}${ascii ? ' ascii' : ''} changed; rerun with UPDATE_SNAPSHOTS=1 if intended`,
      )
    }
  })
}
