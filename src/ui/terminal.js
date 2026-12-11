// @ts-check
/**
 * Terminal I/O (the only module that writes control sequences).
 * - frame(lines): in-place redraw (TTY only); non-TTY writes nothing until commit
 * - commit(): keep the current frame and move below it
 * - cursor/raw-mode/alt-screen are ALWAYS restored on exit, Ctrl+C and crash
 */
import { truncate, visibleWidth } from './width.js'

const ESC = '\x1b['
const restorers = new Set()
let hooksInstalled = false

function runRestorers() {
  for (const fn of restorers) {
    try {
      fn()
    } catch {
      /* best effort */
    }
  }
}

function installHooks() {
  if (hooksInstalled) return
  hooksInstalled = true
  process.on('exit', runRestorers)
  for (const ev of ['uncaughtException', 'unhandledRejection']) {
    process.on(ev, (err) => {
      runRestorers()
      process.stderr.write(`\n${err instanceof Error ? err.message : String(err)}\n`)
      process.exit(1)
    })
  }
}

/**
 * @typedef {{
 *   isTTY: boolean,
 *   cols: () => number,
 *   rows: () => number,
 *   write: (s: string) => void,
 *   line: (s?: string) => void,
 *   frame: (lines: string[]) => void,
 *   erase: () => void,
 *   enterAlt: () => void,
 *   leaveAlt: () => void,
 *   commit: () => void,
 *   clear: () => void,
 *   hideCursor: () => void,
 *   showCursor: () => void,
 *   onResize: (fn: () => void) => () => void,
 *   restore: () => void,
 * }} Terminal
 */

/**
 * @param {{ stdout: NodeJS.WriteStream | { write(s: string): unknown, isTTY?: boolean, columns?: number, rows?: number, on?: Function, off?: Function }, isTTY: boolean, env?: Record<string,string|undefined>, hooks?: boolean }} o
 * @returns {Terminal}
 */
export function createTerminal({ stdout, isTTY, env = {}, hooks = true }) {
  let prevLines = 0
  let current = /** @type {string[]} */ ([])
  let cursorHidden = false
  let alt = false
  const envCols = Number(env.COLUMNS) || 0
  const envRows = Number(env.LINES) || 0
  const cols = () => envCols || /** @type {any} */ (stdout).columns || 80
  const rows = () => envRows || /** @type {any} */ (stdout).rows || 24
  const write = (s) => void stdout.write(s)
  /** Full lines of the last frame when it had to be clipped to the viewport. */
  let clippedFull = /** @type {string[] | null} */ (null)
  /** @param {string[]} lines */
  const fitWidth = (lines) => {
    const width = cols()
    return lines.map((l) => (visibleWidth(l) > width ? truncate(l, width, '') : l)).join('\n')
  }

  const term = {
    isTTY,
    cols,
    rows,
    write,
    line: (s = '') => write(`${s}\n`),
    frame(lines) {
      current = lines
      if (!isTTY) return
      // Cursor-up can't reach above the viewport, so tall frames are clipped
      // while animating and printed in full by commit().
      const maxH = Math.max(1, rows() - 1)
      clippedFull = lines.length > maxH ? lines : null
      const shown = clippedFull ? lines.slice(0, maxH) : lines
      const head = prevLines > 0 ? `${ESC}${prevLines}F${ESC}J` : `\r${ESC}J`
      write(`${head}${fitWidth(shown)}\n`)
      prevLines = shown.length
    },
    erase() {
      clippedFull = null
      if (isTTY && prevLines > 0) write(`${ESC}${prevLines}F${ESC}J`)
      prevLines = 0
      current = []
    },
    commit() {
      if (!isTTY && current.length) write(`${current.join('\n')}\n`)
      if (isTTY && clippedFull) write(`${prevLines > 0 ? `${ESC}${prevLines}F${ESC}J` : ''}${fitWidth(clippedFull)}\n`)
      clippedFull = null
      prevLines = 0
      current = []
    },
    clear() {
      if (isTTY) write(`${ESC}2J${ESC}H`)
      prevLines = 0
    },
    hideCursor() {
      if (isTTY && !cursorHidden) {
        write(`${ESC}?25l`)
        cursorHidden = true
      }
    },
    showCursor() {
      if (isTTY && cursorHidden) {
        write(`${ESC}?25h`)
        cursorHidden = false
      }
    },
    enterAlt() {
      if (isTTY && !alt) {
        write(`${ESC}?1049h${ESC}H`)
        alt = true
        prevLines = 0
      }
    },
    leaveAlt() {
      if (isTTY && alt) {
        write(`${ESC}?1049l`)
        alt = false
        prevLines = 0
      }
    },
    onResize(fn) {
      const s = /** @type {any} */ (stdout)
      if (!isTTY || typeof s.on !== 'function') return () => {}
      s.on('resize', fn)
      return () => s.off?.('resize', fn)
    },
    restore() {
      term.leaveAlt()
      term.showCursor()
      if (isTTY) write(`${ESC}0m`)
    },
  }
  if (hooks && isTTY) {
    installHooks()
    restorers.add(term.restore)
  }
  return term
}

/** For tests: forget registered restorers. */
export function _resetRestorers() {
  restorers.clear()
}
