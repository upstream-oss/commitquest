#!/usr/bin/env node
// @ts-check
/**
 * CommitQuest executable. Process-level concerns only: Node version guard,
 * Ctrl+C → clean exit 130 (terminal restored by src/ui/terminal.js hooks).
 */
const [major] = process.versions.node.split('.').map(Number)
if (major < 22) {
  process.stderr.write(`CommitQuest needs Node.js 22 or newer (found ${process.versions.node}).\n`)
  process.exit(1)
}

const controller = new AbortController()
let interrupted = false
process.on('SIGINT', () => {
  if (interrupted) process.exit(130)
  interrupted = true
  controller.abort()
})

const { run } = await import('../src/cli/program.js')
const code = await run(process.argv.slice(2), { signal: controller.signal })
process.exitCode = code
if (interrupted || code === 130) process.exit(130)
