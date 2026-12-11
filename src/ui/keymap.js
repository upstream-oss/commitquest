// @ts-check
/**
 * The single keymap (spec §6). No other module listens to stdin.
 *   ↑/↓ j/k move · ←/→ h/l tabs · Enter select · 1-9 jump · Esc/q back
 *   ? help · Tab next panel · b fight · e equip · s skip · Ctrl+C exit
 */
import { emitKeypressEvents } from 'node:readline'

/**
 * @typedef {{ type: 'up'|'down'|'left'|'right'|'select'|'back'|'help'|'tab'|'fight'|'equip'|'skip'|'interrupt'|'other', n?: number, raw?: string }} KeyAction
 */

/**
 * Map a readline keypress to an action. Pure (unit-tested).
 * @param {string | undefined} str
 * @param {{ name?: string, ctrl?: boolean, meta?: boolean, shift?: boolean, sequence?: string }} [key]
 * @returns {KeyAction}
 */
export function toAction(str, key = {}) {
  const name = key.name ?? ''
  if (key.ctrl && (name === 'c' || name === 'd')) return { type: 'interrupt' }
  switch (name) {
    case 'up':
    case 'k':
      return { type: 'up' }
    case 'down':
    case 'j':
      return { type: 'down' }
    case 'left':
    case 'h':
      return { type: 'left' }
    case 'right':
    case 'l':
      return { type: 'right' }
    case 'return':
    case 'enter':
      return { type: 'select' }
    case 'escape':
    case 'q':
      return { type: 'back' }
    case 'tab':
      return { type: 'tab' }
    case 'b':
      return { type: 'fight' }
    case 'e':
      return { type: 'equip' }
    case 's':
      return { type: 'skip' }
    default:
      break
  }
  if (str === '?') return { type: 'help' }
  if (str && /^[1-9]$/.test(str)) return { type: 'select', n: Number(str) }
  if (str === ' ') return { type: 'select', raw: ' ' }
  return { type: 'other', raw: str }
}

/**
 * @typedef {{
 *   next: (signal?: AbortSignal) => Promise<KeyAction>,
 *   onAny: (fn: (a: KeyAction) => void) => () => void,
 *   close: () => void,
 *   interactive: boolean,
 * }} KeyReader
 */

/**
 * Wrap stdin (TTY) or any EventEmitter that emits `keypress` (tests).
 * @param {{ input: any, raw?: boolean, onInterrupt?: () => void }} o
 * @returns {KeyReader}
 */
export function createKeyReader({ input, raw = true, onInterrupt }) {
  /** @type {((a: KeyAction) => void)[]} */
  const waiters = []
  /** @type {Set<(a: KeyAction) => void>} */
  const subs = new Set()
  /** Keys nobody was waiting for (and no subscriber saw), consumed by the next next(). */
  /** @type {KeyAction[]} */
  const pending = []
  const isStdin = typeof input?.setRawMode === 'function'
  if (isStdin || typeof input?.read === 'function') emitKeypressEvents(input)
  if (isStdin) {
    if (raw) input.setRawMode(true)
    input.resume()
  }
  const handler = (str, key) => {
    const action = toAction(str, key)
    if (action.type === 'interrupt') {
      onInterrupt?.()
    }
    for (const s of subs) s(action)
    const w = waiters.shift()
    if (w) w(action)
    else if (subs.size === 0 && action.type !== 'interrupt' && pending.length < 16) pending.push(action)
  }
  input.on('keypress', handler)
  let closed = false
  return {
    interactive: true,
    next(signal) {
      return new Promise((resolve) => {
        if (signal?.aborted) return resolve({ type: 'other' })
        const queued = pending.shift()
        if (queued) return resolve(queued)
        const w = (a) => {
          signal?.removeEventListener('abort', onAbort)
          resolve(a)
        }
        const onAbort = () => {
          const i = waiters.indexOf(w)
          if (i >= 0) waiters.splice(i, 1)
          resolve({ type: 'other' })
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        waiters.push(w)
      })
    },
    onAny(fn) {
      subs.add(fn)
      return () => subs.delete(fn)
    },
    close() {
      if (closed) return
      closed = true
      input.off?.('keypress', handler)
      if (isStdin) {
        if (raw) input.setRawMode(false)
        input.pause()
      }
    },
  }
}

/** A reader that never yields (non-interactive contexts). @returns {KeyReader} */
export function nullKeyReader() {
  return {
    interactive: false,
    next: (signal) =>
      new Promise((resolve) => {
        signal?.addEventListener('abort', () => resolve({ type: 'other' }), { once: true })
      }),
    onAny: () => () => {},
    close: () => {},
  }
}
