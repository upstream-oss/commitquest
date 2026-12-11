// @ts-check
/**
 * Time-based animation helpers: spinner, typewriter, counters, player loop.
 * Pure functions of time `t` (ms) so frames are testable.
 */
import { easeOut } from './clock.js'

export const SPINNER_MS = 80

/** @param {import('./kit.js').UI} ui @param {number} t */
export function spinnerFrame(ui, t) {
  const frames = ui.glyphs.spinner
  return frames[Math.floor(t / SPINNER_MS) % frames.length]
}

/** Characters revealed after t ms. @param {string} text @param {number} t @param {number} msPerChar */
export function typed(text, t, msPerChar) {
  return text.slice(0, Math.max(0, Math.min(text.length, Math.floor(t / msPerChar))))
}

/** Eased counter from a→b over duration. @param {number} a @param {number} b @param {number} t @param {number} dur */
export function countUp(a, b, t, dur) {
  if (dur <= 0 || t >= dur) return b
  return Math.round(a + (b - a) * easeOut(t / dur))
}

/**
 * Run a timed animation: calls draw(t) each tick until duration elapses
 * (or `signal` aborts), then draws the final frame once.
 * With an instant clock, only the final frame is drawn.
 * @param {{ clock: import('./clock.js').Clock, duration: number, fps?: number, draw: (t: number) => void, signal?: AbortSignal }} o
 */
export async function animate({ clock, duration, fps = 30, draw, signal }) {
  if (clock.instant || duration <= 0) {
    draw(duration)
    return
  }
  const start = clock.now()
  const step = Math.round(1000 / fps)
  for (;;) {
    const t = clock.now() - start
    if (t >= duration || signal?.aborted) break
    draw(t)
    await clock.sleep(step, signal)
  }
  draw(duration)
}
