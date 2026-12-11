// Spawns the real binary against the mock core with a throwaway home.
import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'commitquest.js')

/** @param {string[]} args @param {{ env?: Record<string,string>, input?: string }} [o] */
export function runBin(args, o = {}) {
  const env = {
    ...process.env,
    NO_COLOR: '1',
    CQ_MOCK_HOME: mkdtempSync(join(tmpdir(), 'cq-bin-')),
    COLUMNS: '80',
    ...o.env,
  }
  delete env.FORCE_COLOR
  const r = spawnSync(process.execPath, [BIN, ...args], {
    env,
    input: o.input ?? '',
    encoding: 'utf8',
    timeout: 20000,
  })
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}
