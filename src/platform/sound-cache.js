// @ts-check
/**
 * Where synthesized sound effects are cached between runs. Lives outside src/ui because the UI layer may not
 * touch the filesystem (eslint.config.js); the UI receives this as an injected `store`.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * @param {string} [dir]
 * @returns {(name: string, render: () => Buffer) => string} the file for `name`, written on first use
 */
export function createSoundStore(dir = join(tmpdir(), 'commitquest-sounds-v1')) {
  return (name, render) => {
    const path = join(dir, `${name}.wav`)
    if (!existsSync(path)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeFileSync(path, render(), { mode: 0o600 })
    }
    return path
  }
}
