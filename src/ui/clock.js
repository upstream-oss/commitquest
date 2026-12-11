// @ts-check
/**
 * Injectable clock so every animation runs instantly in tests (spec §7).
 */

/**
 * @typedef {{
 *   now: () => number,
 *   sleep: (ms: number, signal?: AbortSignal) => Promise<void>,
 *   instant: boolean,
 * }} Clock
 */

/** Real time. @param {{ speed?: number }} [o] speed < 1 = faster @returns {Clock} */
export function realClock({ speed = 1 } = {}) {
  return {
    instant: false,
    now: () => Date.now(),
    sleep: (ms, signal) =>
      new Promise((resolve) => {
        if (signal?.aborted || ms <= 0) return resolve()
        const t = setTimeout(done, ms * speed)
        function done() {
          signal?.removeEventListener('abort', done)
          clearTimeout(t)
          resolve()
        }
        signal?.addEventListener('abort', done, { once: true })
      }),
  }
}

/** Virtual time: sleep advances `now` and resolves on the next microtask. @returns {Clock} */
export function instantClock(start = 0) {
  let t = start
  return {
    instant: true,
    now: () => t,
    sleep: async (ms) => {
      t += Math.max(0, ms)
    },
  }
}

/** Ease-out cubic. @param {number} x 0..1 */
export const easeOut = (x) => 1 - (1 - Math.max(0, Math.min(1, x))) ** 3

/** Linear interpolation. @param {number} a @param {number} b @param {number} t */
export const lerp = (a, b, t) => a + (b - a) * Math.max(0, Math.min(1, t))
