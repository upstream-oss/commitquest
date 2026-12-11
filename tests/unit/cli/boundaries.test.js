/**
 * Seam enforcement (MODULE_CONTRACTS.md §1, §11; INTEGRATION_PLAN.md §7):
 * CLI code must not import engine internals, Octokit, fs or the journal,
 * nor render with UI libraries outside src/ui. Complements ESLint's
 * no-restricted-imports so the rule is also checked by `npm test`.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))

/** @param {string} dir */
function jsFiles(dir) {
  const abs = join(ROOT, dir)
  let out = []
  let entries
  try {
    entries = readdirSync(abs)
  } catch {
    return out
  }
  for (const name of entries) {
    const p = join(abs, name)
    if (statSync(p).isDirectory()) out = out.concat(jsFiles(relative(ROOT, p)))
    else if (name.endsWith('.js')) out.push(p)
  }
  return out
}

const IMPORT_RE = /(?:import\s[^'"]*?from\s*|import\s*\(\s*|^\s*import\s*)['"]([^'"]+)['"]/gm

/** @param {string} file */
function importsOf(file) {
  const src = readFileSync(file, 'utf8')
  return [...src.matchAll(IMPORT_RE)].map((m) => m[1])
}

const ALLOWED_ENGINE_ENTRYPOINTS = new Set(['../engine/index.js', '../engine/testing/fake-engine.js'])

test('src/cli and src/index.js do not import engine internals, fs, Octokit or journal', () => {
  const files = [...jsFiles('src/cli'), join(ROOT, 'src/index.js')]
  assert.ok(files.length > 0)
  for (const file of files) {
    for (const spec of importsOf(file)) {
      const where = `${relative(ROOT, file)} imports ${spec}`
      assert.ok(!/^(node:)?fs(\/promises)?$/.test(spec), where)
      assert.ok(!spec.startsWith('@octokit/'), where)
      assert.ok(!/journal/.test(spec), where)
      if (spec.includes('/engine/')) assert.ok(ALLOWED_ENGINE_ENTRYPOINTS.has(spec), where)
    }
  }
})

test('src/shared imports nothing from cli/ui/engine', () => {
  for (const file of jsFiles('src/shared')) {
    for (const spec of importsOf(file)) {
      assert.ok(!/\/(cli|ui|engine)\//.test(spec), `${relative(ROOT, file)} imports ${spec}`)
    }
  }
})

test('src/engine (when present) imports no CLI/UI libraries', () => {
  for (const file of jsFiles('src/engine')) {
    for (const spec of importsOf(file)) {
      const where = `${relative(ROOT, file)} imports ${spec}`
      assert.ok(!/^(ink|react|commander|@clack\/prompts|chalk|ora|boxen)$/.test(spec), where)
      assert.ok(!/\/(cli|ui)\//.test(spec), where)
    }
  }
})
