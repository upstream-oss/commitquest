import test from 'node:test'
import assert from 'node:assert/strict'
import { PALETTE, createTheme, detectColorLevel, rgbTo256, hexToRgb } from '../../src/ui/theme.js'
import { createGlyphs, detectAscii } from '../../src/ui/glyphs.js'
import { center, fit, padEnd, padStart, stripAnsi, truncate, visibleWidth, wrap } from '../../src/ui/width.js'
import { bar, box, createUI, labeledBar, table, keyHints } from '../../src/ui/kit.js'
import { logoRows, renderLogo, LOGO_MIN_COLS } from '../../src/ui/logo.js'
import { renderSprite, spriteSize } from '../../src/ui/sprites/render.js'
import { HERO, NULL_POINTER_PHANTOM } from '../../src/ui/sprites/data.js'
import { toAction } from '../../src/ui/keymap.js'
import { countUp, spinnerFrame, typed } from '../../src/ui/motion.js'

const plain = (o = {}) =>
  createUI({ theme: createTheme({ level: 0 }), glyphs: createGlyphs(false), ascii: false, ...o })
const color = (o = {}) =>
  createUI({ theme: createTheme({ level: 3 }), glyphs: createGlyphs(false), ascii: false, ...o })
const ascii = (o = {}) => createUI({ theme: createTheme({ level: 0 }), glyphs: createGlyphs(true), ascii: true, ...o })

test('palette matches spec §2.1', () => {
  assert.deepEqual(
    {
      brand: PALETTE.brand,
      success: PALETTE.success,
      reward: PALETTE.reward,
      danger: PALETTE.danger,
      info: PALETTE.info,
      muted: PALETTE.muted,
      text: PALETTE.text,
    },
    {
      brand: '#b24bff',
      success: '#39ff88',
      reward: '#ffd34d',
      danger: '#ff4d6d',
      info: '#4db8ff',
      muted: '#7a6f99',
      text: '#d9d2f0',
    },
  )
})

test('color level detection: flags, env and terminals', () => {
  const tty = { isTTY: true, env: {}, platform: 'linux' }
  assert.equal(detectColorLevel({ ...tty, noColor: true }), 0)
  assert.equal(detectColorLevel({ ...tty, env: { NO_COLOR: '1' } }), 0)
  assert.equal(detectColorLevel({ ...tty, env: { NO_COLOR: '' } }), 1)
  assert.equal(detectColorLevel({ isTTY: false, env: {} }), 0)
  assert.equal(detectColorLevel({ isTTY: false, env: { FORCE_COLOR: '3' } }), 3)
  assert.equal(detectColorLevel({ isTTY: true, env: { FORCE_COLOR: '0' } }), 0)
  assert.equal(detectColorLevel({ ...tty, env: { COLORTERM: 'truecolor' } }), 3)
  assert.equal(detectColorLevel({ ...tty, env: { TERM: 'xterm-256color' } }), 2)
  assert.equal(detectColorLevel({ ...tty, env: { TERM: 'dumb' } }), 0)
  assert.equal(detectColorLevel({ ...tty, env: { WT_SESSION: 'x' } }), 3)
})

