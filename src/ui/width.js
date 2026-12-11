// @ts-check
/**
 * Visible-width helpers (spec §2.3): ANSI-aware, wide-char aware.
 * Never pad by string.length.
 */
import stringWidth from 'string-width'
import stripAnsi from 'strip-ansi'

export { stripAnsi }

/** @param {string} s */
export const visibleWidth = (s) => stringWidth(String(s))

const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)/y
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * Split into tokens: ANSI escapes (width 0) and graphemes.
 * @param {string} s
 * @returns {{ ansi: boolean, text: string, width: number }[]}
 */
export function tokenize(s) {
  const out = []
  let i = 0
  let plain = ''
  const flush = () => {
    if (!plain) return
    for (const { segment } of segmenter.segment(plain))
      out.push({ ansi: false, text: segment, width: stringWidth(segment) })
    plain = ''
  }
  while (i < s.length) {
    ANSI_RE.lastIndex = i
    const m = ANSI_RE.exec(s)
    if (m && m.index === i) {
      flush()
      out.push({ ansi: true, text: m[0], width: 0 })
      i += m[0].length
    } else {
      plain += s[i]
      i += 1
    }
  }
  flush()
  return out
}

/**
 * Truncate to a visible width, appending an ellipsis if cut. ANSI is kept
 * balanced by appending a reset when truncation happens inside styling.
 * @param {string} s
 * @param {number} max
 * @param {string} [ellipsis]
 */
export function truncate(s, max, ellipsis = '…') {
  if (max <= 0) return ''
  if (visibleWidth(s) <= max) return s
  const ew = visibleWidth(ellipsis)
  if (ew >= max) return ellipsis.slice(0, max)
  let w = 0
  let out = ''
  let styled = false
  for (const t of tokenize(s)) {
    if (t.ansi) {
      out += t.text
      styled = !/\x1b\[0?m$/.test(t.text)
      continue
    }
    if (w + t.width > max - ew) break
    out += t.text
    w += t.width
  }
  return out + ellipsis + (styled ? '\x1b[0m' : '')
}

/** @param {string} s @param {number} width */
export function padEnd(s, width) {
  return s + ' '.repeat(Math.max(0, width - visibleWidth(s)))
}

/** @param {string} s @param {number} width */
export function padStart(s, width) {
  return ' '.repeat(Math.max(0, width - visibleWidth(s))) + s
}

/** Center; extra space goes right. @param {string} s @param {number} width */
export function center(s, width) {
  const gap = Math.max(0, width - visibleWidth(s))
  const left = Math.floor(gap / 2)
  return ' '.repeat(left) + s + ' '.repeat(gap - left)
}

/**
 * @param {string} s
 * @param {number} width
 * @param {'left'|'center'|'right'} [align]
 */
export function align(s, width, align = 'left') {
  if (align === 'center') return center(s, width)
  if (align === 'right') return padStart(s, width)
  return padEnd(s, width)
}

/** Fit exactly: truncate then pad. @param {string} s @param {number} width @param {string} [ellipsis] */
export function fit(s, width, ellipsis = '…') {
  return padEnd(truncate(s, width, ellipsis), width)
}

/**
 * Word-wrap plain-or-ANSI text to width (breaks long words).
 * @param {string} s
 * @param {number} width
 */
export function wrap(s, width) {
  const words = s.split(/(\s+)/)
  const lines = []
  let line = ''
  for (const word of words) {
    if (/^\s+$/.test(word)) {
      if (line) line += ' '
      continue
    }
    if (visibleWidth(line) + visibleWidth(word) <= width) {
      line += word
      continue
    }
    if (line.trim()) lines.push(line.trimEnd())
    line = ''
    let rest = word
    while (visibleWidth(rest) > width) {
      let chunk = ''
      for (const t of tokenize(rest)) {
        if (visibleWidth(chunk) + t.width > width) break
        chunk += t.text
      }
      lines.push(chunk)
      rest = rest.slice(chunk.length)
    }
    line = rest
  }
  if (line.trim()) lines.push(line.trimEnd())
  return lines.length ? lines : ['']
}
