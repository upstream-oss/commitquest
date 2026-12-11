// @ts-check
/**
 * The ONE place that decides which core the CLI talks to (UX spec §4).
 * Swapping the mock for Person A's real implementation changes only this file:
 *
 *   import { createEngine } from './engine/index.js'
 *   import { adaptEngine } from './core-adapter.js'   // Engine → Core
 *   export function createCore(o) { return adaptEngine(createEngine({ env: o.env })) }
 *
 * See docs/contract-requests.md for the Engine ↔ Core mapping.
 */
import { createMockCore } from './core-mock.js'

/**
 * @param {{ env?: Record<string, string|undefined>, clock?: import('./ui/clock.js').Clock }} [o]
 * @returns {import('./core-contract.js').Core}
 */
export function createCore(o = {}) {
  return createMockCore(o)
}
