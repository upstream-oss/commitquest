import test from 'node:test'
import assert from 'node:assert/strict'
import { createUI } from '../../src/ui/kit.js'
import { createTheme } from '../../src/ui/theme.js'
import { createGlyphs } from '../../src/ui/glyphs.js'
import { renderSync } from '../../src/screens/sync.js'

const ui = (ascii = false) =>
  createUI({ theme: createTheme({ level: 0 }), glyphs: createGlyphs(ascii), ascii, cols: 80, rows: 24 })
const steps = [
  { id: 'auth', label: 'Authenticating with GitHub...', state: 'done', detail: 'OAuth ok · scopes: repo, read:user' },
  { id: 'commits', label: 'Fetching commits...', state: 'done', detail: '128 commits' },
  { id: 'prs', label: 'Fetching pull requests...', state: 'start' },
]

test('sync frame matches the spec layout', () => {
  assert.equal(
    renderSync(ui(), { pct: 46, steps, t: 160 }).join('\n'),
    [
      'Sync [█████████████░░░░░░░░░░░░░░░░░] 46%',
      '',
      '✔ Authenticating with GitHub...             OAuth ok · scopes: repo, read:user',
      '✔ Fetching commits...                       128 commits',
      '⠹ Fetching pull requests...',
    ].join('\n'),
  )
})

test('ASCII sync uses the ASCII spinner and #/. bar', () => {
  const out = renderSync(ui(true), { pct: 50, steps, t: 0 }).join('\n')
  assert.match(out, /^Sync \[#{15}\.{15}\] 50%/)
  assert.match(out, /\[ok\] Fetching commits/)
  assert.match(out, /^[-|/\\] Fetching pull requests/m)
})
