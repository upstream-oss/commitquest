// @ts-check
/**
 * Sound effects (8-bit style, like the demo video). Everything is synthesized here, so there are no audio
 * assets: each effect is a few square/triangle/noise notes rendered to a small WAV, cached in the OS temp folder
 * (by an injected `store`: the UI layer has no filesystem access) and played by the platform's own player (`afplay` on macOS, `paplay`/`aplay`/`ffplay` on Linux, PowerShell's
 * SoundPlayer on Windows). Playback is fire-and-forget; a missing player or a failure is silent, never an error.
 *
 * Off when output is not an interactive terminal, with `--no-sound`, `CQ_NO_SOUND`, or `config sound off`.
 */
import { spawn } from 'node:child_process'

const RATE = 22050

/** @typedef {'boot'|'tick'|'done'|'xp'|'levelup'|'hit'|'crit'|'hurt'|'victory'|'defeat'|'error'|'equip'} SoundName */

/** Note frequencies in Hz. */
const N = {
  c4: 262,
  e4: 330,
  g4: 392,
  a4: 440,
  c5: 523,
  d5: 587,
  e5: 659,
  g5: 784,
  a5: 880,
  c6: 1047,
  e6: 1319,
  g6: 1568,
}

/**
 * @typedef {{ f: number, ms: number, wave?: 'square'|'tri'|'noise'|'saw', vol?: number, to?: number }} Note
 *   `to` slides the pitch to that frequency over the note; `f` 0 is a rest.
 */

/** @type {Record<SoundName, Note[]>} */
export const SOUNDS = {
  boot: [N.c5, N.e5, N.g5, N.c6].map((f, i, a) => ({ f, ms: i === a.length - 1 ? 220 : 85 })),
  tick: [{ f: 900, ms: 35, vol: 0.5 }],
  done: [
    { f: N.e5, ms: 60 },
    { f: N.a5, ms: 110 },
  ],
  xp: [N.e5, N.g5, N.c6, N.e6].map((f) => ({ f, ms: 55, vol: 0.6 })),
  levelup: [N.c5, N.e5, N.g5, N.c6, 0, N.g5, N.c6, N.e6, N.g6].map((f) => ({ f, ms: f ? 95 : 60 })),
  hit: [{ f: 600, to: 110, ms: 120, wave: 'noise', vol: 0.7 }],
  crit: [
    { f: 900, to: 90, ms: 150, wave: 'noise', vol: 0.9 },
    { f: N.e6, ms: 120, vol: 0.5 },
  ],
  hurt: [{ f: 220, to: 70, ms: 170, wave: 'saw', vol: 0.6 }],
  victory: [N.c5, N.c5, N.c5, N.g5, N.e5, N.g5, N.c6].map((f, i) => ({ f, ms: i === 6 ? 380 : 100 })),
  defeat: [N.g4, N.e4, N.c4].map((f, i) => ({ f, ms: i === 2 ? 420 : 160, wave: 'tri' })),
  error: [
    { f: 150, ms: 110, wave: 'saw', vol: 0.6 },
    { f: 0, ms: 40 },
    { f: 110, ms: 160, wave: 'saw', vol: 0.6 },
  ],
  equip: [
    { f: 1200, ms: 30, vol: 0.5 },
    { f: 1800, ms: 60, vol: 0.5 },
  ],
}

/**
 * Render notes to a 16-bit mono WAV. Pure and deterministic (the noise uses a fixed-seed generator).
 * @param {Note[]} notes @returns {Buffer}
 */
export function renderWav(notes) {
  let seed = 0x2545f491
  const rand = () => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return ((seed >>> 0) / 0xffffffff) * 2 - 1
  }
  /** @type {number[]} */
  const out = []
  for (const note of notes) {
    const n = Math.floor((RATE * note.ms) / 1000)
    let phase = 0
    for (let i = 0; i < n; i += 1) {
      const t = i / n
      const f = note.f ? note.f + ((note.to ?? note.f) - note.f) * t : 0
      phase += f / RATE
      const p = phase % 1
      let s = 0
      switch (note.wave ?? 'square') {
        case 'square':
          s = p < 0.5 ? 1 : -1
          break
        case 'tri':
          s = 1 - 4 * Math.abs(p - 0.5)
          break
        case 'saw':
          s = 2 * p - 1
          break
        case 'noise':
          s = rand()
          break
      }
      // Short attack and a decay, so notes click less and read as distinct beeps.
      const env = Math.min(1, i / 60) * (1 - t * 0.6)
      out.push(f ? s * env * (note.vol ?? 0.7) * 0.35 : 0)
    }
  }
  const data = Buffer.alloc(out.length * 2)
  out.forEach((v, i) => data.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(v * 32767))), i * 2))
  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + data.length, 4)
  head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20) // PCM
  head.writeUInt16LE(1, 22) // mono
  head.writeUInt32LE(RATE, 24)
  head.writeUInt32LE(RATE * 2, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36)
  head.writeUInt32LE(data.length, 40)
  return Buffer.concat([head, data])
}

/** The command that plays `file` on this platform, or null. @param {string} platform @param {string} file */
export function playerFor(platform, file) {
  switch (platform) {
    case 'darwin':
      return { cmd: 'afplay', args: [file] }
    case 'win32':
      return {
        cmd: 'powershell',
        args: ['-NoProfile', '-Command', `(New-Object Media.SoundPlayer '${file.replace(/'/g, "''")}').PlaySync()`],
      }
    default:
      return {
        cmd: 'paplay',
        args: [file],
        fallbacks: [
          { cmd: 'aplay', args: ['-q', file] },
          { cmd: 'ffplay', args: ['-nodisp', '-autoexit', '-loglevel', 'quiet', file] },
        ],
      }
  }
}

/** A sound that does nothing, for non-interactive runs and tests. */
export const silent = Object.freeze({ enabled: false, /** @param {SoundName} _name */ play(_name) {} })

/**
 * @param {{ enabled: boolean, store?: (name: string, render: () => Buffer) => string, platform?: string, spawnImpl?: typeof spawn }} o
 * @returns {{ enabled: boolean, play(name: SoundName): void }}
 */
export function createSound({ enabled, store, platform = process.platform, spawnImpl = spawn }) {
  if (!enabled || !store) return silent
  /** @param {SoundName} name */
  const file = (name) => store(name, () => renderWav(SOUNDS[name]))
  /** @param {{ cmd: string, args: string[], fallbacks?: { cmd: string, args: string[] }[] }} p */
  const run = (p) => {
    const child = spawnImpl(p.cmd, p.args, { stdio: 'ignore', detached: true, windowsHide: true })
    child.on('error', () => {
      const [next, ...rest] = p.fallbacks ?? []
      if (next) run({ ...next, fallbacks: rest })
    })
    child.unref()
  }
  return {
    enabled: true,
    play(name) {
      try {
        const p = playerFor(platform, file(name))
        if (p) run(p)
      } catch {
        // Sound is never worth a failure.
      }
    },
  }
}