test('theme renders truecolor, 256 and 16-color fallbacks', () => {
  assert.equal(createTheme({ level: 3 }).brand('x'), '\x1b[38;2;178;75;255mx\x1b[39m')
  assert.match(createTheme({ level: 2 }).brand('x'), /^\x1b\[38;5;\d+mx\x1b\[39m$/)
  assert.equal(createTheme({ level: 1 }).danger('x'), '\x1b[91mx\x1b[39m')
  assert.equal(createTheme({ level: 0 }).brand('x'), 'x')
  assert.equal(rgbTo256(hexToRgb('#000000')), 16)
  assert.equal(rgbTo256(hexToRgb('#ffffff')), 231)
})

test('glyphs: ASCII fallbacks per spec §2.3', () => {
  const a = createGlyphs(true)
  assert.deepEqual(
    [a.ok, a.dot, a.swords, a.star, a.bolt, a.sparkle, a.pointer, a.prompt, a.arrow, a.full, a.empty],
    ['[ok]', '*', 'X', '*', '!', '+', '>', '>', '->', '#', '.'],
  )
  assert.deepEqual(a.spinner, ['|', '/', '-', '\\'])
  assert.equal(createGlyphs(false).spinner.join(''), '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏')
  assert.equal(detectAscii({ env: { TERM: 'dumb' } }), true)
  assert.equal(detectAscii({ ascii: true, env: {} }), true)
  assert.equal(detectAscii({ env: { LANG: 'en_US.UTF-8' }, platform: 'linux' }), false)
  assert.equal(detectAscii({ env: { LANG: 'C' }, platform: 'linux' }), true)
})

test('visible width ignores ANSI and counts wide chars', () => {
  const t = createTheme({ level: 3 })
  assert.equal(visibleWidth(t.brand('abc')), 3)
  assert.equal(visibleWidth('日本'), 4)
  assert.equal(visibleWidth('Debugger’s Lens'), 15)
  assert.equal(padEnd(t.brand('ab'), 5).length, t.brand('ab').length + 3)
  assert.equal(stripAnsi(padStart(t.brand('ab'), 4)), '  ab')
  assert.equal(center('ab', 7), '  ab   ')
  assert.equal(fit('abcdefgh', 5), 'abcd…')
})

test('truncate is ANSI-safe and grapheme-safe', () => {
  const t = createTheme({ level: 3 })
  const s = truncate(t.reward('Rubber Duck of Clarity'), 10)
  assert.equal(stripAnsi(s), 'Rubber Du…')
  assert.ok(s.endsWith('\x1b[0m'))
  assert.equal(truncate('日本語テキスト', 5), '日本…')
  assert.equal(truncate('short', 10), 'short')
  assert.equal(truncate('abcdef', 4, '...'), 'a...')
})

test('wrap respects width', () => {
  for (const line of wrap('the quick brown fox jumps over the lazy dog', 10)) assert.ok(visibleWidth(line) <= 10)
  assert.deepEqual(wrap('abcdefghijkl', 5), ['abcde', 'fghij', 'kl'])
})

test('box: exact inner width, divider, truncation with ellipsis', () => {
  const ui = plain()
  const lines = box(ui, [{ text: 'TITLE', align: 'center' }, { divider: true }, 'x'.repeat(50)], { inner: 10 })
  assert.deepEqual(lines, ['╔══════════╗', '║  TITLE   ║', '╠══════════╣', '║xxxxxxxxx…║', '╚══════════╝'])
  const a = box(ascii(), ['hi'], { inner: 4, style: 'single' })
  assert.deepEqual(a, ['+----+', '|hi  |', '+----+'])
})

test('bar: floor fill, semantic + muted colors, ASCII', () => {
  const ui = plain()
  assert.equal(bar(ui, 44.4, 24), '██████████░░░░░░░░░░░░░░')
  assert.equal(bar(ui, 100, 4), '████')
  assert.equal(bar(ui, 99.9, 4), '███░')
  assert.equal(bar(ui, -5, 3), '░░░')
  assert.equal(bar(ascii(), 50, 4), '##..')
  assert.equal(labeledBar(ui, { label: 'XP', pct: 44.43, width: 24 }), 'XP [██████████░░░░░░░░░░░░░░] 44%')
  const c = bar(color(), 50, 4)
  assert.ok(c.includes('38;2;57;255;136') && c.includes('38;2;122;111;153'))
})

test('table aligns columns with visible width', () => {
  const rows = table(
    plain(),
    [
      ['14:02', 'Commit', 'x'],
      ['9 days', 'Streak', 'y'],
    ],
    [{ width: 7 }, { width: 8 }, { width: 0 }],
  )
  assert.deepEqual(rows, ['14:02    Commit    x', '9 days   Streak    y'])
})

test('key hints fit the width', () => {
  assert.equal(
    stripAnsi(keyHints(plain({ cols: 100 }))),
    '↑/↓ or j/k move · Enter select · 1-9 jump · ? help · q back/quit',
  )
  assert.ok(visibleWidth(keyHints(plain({ cols: 40 }))) <= 40)
})

test('logo rows: 5 rows, exact letter glyphs, compact under 62 cols', () => {
  const rows = logoRows()
  assert.equal(rows.length, 5)
  assert.equal(rows[0], ' ███  ██  █   █ █   █ ███ █████  ██  █   █ ████  ███ █████')
  assert.equal(rows[4], ' ███  ██  █   █ █   █ ███   █    ███  ███  ████ ███    █  ')
  assert.equal(visibleWidth(rows[0]), 58)
  const wide = renderLogo(plain({ cols: 80 }))
  assert.equal(wide.length, 7)
  assert.equal(wide[6].trim(), 'Your GitHub Journey, Your RPG Adventure!')
  const narrow = renderLogo(plain({ cols: LOGO_MIN_COLS - 1 }), { tagline: null })
  assert.deepEqual(
    narrow.map((l) => l.trim()),
    ['COMMITQUEST'],
  )
  assert.ok(renderLogo(ascii({ cols: 80 }))[0].includes('#'))
  assert.deepEqual(renderLogo(plain({ cols: 80 }), { revealedRows: 2, tagline: null }).slice(2), ['', '', ''])
})

test('sprites: half-block renderer sizes and modes', () => {
  assert.deepEqual(spriteSize(HERO), { width: 12, height: 7 })
  assert.deepEqual(spriteSize(NULL_POINTER_PHANTOM), { width: 12, height: 6 })
  const mono = renderSprite(plain(), HERO)
  assert.equal(mono.length, 7)
  for (const row of mono) assert.equal(visibleWidth(row), 12)
  assert.equal(mono[0], '   ▄████▄   ')
  const colored = renderSprite(color(), NULL_POINTER_PHANTOM)
  assert.ok(colored[1].includes('48;2;'), 'uses fg+bg half-blocks')
  for (const row of colored) assert.equal(visibleWidth(row), 12)
  const asc = renderSprite(ascii(), HERO)
  assert.ok(asc.every((r) => /^[ #".]+$/.test(r)))
  const flash = renderSprite(color(), NULL_POINTER_PHANTOM, { flash: '#ffffff' })
  assert.ok(flash.join('').includes('255;255;255'))
  const gone = renderSprite(plain(), NULL_POINTER_PHANTOM, { fade: 1 })
  assert.ok(gone.every((r) => r.trim() === ''))
})

test('keymap: all spec keys', () => {
  const a = (str, key) => toAction(str, key).type
  assert.equal(a(undefined, { name: 'up' }), 'up')
  assert.equal(a('k', { name: 'k' }), 'up')
  assert.equal(a('j', { name: 'j' }), 'down')
  assert.equal(a('h', { name: 'h' }), 'left')
  assert.equal(a('l', { name: 'l' }), 'right')
  assert.equal(a('\r', { name: 'return' }), 'select')
  assert.equal(a(undefined, { name: 'escape' }), 'back')
  assert.equal(a('q', { name: 'q' }), 'back')
  assert.equal(a('?', { name: undefined }), 'help')
  assert.equal(a('\t', { name: 'tab' }), 'tab')
  assert.equal(a('b', { name: 'b' }), 'fight')
  assert.equal(a('e', { name: 'e' }), 'equip')
  assert.equal(a('s', { name: 's' }), 'skip')
  assert.equal(a('\x03', { name: 'c', ctrl: true }), 'interrupt')
  assert.deepEqual(toAction('3', { name: '3' }), { type: 'select', n: 3 })
})

test('motion helpers are pure functions of time', () => {
  const ui = plain()
  assert.equal(spinnerFrame(ui, 0), '⠋')
  assert.equal(spinnerFrame(ui, 85), '⠙')
  assert.equal(spinnerFrame(ascii(), 170), '-')
  assert.equal(typed('hello', 90, 45), 'he')
  assert.equal(countUp(1847, 1857, 0, 700), 1847)
  assert.equal(countUp(1847, 1857, 700, 700), 1857)
})

test('terminal: tall frames are clipped while animating and printed in full on commit', async () => {
  const { createTerminal } = await import('../../src/ui/terminal.js')
  let out = ''
  const stdout = { write: (s) => (out += s), columns: 40, rows: 5 }
  const term = createTerminal({ stdout, isTTY: true, hooks: false })
  const lines = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
  term.frame(lines)
  assert.equal(out, '\r\x1b[Ja\nb\nc\nd\n', 'clipped to rows-1')
  out = ''
  term.commit()
  assert.equal(out, '\x1b[4F\x1b[Ja\nb\nc\nd\ne\nf\ng\n', 'full content on commit')
})
