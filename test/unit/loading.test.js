import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { withLoading } from '../../src/ui/loading.js'
import { createKeyReader } from '../../src/ui/keymap.js'
import { createUI } from '../../src/ui/kit.js'
import { createTheme } from '../../src/ui/theme.js'
import { createGlyphs } from '../../src/ui/glyphs.js'

function setup() {
  const input = new EventEmitter()
  const keys = createKeyReader({ input })
  const ui = createUI({
    theme: createTheme({ level: 0 }),
    glyphs: createGlyphs(false),
    ascii: false,
    cols: 80,
    rows: 24,
  })
  let now = 0
  const frames = []
  const ctx = /** @type {any} */ ({
    caps: { animation: true },
    clock: { instant: false, now: () => now, sleep: async (ms) => ((now += ms), new Promise((r) => setImmediate(r))) },
    term: { hideCursor() {}, frame: (l) => frames.push(l), erase() {} },
    ui: () => ui,
    signal: new AbortController().signal,
    keys,
  })
  const press = (name) => input.emit('keypress', name, { name })
  return { ctx, keys, press, frames }
}

test('keys pressed while the spinner is visible are not replayed afterwards', async () => {
  const { ctx, keys, press, frames } = setup()
  let finish = () => {}
  const work = new Promise((r) => (finish = () => r('data')))
  const loading = withLoading(ctx, 'Loading…', work)
  while (frames.length < 2) await new Promise((r) => setImmediate(r))
  press('q')
  finish()
  assert.equal(await loading, 'data')
  press('j')
  assert.equal((await keys.next()).type, 'down', 'the q pressed at the spinner was discarded')
  keys.close()
})

test('type-ahead before any spinner appears is kept', async () => {
  const { ctx, keys, press } = setup()
  press('q')
  assert.equal(await withLoading(ctx, 'Loading…', Promise.resolve(1)), 1)
  assert.equal((await keys.next()).type, 'back')
  keys.close()
})
