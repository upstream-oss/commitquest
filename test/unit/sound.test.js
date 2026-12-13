import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { SOUNDS, createSound, playerFor, renderWav, silent } from '../../src/ui/sound.js'

describe('sound', () => {
  it('renders every effect as a valid, deterministic 16-bit mono WAV under a second', () => {
    for (const [name, notes] of Object.entries(SOUNDS)) {
      const wav = renderWav(notes)
      assert.equal(wav.toString('ascii', 0, 4), 'RIFF', name)
      assert.equal(wav.toString('ascii', 8, 12), 'WAVE', name)
      assert.equal(wav.readUInt32LE(40), wav.length - 44, `${name}: data length`)
      assert.ok(wav.length < 22050 * 2 * 1, `${name} is short`)
      assert.deepEqual(renderWav(notes), wav, `${name} is deterministic`)
      assert.ok(
        wav.subarray(44).some((b) => b !== 0),
        `${name} is not silent`,
      )
    }
  })

  it('plays through the platform player, detached, and falls back when it is missing', () => {
    const calls = []
    const spawnImpl = (cmd) => {
      calls.push(cmd)
      const handlers = {}
      return {
        on: (ev, fn) => (handlers[ev] = fn) && undefined,
        unref() {
          // The first Linux player is "not installed".
          if (cmd === 'paplay') queueMicrotask(() => handlers.error?.(new Error('ENOENT')))
        },
      }
    }
    const sound = createSound({ enabled: true, store: (name) => `/tmp/${name}.wav`, platform: 'linux', spawnImpl })
    sound.play('hit')
    return new Promise((resolve) =>
      setImmediate(() => {
        assert.deepEqual(calls, ['paplay', 'aplay'])
        assert.equal(playerFor('darwin', '/x.wav').cmd, 'afplay')
        resolve()
      }),
    )
  })

  it('is silent when disabled, has no store, or the store throws', () => {
    assert.equal(createSound({ enabled: false, store: () => '' }), silent)
    assert.equal(createSound({ enabled: true }), silent)
    const sound = createSound({
      enabled: true,
      store: () => {
        throw new Error('read-only')
      },
      platform: 'darwin',
      spawnImpl: () => assert.fail('no spawn'),
    })
    sound.play('boot') // must not throw
  })
})
