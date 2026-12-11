// Run the CLI in-process against a fake TTY with scripted keypresses.
import { PassThrough, Writable } from 'node:stream'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../../src/cli/program.js'
import { instantClock } from '../../src/ui/clock.js'
import { createMockCore } from '../../src/core-mock.js'

const KEY = { up: '\x1b[A', down: '\x1b[B', left: '\x1b[D', right: '\x1b[C', enter: '\r', esc: '\x1b', tab: '\t' }

/**
 * @param {string[]} args
 * @param {{ keys?: string[], cols?: number, rows?: number, env?: Record<string,string>, home?: string, onboarded?: boolean | null }} [o]  onboarded: null leaves persisted state as is
 */
export async function runTTY(args, o = {}) {
  let out = ''
  let err = ''
  const stdout = new Writable({
    write(c, _e, cb) {
      out += c
      cb()
    },
  })
  Object.assign(stdout, { isTTY: true, columns: o.cols ?? 100, rows: o.rows ?? 40 })
  const stderr = new Writable({
    write(c, _e, cb) {
      err += c
      cb()
    },
  })
  const keyInput = new PassThrough()
  const home = o.home ?? mkdtempSync(join(tmpdir(), 'cq-tty-'))
  const env = { NO_COLOR: '1', CQ_MOCK_HOME: home, ...o.env }
  const clock = instantClock()
  const core = createMockCore({ env, clock })
  if (o.onboarded === undefined || o.onboarded === true) await core.config.set('onboarded', true)
  else if (o.onboarded === false) await core.config.set('onboarded', false)
  // Feed keys only when the app is waiting, via a tiny delay per key.
  const keys = [...(o.keys ?? [])]
  const feeder = (async () => {
    for (const k of keys) {
      await new Promise((r) => setTimeout(r, 15))
      keyInput.write(KEY[k] ?? k)
    }
  })()
  const code = await run(args, { stdout, stderr, isTTY: true, keyInput, env, clock, core, hooks: false })
  await feeder
  const frames = out
    .split(/\x1b\[\d+F\x1b\[J|\x1b\[2J\x1b\[H/)
    .map((f) => f.replace(/\x1b\[\?(25|1049)[lh]|\x1b\[0m|\r\x1b\[J/g, ''))
  return { code, out, err, frames, last: frames.filter((f) => f.trim()).at(-1) ?? '' }
}
